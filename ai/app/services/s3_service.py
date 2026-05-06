"""
S3 입출력 서비스.

지원 URL 형식:
  - s3://bucket-name/path/to/file.json
  - https://bucket.s3.amazonaws.com/path/to/file.json
  - https://bucket.s3.region.amazonaws.com/path/to/file.json

AWS 자격증명은 환경변수(AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY) 또는
IAM 역할(EC2/ECS)에서 자동으로 읽힌다.
"""

import json
import logging
import os
import re
from typing import Any, Optional

logger = logging.getLogger(__name__)

_s3_client = None


def _get_client():
    global _s3_client
    if _s3_client is not None:
        return _s3_client
    import boto3
    kwargs: dict[str, Any] = {}
    region = os.getenv("AWS_REGION") or os.getenv("AWS_DEFAULT_REGION")
    if region:
        kwargs["region_name"] = region
    endpoint = os.getenv("AWS_ENDPOINT_URL")  # LocalStack 용
    if endpoint:
        kwargs["endpoint_url"] = endpoint
    _s3_client = boto3.client("s3", **kwargs)
    return _s3_client


def parse_s3_url(s3_url: str) -> tuple[str, str]:
    """S3 URL을 (bucket, key) 로 파싱한다."""
    if s3_url.startswith("s3://"):
        match = re.match(r"s3://([^/]+)/(.+)", s3_url)
        if not match:
            raise ValueError(f"잘못된 S3 URI 형식: {s3_url}")
        return match.group(1), match.group(2)

    if "amazonaws.com" in s3_url:
        # https://bucket.s3[.region].amazonaws.com/key
        match = re.match(r"https://([^.]+)\.s3[^/]*/(.+)", s3_url)
        if not match:
            raise ValueError(f"잘못된 S3 HTTPS URL 형식: {s3_url}")
        return match.group(1), match.group(2)

    raise ValueError(f"지원하지 않는 S3 URL 형식: {s3_url}")


def fetch_json_from_s3(s3_url: str) -> dict[str, Any]:
    """S3에서 JSON 파일을 다운로드하여 dict 로 반환한다."""
    from botocore.exceptions import ClientError
    bucket, key = parse_s3_url(s3_url)
    logger.info("S3 GET: s3://%s/%s", bucket, key)
    try:
        resp = _get_client().get_object(Bucket=bucket, Key=key)
        content = resp["Body"].read().decode("utf-8")
        result = json.loads(content)
        logger.info("S3 GET 완료: %d bytes", len(content))
        return result
    except ClientError as e:
        code = e.response["Error"]["Code"]
        raise RuntimeError(f"S3 조회 실패 [{bucket}/{key}] ({code}): {e}") from e
    except json.JSONDecodeError as e:
        raise ValueError(f"S3 파일 JSON 파싱 실패: {e}") from e


def upload_json_to_s3(s3_url: str, payload: dict[str, Any]) -> None:
    """JSON 객체를 S3에 업로드한다."""
    from botocore.exceptions import ClientError
    bucket, key = parse_s3_url(s3_url)
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    logger.info("S3 PUT: s3://%s/%s (%d bytes)", bucket, key, len(body))
    try:
        _get_client().put_object(
            Bucket=bucket, Key=key, Body=body,
            ContentType="application/json; charset=utf-8",
        )
    except ClientError as e:
        code = e.response["Error"]["Code"]
        raise RuntimeError(f"S3 업로드 실패 [{bucket}/{key}] ({code}): {e}") from e


def head_exists(s3_url: str) -> bool:
    """S3 객체 존재 여부 확인 (멱등성 체크용)."""
    from botocore.exceptions import ClientError
    bucket, key = parse_s3_url(s3_url)
    logger.debug("S3 HEAD: s3://%s/%s", bucket, key)
    try:
        _get_client().head_object(Bucket=bucket, Key=key)
        logger.info("S3 HEAD 존재함: s3://%s/%s", bucket, key)
        return True
    except ClientError as e:
        code = e.response["Error"]["Code"]
        if code in ("404", "NoSuchKey", "NotFound"):
            logger.info("S3 HEAD 없음 (멱등성 OK): s3://%s/%s", bucket, key)
            return False
        logger.error("S3 HEAD 실패: s3://%s/%s code=%s err=%s", bucket, key, code, e)
        raise RuntimeError(f"S3 head 실패 [{bucket}/{key}] ({code}): {e}") from e


def join_prefix(prefix_url: str, *parts: str) -> str:
    """s3://.../prefix/ 와 파일명을 결합한다."""
    base = prefix_url.rstrip("/")
    suffix = "/".join(p.strip("/") for p in parts if p)
    return f"{base}/{suffix}"
