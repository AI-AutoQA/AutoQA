"""
S3에서 JSON 파일을 가져오는 서비스.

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
from typing import Any

logger = logging.getLogger(__name__)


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
    try:
        import boto3
        from botocore.exceptions import ClientError
    except ImportError as e:
        raise RuntimeError(f"boto3 미설치: {e}") from e

    bucket, key = parse_s3_url(s3_url)
    logger.info("S3 파일 조회: s3://%s/%s", bucket, key)

    kwargs: dict[str, Any] = {}
    region = os.getenv("AWS_REGION") or os.getenv("AWS_DEFAULT_REGION")
    if region:
        kwargs["region_name"] = region

    s3_client = boto3.client("s3", **kwargs)

    try:
        resp = s3_client.get_object(Bucket=bucket, Key=key)
        content = resp["Body"].read().decode("utf-8")
        result = json.loads(content)
        logger.info("S3 파일 조회 완료: %d bytes", len(content))
        return result
    except ClientError as e:
        code = e.response["Error"]["Code"]
        raise RuntimeError(f"S3 조회 실패 [{bucket}/{key}] ({code}): {e}") from e
    except json.JSONDecodeError as e:
        raise ValueError(f"S3 파일 JSON 파싱 실패: {e}") from e
