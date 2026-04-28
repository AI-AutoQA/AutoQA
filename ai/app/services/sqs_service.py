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
    resp = _get_client().receive_message(
        QueueUrl=queue_url,
        MaxNumberOfMessages=max_messages,
        WaitTimeSeconds=wait_time_seconds,
        VisibilityTimeout=visibility_timeout,
    )
    msgs = resp.get("Messages") or []
    if not msgs:
        return None
    m = msgs[0]
    try:
        body = json.loads(m["Body"])
    except json.JSONDecodeError as e:
        logger.error("SQS 메시지 JSON 파싱 실패: %s body=%r", e, m.get("Body"))
        body = {"_raw": m.get("Body"), "_parse_error": str(e)}
    return {
        "body": body,
        "receipt_handle": m["ReceiptHandle"],
        "message_id": m.get("MessageId"),
    }


def delete_message(queue_url: str, receipt_handle: str) -> None:
    _get_client().delete_message(QueueUrl=queue_url, ReceiptHandle=receipt_handle)


def send_message(queue_url: str, body: dict[str, Any]) -> str:
    payload = json.dumps(body, ensure_ascii=False)
    resp = _get_client().send_message(QueueUrl=queue_url, MessageBody=payload)
    return resp.get("MessageId", "")


def change_visibility(queue_url: str, receipt_handle: str, seconds: int) -> None:
    _get_client().change_message_visibility(
        QueueUrl=queue_url,
        ReceiptHandle=receipt_handle,
        VisibilityTimeout=seconds,
    )
