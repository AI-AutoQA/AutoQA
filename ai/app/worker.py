"""
AutoQA AI Worker — SQS 기반 시나리오 생성 워커.

흐름 (AIdoc.md §4-4, §17-12):
  1. 작업 큐 long-poll receive
  2. 멱등성 체크 (S3 result/scenarios.json 존재 여부)
  3. summary.json + bref.json 다운로드
  4. 모델 추론
  5. 성공 → scenarios.json 업로드 + 결과 큐 success send + 작업 큐 delete
     실패 → error.json 업로드 + 결과 큐 fail send + (영구 실패만) 작업 큐 delete

실행: `python -m app.worker`
"""

from __future__ import annotations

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
from app.services import redis_service, s3_service, sqs_service

logger = logging.getLogger("ai.worker")


# ── 환경 변수 ────────────────────────────────────────────────────────────
SQS_WORK_QUEUE_URL    = os.getenv("SQS_WORK_QUEUE_URL", "")
SQS_RESULT_QUEUE_URL  = os.getenv("SQS_RESULT_QUEUE_URL", "")
SQS_WAIT_TIME         = int(os.getenv("SQS_WAIT_TIME_SECONDS", "20"))
SQS_VISIBILITY        = int(os.getenv("SQS_VISIBILITY_TIMEOUT", "600"))
IDLE_TIMEOUT_SEC      = int(os.getenv("IDLE_TIMEOUT_SEC", "900"))


# ── Graceful shutdown ───────────────────────────────────────────────────
_shutdown_requested = False


def _on_signal(signum, frame):  # noqa: ARG001
    global _shutdown_requested
    logger.warning("signal %d 수신 — graceful shutdown 시작", signum)
    _shutdown_requested = True


# ── 결과 큐 메시지 빌더 ──────────────────────────────────────────────────
def _success_payload(
    job_id: str,
    result_s3_url: str,
    suite: dict[str, Any],
    model_used: str,
    stats: dict[str, Any],
) -> dict[str, Any]:
    scenarios = suite.get("scenarios") or []
    return {
        "job_id": job_id,
        "status": "success",
        "ts": int(time.time()),
        "result_s3_url": result_s3_url,
        "suite_id": suite.get("suiteId", ""),
        "scenario_count": len(scenarios),
        "model_used": model_used,
        "stats": stats,
    }


def _fail_payload(
    job_id: str,
    error_code: str,
    message: str,
    error_s3_url: str,
    retry_count: int = 0,
) -> dict[str, Any]:
    return {
        "job_id": job_id,
        "status": "fail",
        "ts": int(time.time()),
        "error": {
            "code": error_code,
            "message": message,
            "retry_count": retry_count,
        },
        "error_s3_url": error_s3_url,
    }


def _error_doc(job_id: str, code: str, message: str, exc: BaseException | None = None) -> dict[str, Any]:
    doc: dict[str, Any] = {
        "job_id": job_id,
        "error_code": code,
        "message": message,
        "ts": int(time.time()),
    }
    if exc is not None:
        doc["exception_type"] = type(exc).__name__
        doc["traceback"] = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    return doc


# ── 영구 실패 vs 일시 실패 분류 ──────────────────────────────────────────
# 영구 실패 → 작업 큐 DeleteMessage (재시도 의미 없음)
# 일시 실패 → DeleteMessage 호출 X (SQS visibility timeout 후 자동 재시도)
PERMANENT_ERROR_CODES = {"INVALID_INPUT", "S3_FETCH_FAILED"}


# ── 단일 메시지 처리 ─────────────────────────────────────────────────────
def _wrap_suite(job_id: str, suite: dict[str, Any]) -> dict[str, Any]:
    """AIdoc §6-1 의 S3 결과 파일 봉투 형식."""
    return {
        "jobId": job_id,
        "status": "completed",
        "ts": int(time.time()),
        "result": suite,
    }


