"""
Redis 연동 서비스.

Backend 와 동일한 pub/sub 채널을 통해 진행 상태를 발행한다 — backend 의
QaRedisSubscriber 가 `qa:*` 패턴을 구독하며, 받은 메시지를 STOMP
`/topic/qa/report/{reportId}/{stage}` 로 자동 릴레이한다.

  - 채널: qa:report:{reportId}:scenario-generate     ← AI 가 publish
          (backend QaRedisPublisher 가 STARTED/DONE/FAILED 발행하는 것과 동일 채널)
  - 키:   qa:scenarios:{job_id}  : 시나리오 검토용 캐시 (TTL = REDIS_TTL_SECONDS, 기본 24h)
            backend QaScenarioEditService 가 직접 읽어 편집/조회하므로 키/포맷이
            QaRedisScenarioData 와 정확히 일치해야 한다 — 어긋나면 백엔드가 NPE 또는
            EntityNotFoundException 으로 실패.
            backend `qa:pipeline:{reportId}` 와는 별개의 결과 스냅샷.
"""

import datetime
import json
import logging
import os
from typing import Any, Optional

logger = logging.getLogger(__name__)

_redis_client = None

# Backend QaEvent eventType 와 동일 컨벤션.
# - SCENARIO_GENERATE_STARTED   → backend 가 SQS publish 직전 발행 (AI 요청)
# - SCENARIO_GENERATE_PROCESSING → AI 가 작업 진행 중 발행 (작업중)
# - SCENARIO_GENERATE_DONE      → backend 가 결과 큐 수신 시 발행 (작업완료)
# - SCENARIO_GENERATE_FAILED    → backend 가 결과 큐 fail 수신 시 발행
EVENT_PROCESSING = "SCENARIO_GENERATE_PROCESSING"

# data.stage 세부 단계 (선택 — frontend 가 더 세밀한 진행률 표시 가능)
STAGE_RECEIVED          = "RECEIVED"
STAGE_DOWNLOADING_INPUT = "DOWNLOADING_INPUT"
STAGE_INFERENCING       = "INFERENCING"
STAGE_UPLOADING_RESULT  = "UPLOADING_RESULT"
STAGE_SKIPPED           = "SKIPPED"


def _get_client():
    global _redis_client
    if _redis_client is not None:
        return _redis_client

    try:
        import redis
    except ImportError as e:
        raise RuntimeError(f"redis 패키지 미설치: {e}") from e

    host = os.getenv("REDIS_HOST", "localhost")
    port = int(os.getenv("REDIS_PORT", "6379"))
    db = int(os.getenv("REDIS_DB", "0"))
    password = os.getenv("REDIS_PASSWORD") or None

    _redis_client = redis.Redis(
        host=host,
        port=port,
        db=db,
        password=password,
        decode_responses=True,
        socket_connect_timeout=5,
        socket_timeout=10,
    )
    logger.info("Redis 클라이언트 생성 완료: %s:%s db=%s", host, port, db)
    return _redis_client


def ping() -> bool:
    """Redis 연결 상태를 확인한다."""
    try:
        return _get_client().ping()
    except Exception as e:
        logger.warning("Redis ping 실패: %s", e)
        return False


