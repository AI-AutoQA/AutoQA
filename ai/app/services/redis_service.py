"""
Redis 연동 서비스.

Backend 와 동일한 pub/sub 채널을 통해 진행 상태를 발행한다 — backend 의
QaRedisSubscriber 가 `qa:*` 패턴을 구독하며, 받은 메시지를 STOMP
`/topic/qa/report/{reportId}/{stage}` 로 자동 릴레이한다.

  - 채널: qa:report:{reportId}:scenario-generate     ← AI 가 publish
          (backend QaRedisPublisher 가 STARTED/DONE/FAILED 발행하는 것과 동일 채널)
  - 키:   qa:scenarios:{job_id}:meta       : suite 상단 메타 (suiteId/title/description/
                                              analysisContext/environment/defaults
                                              + job_id/model_used/fallback/scenario_count)
          qa:scenarios:{job_id}:scenarios  : scenarios 리스트(JSON 배열) 본문 그대로
          TTL = REDIS_TTL_SECONDS (기본 24h).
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


_META_FIELDS = (
    "suiteId", "title", "description",
    "analysisContext", "environment", "defaults",
)


def meta_key(job_id: str) -> str:
    return f"qa:scenarios:{job_id}:meta"


def scenarios_key(job_id: str) -> str:
    return f"qa:scenarios:{job_id}:scenarios"


def user_prompt_key(report_id: str) -> str:
    return f"qa:user-prompt:{report_id}"


def get_user_prompt(report_id: str, max_chars: int = 2000) -> str:
    """Return the optional user request text for scenario generation."""
    if not report_id:
        return ""

    key = user_prompt_key(report_id)
    try:
        raw = _get_client().get(key)
    except Exception as e:
        logger.warning("Redis user prompt 조회 실패 (key=%s): %s", key, e)
        return ""

    if raw is None:
        return ""

    text = str(raw).strip()
    if max_chars > 0 and len(text) > max_chars:
        logger.info("Redis user prompt 길이 제한 적용: key=%s chars=%d max=%d", key, len(text), max_chars)
        text = text[:max_chars].rstrip()
    return text


def meta_exists(job_id: str) -> bool:
    """멱등성 체크용 — meta 키가 이미 있으면 처리 완료된 작업."""
    try:
        return bool(_get_client().exists(meta_key(job_id)))
    except Exception as e:
        logger.warning("Redis EXISTS 실패 (job_id=%s): %s", job_id, e)
        return False


def save_qa_result(
    job_id: str,
    suite: dict[str, Any],
    model_used: str = "",
    fallback: bool = False,
) -> tuple[str, str]:
    """QA suite 를 meta / scenarios 두 키로 분리해 저장.

    - `qa:scenarios:{job_id}:meta`      : suite 상단 메타 + job_id/model_used/fallback/scenario_count
    - `qa:scenarios:{job_id}:scenarios` : suite["scenarios"] 리스트 본문 그대로 (JSON 배열)

    Returns:
        (meta_key, scenarios_key)
    """
    ttl = int(os.getenv("REDIS_TTL_SECONDS", "86400"))
    scenarios = suite.get("scenarios") or []

    meta: dict[str, Any] = {k: suite[k] for k in _META_FIELDS if k in suite}
    meta["job_id"] = job_id
    meta["model_used"] = model_used or ""
    meta["fallback"] = bool(fallback)
    meta["scenario_count"] = len(scenarios)

    mkey = meta_key(job_id)
    skey = scenarios_key(job_id)
    client = _get_client()
    pipe = client.pipeline()
    pipe.setex(mkey, ttl, json.dumps(meta, ensure_ascii=False))
    pipe.setex(skey, ttl, json.dumps(scenarios, ensure_ascii=False))
    pipe.execute()
    logger.info("Redis 저장 완료: meta=%s scenarios=%s scenario_count=%d ttl=%ds",
                mkey, skey, len(scenarios), ttl)
    return mkey, skey


def get_qa_result(job_id: str) -> Optional[dict[str, Any]]:
    """meta + scenarios 두 키를 합쳐 한 dict 로 반환. 둘 중 하나라도 없으면 None."""
    client = _get_client()
    mkey = meta_key(job_id)
    skey = scenarios_key(job_id)
    meta_raw, sc_raw = client.mget(mkey, skey)
    if meta_raw is None or sc_raw is None:
        return None
    meta = json.loads(meta_raw)
    meta["scenarios"] = json.loads(sc_raw)
    return meta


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
