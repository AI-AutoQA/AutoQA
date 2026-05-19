"""
AutoQA AI Worker — SQS 기반 시나리오 생성 워커.

흐름:
  1. 작업 큐 long-poll receive
  2. 멱등성 체크 (Redis qa:scenarios:{job_id}:meta EXISTS)
  3. summary.json + bref.json S3 다운로드
  4. 모델 추론
  5. 성공 → suite 를 meta + scenarios 두 키로 Redis 저장
          + 결과 큐 success send + 작업 큐 delete
     실패 → 결과 큐 fail send (error 본문 동봉)
          + (영구 실패만) 작업 큐 delete

실행: `python -m app.worker`
"""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
import time
import traceback
from typing import Any

from dotenv import load_dotenv

load_dotenv()

from app import model_service
from app.services import redis_service, s3_service, sqs_service  # noqa: F401  (s3_service 는 입력 다운로드에만 사용)

logger = logging.getLogger("ai.worker")


# ── 환경 변수 ────────────────────────────────────────────────────────────
SQS_WORK_QUEUE_URL    = os.getenv("SQS_WORK_QUEUE_URL", "")
SQS_RESULT_QUEUE_URL  = os.getenv("SQS_RESULT_QUEUE_URL", "")
SQS_WAIT_TIME         = int(os.getenv("SQS_WAIT_TIME_SECONDS", "20"))
SQS_VISIBILITY        = int(os.getenv("SQS_VISIBILITY_TIMEOUT", "600"))
IDLE_TIMEOUT_SEC      = int(os.getenv("IDLE_TIMEOUT_SEC", "900"))
IDLE_TIMEOUT_LABEL    = "disabled" if IDLE_TIMEOUT_SEC <= 0 else f"{IDLE_TIMEOUT_SEC}s"


# ── Graceful shutdown ───────────────────────────────────────────────────
_shutdown_requested = False


def _on_signal(signum, frame):  # noqa: ARG001
    global _shutdown_requested
    logger.warning("signal %d 수신 — graceful shutdown 시작", signum)
    _shutdown_requested = True


# ── 결과 큐 메시지 빌더 ──────────────────────────────────────────────────
def _success_payload(
    job_id: str,
    redis_meta_key: str,
    redis_scenarios_key: str,
    suite: dict[str, Any],
    model_used: str,
    stats: dict[str, Any],
) -> dict[str, Any]:
    scenarios = suite.get("scenarios") or []
    return {
        "job_id": job_id,
        "status": "success",
        "ts": int(time.time()),
        "redis_meta_key": redis_meta_key,
        "redis_scenarios_key": redis_scenarios_key,
        "suite_id": suite.get("suiteId", ""),
        "scenario_count": len(scenarios),
        "model_used": model_used,
        "stats": stats,
    }


def _fail_payload(
    job_id: str,
    error_code: str,
    message: str,
    exc: BaseException | None = None,
    retry_count: int = 0,
) -> dict[str, Any]:
    err: dict[str, Any] = {
        "code": error_code,
        "message": message,
        "retry_count": retry_count,
    }
    if exc is not None:
        err["exception_type"] = type(exc).__name__
        err["traceback"] = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    return {
        "job_id": job_id,
        "status": "fail",
        "ts": int(time.time()),
        "error": err,
    }


# ── 영구 실패 vs 일시 실패 분류 ──────────────────────────────────────────
# 영구 실패 → 작업 큐 DeleteMessage (재시도 의미 없음)
# 일시 실패 → DeleteMessage 호출 X (SQS visibility timeout 후 자동 재시도)
PERMANENT_ERROR_CODES = {
    "INVALID_INPUT",
    "S3_FETCH_FAILED",
    "MODEL_OUTPUT_TRUNCATED",
    "MODEL_OUTPUT_NO_VALID_SCENARIOS",
}