def process_message(msg: dict[str, Any]) -> None:
    """
    한 메시지 처리. 예외 발생 시 호출자에게 전파 — 호출자가 일시/영구 분류.
    """
    body = msg["body"]
    receipt = msg["receipt_handle"]

    job_id          = body.get("job_id") or ""
    summary_url     = body.get("summary_s3_url") or ""
    bref_url        = body.get("bref_s3_url") or ""
    callback        = body.get("callback") or {}
    result_prefix   = callback.get("result_s3_prefix") or ""
    options         = body.get("options") or {}

    if not (job_id and summary_url and bref_url and result_prefix):
        # 영구 실패: 재시도해도 동일하게 깨짐
        err_url = s3_service.join_prefix(result_prefix or "s3://invalid/", "result/error.json") \
            if result_prefix else ""
        if result_prefix:
            try:
                s3_service.upload_json_to_s3(
                    err_url,
                    _error_doc(job_id, "INVALID_INPUT", "필수 필드 누락 (job_id/summary/bref/result_prefix)"),
                )
            except Exception as e:
                logger.error("error.json 업로드 실패: %s", e)
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(job_id, "INVALID_INPUT", "필수 필드 누락", err_url),
            )
        sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
        return

    result_s3_url = s3_service.join_prefix(result_prefix, "scenarios.json")
    error_s3_url  = s3_service.join_prefix(result_prefix, "error.json")

    logger.info("▶ job_id=%s summary=%s bref=%s", job_id, summary_url, bref_url)
    redis_service.publish_progress(
        job_id,
        message="AI 워커가 작업을 수신했습니다",
        stage=redis_service.STAGE_RECEIVED,
        extra={"resultS3Url": result_s3_url},
    )

    # 1. 멱등성 체크 (AIdoc §17-10)
    try:
        if s3_service.head_exists(result_s3_url):
            logger.info("이미 처리됨 — 스킵: %s", result_s3_url)
            redis_service.publish_progress(
                job_id,
                message="이미 처리된 작업 — 스킵",
                stage=redis_service.STAGE_SKIPPED,
                extra={"resultS3Url": result_s3_url},
            )
            sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
            return
    except Exception as e:
        logger.warning("멱등성 head 실패 — 그대로 처리 진행: %s", e)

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
        try:
            s3_service.upload_json_to_s3(error_s3_url, _error_doc(job_id, "S3_FETCH_FAILED", str(e), e))
        except Exception as up_e:
            logger.error("error.json 업로드 실패: %s", up_e)
        # FAILED 이벤트는 backend QaScenarioResultConsumer 가 결과 큐 수신 시 발행함 — 중복 방지
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(job_id, "S3_FETCH_FAILED", str(e), error_s3_url),
            )
        # 영구 실패 → 작업 큐 삭제
        sqs_service.delete_message(SQS_WORK_QUEUE_URL, receipt)
        return

    # 3. 모델 추론
    redis_service.publish_progress(
        job_id,
        message="모델이 시나리오를 생성하는 중입니다",
        stage=redis_service.STAGE_INFERENCING,
        extra={"model": model_service.get_model_label()},
    )
    try:
        suite, model_used, stats = model_service.generate_scenarios(summary, brief, options=options)
    except RuntimeError as e:
        # 일시 실패 (모델 미적재/타임아웃/OOM 추정) → 재시도 가능
        msg_str = str(e)
        code = "MODEL_LOAD_FAILED" if "not loaded" in msg_str else "MODEL_TIMEOUT"
        if "out of memory" in msg_str.lower() or "oom" in msg_str.lower():
            code = "OOM"
        logger.exception("추론 실패: %s", code)
        try:
            s3_service.upload_json_to_s3(error_s3_url, _error_doc(job_id, code, msg_str, e))
        except Exception as up_e:
            logger.error("error.json 업로드 실패: %s", up_e)
        # FAILED 이벤트는 backend QaScenarioResultConsumer 가 결과 큐 fail 메시지 수신 시 발행
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(job_id, code, msg_str, error_s3_url),
            )
        # 일시 실패 → DeleteMessage 호출 X → SQS 자동 재시도
        return
    except Exception as e:
        logger.exception("추론 중 예기치 못한 예외")
        try:
            s3_service.upload_json_to_s3(error_s3_url, _error_doc(job_id, "UNKNOWN", str(e), e))
        except Exception as up_e:
            logger.error("error.json 업로드 실패: %s", up_e)
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(job_id, "UNKNOWN", str(e), error_s3_url),
            )
        return  # 일시 실패 처리 — 재시도

    # 4. 결과 업로드 (AIdoc §6-1 봉투 형식)
    scenario_count = len(suite.get("scenarios") or [])
    redis_service.publish_progress(
        job_id,
        message="생성된 시나리오를 업로드하는 중입니다",
        stage=redis_service.STAGE_UPLOADING_RESULT,
        extra={
            "scenarioCount": scenario_count,
            "inferenceSeconds": stats.get("inference_seconds"),
        },
    )
    try:
        s3_service.upload_json_to_s3(result_s3_url, _wrap_suite(job_id, suite))
    except Exception as e:
        logger.exception("scenarios.json 업로드 실패")
        try:
            s3_service.upload_json_to_s3(error_s3_url, _error_doc(job_id, "S3_UPLOAD_FAILED", str(e), e))
        except Exception:
            pass
        if SQS_RESULT_QUEUE_URL:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _fail_payload(job_id, "S3_UPLOAD_FAILED", str(e), error_s3_url),
            )
        return  # 일시 실패 — DeleteMessage X

    # 시나리오 검토용 캐시 (qa:scenarios:{job_id}) — backend QaScenarioEditService 가 읽음
    try:
        redis_service.save_qa_result(job_id, suite, model_used=model_used)
    except Exception as e:
        logger.warning("qa 결과 Redis 캐시 실패 (S3 는 OK, 진행 계속): %s", e)

    # 5. 결과 큐 send (AIdoc §17-11 순서: S3 → 결과 큐 → 작업 큐 delete)
    if SQS_RESULT_QUEUE_URL:
        try:
            sqs_service.send_message(
                SQS_RESULT_QUEUE_URL,
                _success_payload(job_id, result_s3_url, suite, model_used, stats),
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
    logger.info("SQS poll 시작 — work=%s result=%s idle_timeout=%ds",
                SQS_WORK_QUEUE_URL, SQS_RESULT_QUEUE_URL or "(unset)", IDLE_TIMEOUT_SEC)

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
