"""
SQS 서비스 — Backend ↔ AI Worker 메시지 송수신.

AIdoc.md §4, §7 참조.
"""

import json
import logging
import os
from typing import Any, Optional

logger = logging.getLogger(__name__)

_sqs_client = None


def _get_client():
    global _sqs_client
    if _sqs_client is not None:
        return _sqs_client
    import boto3
    kwargs: dict[str, Any] = {}
    region = os.getenv("AWS_REGION") or os.getenv("AWS_DEFAULT_REGION")
    if region:
        kwargs["region_name"] = region
    endpoint = os.getenv("AWS_ENDPOINT_URL")  # LocalStack 용
    if endpoint:
        kwargs["endpoint_url"] = endpoint
    _sqs_client = boto3.client("sqs", **kwargs)
    return _sqs_client


def _short_queue(queue_url: str) -> str:
    """로그 가독성을 위해 SQS URL 의 큐 이름만 반환."""
    return queue_url.rsplit("/", 1)[-1] if queue_url else "(unset)"


def receive_message(
    queue_url: str,
    wait_time_seconds: int = 20,
    visibility_timeout: int = 600,
    max_messages: int = 1,
) -> Optional[dict[str, Any]]:
    """
    한 메시지를 long-poll 로 수신한다. 메시지가 없으면 None.

    Returns:
        {"body": dict, "receipt_handle": str, "message_id": str} | None
    """
    qn = _short_queue(queue_url)
    logger.debug("SQS receive 시작: queue=%s wait=%ds visibility=%ds",
                 qn, wait_time_seconds, visibility_timeout)
    resp = _get_client().receive_message(
        QueueUrl=queue_url,
        MaxNumberOfMessages=max_messages,
        WaitTimeSeconds=wait_time_seconds,
        VisibilityTimeout=visibility_timeout,
    )
    msgs = resp.get("Messages") or []
    if not msgs:
        logger.debug("SQS receive empty (long-poll timeout): queue=%s", qn)
        return None
    m = msgs[0]
    msg_id = m.get("MessageId")
    try:
        body = json.loads(m["Body"])
    except json.JSONDecodeError as e:
        logger.error("SQS 메시지 JSON 파싱 실패: queue=%s message_id=%s err=%s body=%r",
                     qn, msg_id, e, m.get("Body"))
        body = {"_raw": m.get("Body"), "_parse_error": str(e)}
    job_id = body.get("job_id") if isinstance(body, dict) else None
    logger.info("SQS receive 성공: queue=%s message_id=%s job_id=%s",
                qn, msg_id, job_id or "-")
    return {
        "body": body,
        "receipt_handle": m["ReceiptHandle"],
        "message_id": msg_id,
    }


def delete_message(queue_url: str, receipt_handle: str) -> None:
    qn = _short_queue(queue_url)
    logger.info("SQS delete: queue=%s receipt=%s...", qn, (receipt_handle or "")[:24])
    _get_client().delete_message(QueueUrl=queue_url, ReceiptHandle=receipt_handle)
    logger.info("SQS delete 완료: queue=%s", qn)


def send_message(queue_url: str, body: dict[str, Any]) -> str:
    qn = _short_queue(queue_url)
    job_id = body.get("job_id") if isinstance(body, dict) else None
    status = body.get("status") if isinstance(body, dict) else None
    payload = json.dumps(body, ensure_ascii=False)
    logger.info("SQS send 시작: queue=%s job_id=%s status=%s size=%dB",
                qn, job_id or "-", status or "-", len(payload))
    resp = _get_client().send_message(QueueUrl=queue_url, MessageBody=payload)
    msg_id = resp.get("MessageId", "")
    logger.info("SQS send 완료: queue=%s message_id=%s", qn, msg_id)
    return msg_id


def change_visibility(queue_url: str, receipt_handle: str, seconds: int) -> None:
    qn = _short_queue(queue_url)
    logger.info("SQS change-visibility: queue=%s seconds=%d", qn, seconds)
    _get_client().change_message_visibility(
        QueueUrl=queue_url,
        ReceiptHandle=receipt_handle,
        VisibilityTimeout=seconds,
    )