# ── 단일 메시지 처리 ─────────────────────────────────────────────────────
def process_message(msg: dict[str, Any]) -> None:
    """
    한 메시지 처리. 예외 발생 시 호출자에게 전파 — 호출자가 일시/영구 분류.

    body 스키마: {job_id, summary_s3_url, bref_s3_url}
    """
    body = msg["body"]
    receipt = msg["receipt_handle"]

    # sqs_service가 body를 문자열로 넘기는 경우까지 방어
    if isinstance(body, str):
        try:
            body = json.loads(body)
        except json.JSONDecodeError:
            logger.error("INVALID_INPUT — SQS body JSON 파싱 실패: %r", body)
            if SQS_RESULT_QUEUE_URL:
                sqs_service.send_message(
                    SQS_RESULT_QUEUE_URL,
                    _fail_payload("", "INVALID_INPUT", "SQS body JSON 파싱 실패"),
                )
            sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
            return

    if not isinstance(body, dict):
        logger.error("INVALID_INPUT — SQS body 타입 오류: %r", type(body))
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload("", "INVALID_INPUT", f"SQS body 타입 오류: {type(body)}"),
            )
        sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
        return

    data = body.get("data") if isinstance(body.get("data"), dict) else {}

    job_id = (
        body.get("job_id")
        or body.get("reportId")
        or body.get("report_id")
        or data.get("job_id")
        or data.get("reportId")
        or data.get("report_id")
        or ""
    )
    summary_url = (
        body.get("summary_s3_url")
        or body.get("summaryS3Url")
        or data.get("summary_s3_url")
        or data.get("summaryS3Url")
        or ""
    )

    bref_url = (
        body.get("bref_s3_url")
        or body.get("brief_s3_url")
        or body.get("briefS3Url")
        or body.get("brefS3Url")
        or data.get("bref_s3_url")
        or data.get("brief_s3_url")
        or data.get("briefS3Url")
        or data.get("brefS3Url")
        or ""
    )

    analysis_url = (
        body.get("analysis_s3_url")
        or body.get("analysisS3Url")
        or data.get("analysis_s3_url")
        or data.get("analysisS3Url")
        or ""
    )
    logger.info(
        "SQS body parsed — job_id=%r summary=%r bref=%r analysis=%r body_keys=%s data_keys=%s",
        job_id,
        summary_url,
        bref_url,
        analysis_url,
        sorted(body.keys()),
        sorted(data.keys()),
    )

    if not (job_id and summary_url and bref_url):
        # 영구 실패: 재시도해도 동일하게 깨짐
        logger.error(
            "INVALID_INPUT — required fields missing. "
            "job_id=%r summary=%r bref=%r analysis=%r body_keys=%s body=%r",
            job_id,
            summary_url,
            bref_url,
            analysis_url,
            sorted(body.keys()),
            body,
        )
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(
                    job_id,
                    "INVALID_INPUT",
                    "필수 필드 누락 "
                    "(job_id/reportId, summary_s3_url/summaryS3Url, bref_s3_url/briefS3Url)",
                ),
            )
        sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
        return

    logger.info("▶ job_id=%s summary=%s bref=%s", job_id, summary_url, bref_url)
    redis_service.publish_progress(
        job_id,
        message="AI 워커가 작업을 수신했습니다",
        stage=redis_service.STAGE_RECEIVED,
    )

    # 1. 멱등성 체크 — Redis 에 meta 키가 있으면 이미 처리된 작업
    if redis_service.meta_exists(job_id):
        meta_k = redis_service.meta_key(job_id)
        scen_k = redis_service.scenarios_key(job_id)
        logger.info("이미 처리됨 — 스킵: %s", meta_k)
        redis_service.publish_progress(
            job_id,
            message="이미 처리된 작업 — 스킵",
            stage=redis_service.STAGE_SKIPPED,
            extra={"redisMetaKey": meta_k, "redisScenariosKey": scen_k},
        )
        sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
        return

    # 2. S3 입력 다운로드
    redis_service.publish_progress(
        job_id,
        message="입력 파일을 다운로드 중입니다",
        stage=redis_service.STAGE_DOWNLOADING_INPUT,
    )
    try:
        summary = s3_service.fetch_json_from_s3(summary_url)
        brief   = s3_service.fetch_json_from_s3(bref_url)
    except Exception as e:
        logger.exception("S3 입력 조회 실패")
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(job_id, "S3_FETCH_FAILED", str(e), e),
            )
        # 영구 실패 → 작업 큐 삭제
        sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
        return

    user_prompt = redis_service.get_user_prompt(job_id)
    if user_prompt:
        logger.info(
            "Redis 사용자 요청사항 로드 완료: key=%s chars=%d",
            redis_service.user_prompt_key(job_id),
            len(user_prompt),
        )

    # 3. 모델 추론
    redis_service.publish_progress(
        job_id,
        message="모델이 시나리오를 생성하는 중입니다",
        stage=redis_service.STAGE_INFERENCING,
        extra={"model": model_service.get_model_label(), "hasUserPrompt": bool(user_prompt)},
    )
    try:
        suite, model_used, stats = model_service.generate_scenarios(
            summary,
            brief,
            user_prompt=user_prompt,
        )
    except RuntimeError as e:
        # 일시 실패 (모델 미적재/타임아웃/OOM 추정) → 재시도 가능
        msg_str = str(e)
        code = "MODEL_LOAD_FAILED" if "not loaded" in msg_str else "MODEL_TIMEOUT"
        if "MODEL_OUTPUT_TRUNCATED" in msg_str:
            code = "MODEL_OUTPUT_TRUNCATED"
        if "MODEL_OUTPUT_NO_VALID_SCENARIOS" in msg_str:
            code = "MODEL_OUTPUT_NO_VALID_SCENARIOS"
        if "out of memory" in msg_str.lower() or "oom" in msg_str.lower():
            code = "OOM"
        logger.exception("추론 실패: %s", code)
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(job_id, code, msg_str, e),
            )
        if code in PERMANENT_ERROR_CODES:
            # Logical output failures are reported once; retrying the same payload repeats them.
            sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
        # 일시 실패 → DeleteMessage 호출 X → SQS 자동 재시도
        return
    except Exception as e:
        logger.exception("추론 중 예기치 못한 예외")
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(job_id, "UNKNOWN", str(e), e),
            )
        return  # 일시 실패 처리 — 재시도

    # 4. Redis 분리 저장 — meta + scenarios 두 키
    scenario_count = len(suite.get("scenarios") or [])
    redis_service.publish_progress(
        job_id,
        message="생성된 시나리오를 저장하는 중입니다",
        stage=redis_service.STAGE_UPLOADING_RESULT,
        extra={
            "scenarioCount": scenario_count,
            "inferenceSeconds": stats.get("inference_seconds"),
        },
    )
    try:
        meta_k, scen_k = redis_service.save_qa_result(job_id, suite, model_used=model_used)
    except Exception as e:
        logger.exception("Redis 결과 저장 실패")
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(job_id, "REDIS_SAVE_FAILED", str(e), e),
            )
        return  # 일시 실패 — DeleteMessage X

    # 5. 결과 큐 send (순서: Redis 저장 → 결과 큐 → 작업 큐 delete)
    if SQS_RESULT_QUEUE_URL:
        try:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _success_payload(job_id, meta_k, scen_k, suite, model_used, stats),
            )
        except Exception:
            logger.exception("결과 큐 send 실패 — DeleteMessage 생략, SQS 재시도")
            return  # 일시 실패 — 다음 receive 때 멱등성 체크로 결과 큐만 재발행
    else:
        logger.warning("SQS_RESULT_QUEUE_URL 미설정 — 결과 큐 send 생략")

    # DONE 이벤트는 backend QaScenarioResultConsumer 가 결과 큐 success 수신 시 발행 — 중복 방지

    # 6. 작업 큐 DeleteMessage (마지막)
    sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
    logger.info("✓ job_id=%s 완료 (%.1fs, scenarios=%d)",
                job_id, stats.get("inference_seconds", 0), scenario_count)