def _to_redis_scenario_data(
    job_id: str,
    suite: dict[str, Any],
    model_used: str = "",
    fallback: bool = False,
) -> dict[str, Any]:
    """모델이 출력한 QA suite 를 backend QaRedisScenarioData 포맷으로 변환.

    backend 스키마 (`QaRedisScenarioData`):
      { job_id, scenario_count, scenarios:[{page_index,scenario_index,name,steps}], model_used, fallback }

    page_index 는 scenario.preconditions[0].goto.url 을 보고 같은 url 끼리 그룹핑한
    0-based 순번으로 부여 — 단일 페이지 suite 면 전부 0.
    """
    raw_scenarios = suite.get("scenarios") or []
    page_index_by_url: dict[str, int] = {}
    items: list[dict[str, Any]] = []
    for sc_idx, sc in enumerate(raw_scenarios):
        if not isinstance(sc, dict):
            continue
        # 첫 goto step 의 url 로 page_index 결정
        goto_url = ""
        for st in (sc.get("preconditions") or []):
            if isinstance(st, dict) and st.get("type") == "goto" and isinstance(st.get("url"), str):
                goto_url = st["url"]
                break
        if goto_url not in page_index_by_url:
            page_index_by_url[goto_url] = len(page_index_by_url)
        page_index = page_index_by_url[goto_url]

        # backend ScenarioItem 은 preconditions 와 steps 를 합쳐 하나의 steps[] 로 본다
        steps_combined: list[dict[str, Any]] = []
        for src in ("preconditions", "steps"):
            for st in (sc.get(src) or []):
                if isinstance(st, dict):
                    steps_combined.append(st)

        items.append({
            "page_index": page_index,
            "scenario_index": sc_idx,
            "name": sc.get("title") or sc.get("scenarioId") or f"scenario-{sc_idx}",
            "steps": steps_combined,
        })

    return {
        "job_id": job_id,
        "scenario_count": len(items),
        "scenarios": items,
        "model_used": model_used or "",
        "fallback": bool(fallback),
    }


def save_qa_result(
    job_id: str,
    suite: dict[str, Any],
    model_used: str = "",
    fallback: bool = False,
) -> str:
    """QA suite 를 backend 가 읽는 포맷으로 변환해 `qa:scenarios:{job_id}` 에 저장.

    backend `QaScenarioEditService` 가 동일 키/포맷으로 읽으므로 호환 필수.
    """
    ttl = int(os.getenv("REDIS_TTL_SECONDS", "86400"))
    key = f"qa:scenarios:{job_id}"

    payload = _to_redis_scenario_data(job_id, suite, model_used=model_used, fallback=fallback)
    client = _get_client()
    client.setex(key, ttl, json.dumps(payload, ensure_ascii=False))
    logger.info("Redis 저장 완료: key=%s scenario_count=%d ttl=%ds",
                key, payload["scenario_count"], ttl)
    return key


def get_qa_result(job_id: str) -> Optional[dict[str, Any]]:
    """Redis 에서 QaRedisScenarioData 포맷의 시나리오 데이터를 조회한다."""
    key = f"qa:scenarios:{job_id}"
    value = _get_client().get(key)
    if value is None:
        return None
    return json.loads(value)


def publish_progress(
    job_id: str,
    event_type: str = EVENT_PROCESSING,
    message: str = "",
    stage: Optional[str] = None,
    extra: Optional[dict[str, Any]] = None,
) -> bool:
    """
    Backend QaRedisPublisher 와 동일 채널·포맷으로 진행 이벤트를 발행한다.

    채널: qa:report:{job_id}:scenario-generate
    payload: backend QaEvent 와 동일 — {eventType, reportId, jobId, timestamp, message, data?}

    Backend 의 QaRedisSubscriber 가 자동 STOMP 릴레이 → frontend 소켓 수신.
    Pub/Sub 이므로 backend 가 같은 시점에 다른 SET 작업을 해도 충돌 없음.

    Redis 장애는 추론 실패가 아니므로 fail-soft (False 반환).
    """
    channel = f"qa:report:{job_id}:scenario-generate"
    # backend QaEvent.timestamp 형식: "yyyy-MM-dd'T'HH:mm:ss"
    timestamp = datetime.datetime.now().strftime("%Y-%m-%dT%H:%M:%S")

    event: dict[str, Any] = {
        "eventType": event_type,
        "reportId": job_id,
        "jobId": job_id,
        "timestamp": timestamp,
        "message": message or "",
    }
    data: dict[str, Any] = {}
    if stage is not None:
        data["stage"] = stage
    if extra:
        data.update(extra)
    if data:
        event["data"] = data

    try:
        _get_client().publish(channel, json.dumps(event, ensure_ascii=False))
        logger.info("Redis publish: channel=%s eventType=%s stage=%s",
                    channel, event_type, stage or "-")
        return True
    except Exception as e:
        logger.warning("Redis publish 실패 (job_id=%s eventType=%s): %s",
                       job_id, event_type, e)
        return False


def reset_client() -> None:
    """테스트/재연결용 클라이언트 초기화."""
    global _redis_client
    _redis_client = None
