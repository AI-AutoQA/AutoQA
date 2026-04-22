"""
Redis 연동 서비스.

QA 시나리오 결과를 Redis에 저장하고 조회한다.
키 형식: qa:{job_id}
TTL: REDIS_TTL_SECONDS 환경변수로 설정 (기본 86400초 = 24시간)
"""

import json
import logging
import os
from typing import Any, Optional

logger = logging.getLogger(__name__)

_redis_client = None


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


def save_qa_result(job_id: str, result: dict[str, Any]) -> str:
    """QA 결과를 Redis에 저장하고 키를 반환한다."""
    ttl = int(os.getenv("REDIS_TTL_SECONDS", "86400"))
    key = f"qa:{job_id}"

    client = _get_client()
    client.setex(key, ttl, json.dumps(result, ensure_ascii=False))
    logger.info("Redis 저장 완료: key=%s ttl=%ds", key, ttl)
    return key


def get_qa_result(job_id: str) -> Optional[dict[str, Any]]:
    """Redis에서 QA 결과를 조회한다. 없으면 None을 반환한다."""
    key = f"qa:{job_id}"
    value = _get_client().get(key)
    if value is None:
        return None
    return json.loads(value)


def reset_client() -> None:
    """테스트/재연결용 클라이언트 초기화."""
    global _redis_client
    _redis_client = None