# ── 메인 루프 ───────────────────────────────────────────────────────────
def main() -> None:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO"),
        format="[%(asctime)s] %(levelname)s %(name)s: %(message)s",
    )
    logger.info("=== AutoQA AI Worker 시작 ===")

    if not SQS_WORK_QUEUE_URL:
        logger.error("SQS_WORK_QUEUE_URL 환경변수가 비었습니다. 종료.")
        sys.exit(1)

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)

    logger.info("모델 로드 중...")
    model_service.load_model()
    if not model_service.is_model_loaded():
        logger.error("모델 로드 실패 — 워커 종료")
        sys.exit(2)
    logger.info("모델 로드 완료: %s", model_service.get_model_label())

    last_activity = time.time()
    logger.info("SQS poll 시작 — work=%s result=%s idle_timeout=%s",
                SQS_WORK_QUEUE_URL, SQS_RESULT_QUEUE_URL or "(unset)", IDLE_TIMEOUT_LABEL)

    while not _shutdown_requested:
        try:
            msg = sqs_service.receive_message(
                SQS_WORK_QUEUE_URL,
                wait_time_seconds=SQS_WAIT_TIME,
                visibility_timeout=SQS_VISIBILITY,
            )
        except Exception:
            logger.exception("SQS receive 실패 — 5초 후 재시도")
            time.sleep(5)
            continue

        if msg is None:
            idle = time.time() - last_activity
            if IDLE_TIMEOUT_SEC > 0 and idle >= IDLE_TIMEOUT_SEC:
                logger.info("idle %.0fs ≥ %ds — 워커 종료 (EC2 self-stop은 user-data가 처리)",
                            idle, IDLE_TIMEOUT_SEC)
                break
            continue

        try:
            process_message(msg)
        except Exception:
            # 안전망: 어떤 단계도 잡지 못한 예외 — DeleteMessage 호출 X → SQS 재시도
            logger.exception("process_message 미처리 예외 — visibility timeout 후 재시도")

        last_activity = time.time()

    logger.info("=== AutoQA AI Worker 종료 ===")


if __name__ == "__main__":
    main()
