"""
로컬/디버그용 REST 엔드포인트.

실서비스 경로는 SQS(`app.worker`)이며, 이 라우터는 수동 테스트용으로만 보존한다.
"""

import asyncio
import logging
import time
import uuid

from fastapi import APIRouter, HTTPException

from app import model_service
from app.schemas import QAAnalyzeRequest, QAAnalyzeResponse, QAResultResponse
from app.services import redis_service, s3_service

logger = logging.getLogger("ai.router.qa")

router = APIRouter(prefix="/qa", tags=["qa"])


@router.post("/analyze", response_model=QAAnalyzeResponse)
async def analyze(request: QAAnalyzeRequest) -> QAAnalyzeResponse:
    """
    summary.json + bref.json 의 S3 URL 을 받아 QA 시나리오를 생성하고 Redis 에 캐시한다.

    실서비스 흐름은 SQS 기반이며 본 엔드포인트는 단순 검증용이다.
    """
    job_id = request.job_id or str(uuid.uuid4())
    t_start = time.time()
    logger.info("▶ POST /api/qa/analyze job_id=%s summary=%s bref=%s",
                job_id, request.summary_s3_url, request.bref_s3_url)

    try:
        logger.info("S3 입력 다운로드 시작 (job_id=%s)", job_id)
        summary = await asyncio.to_thread(s3_service.fetch_json_from_s3, request.summary_s3_url)
        brief   = await asyncio.to_thread(s3_service.fetch_json_from_s3, request.bref_s3_url)
        logger.info("S3 입력 다운로드 완료 (job_id=%s)", job_id)
    except (ValueError, RuntimeError) as e:
        logger.exception("S3 입력 조회 실패 (job_id=%s)", job_id)
        raise HTTPException(status_code=400, detail=f"S3 입력 조회 실패: {e}") from e

    try:
        logger.info("모델 추론 시작 (job_id=%s)", job_id)
        suite, model_used, stats = await asyncio.to_thread(
            model_service.generate_scenarios, summary, brief
        )
        logger.info("모델 추론 완료 (job_id=%s, model=%s, scenarios=%d, %.1fs)",
                    job_id, model_used,
                    len(suite.get("scenarios") or []),
                    stats.get("inference_seconds", 0))
    except RuntimeError as e:
        logger.exception("모델 추론 실패 (job_id=%s)", job_id)
        raise HTTPException(status_code=503, detail=f"모델 추론 실패: {e}") from e

    try:
        logger.info("Redis 저장 시작 (job_id=%s)", job_id)
        redis_key = await asyncio.to_thread(redis_service.save_qa_result, job_id, suite)
        logger.info("Redis 저장 완료 (job_id=%s, key=%s)", job_id, redis_key)
    except Exception as e:
        logger.exception("Redis 저장 실패 (job_id=%s)", job_id)
        raise HTTPException(status_code=500, detail=f"Redis 저장 실패: {e}") from e

    elapsed = time.time() - t_start
    scenario_count = len(suite.get("scenarios") or [])
    logger.info("✓ POST /api/qa/analyze 완료 job_id=%s scenarios=%d total=%.1fs",
                job_id, scenario_count, elapsed)
    return QAAnalyzeResponse(
        status="completed",
        job_id=job_id,
        redis_key=redis_key,
        model_used=model_used,
        scenario_count=scenario_count,
        stats=stats,
    )


@router.get("/result/{job_id}", response_model=QAResultResponse)
async def get_result(job_id: str) -> QAResultResponse:
    logger.info("▶ GET /api/qa/result/%s", job_id)
    try:
        result = await asyncio.to_thread(redis_service.get_qa_result, job_id)
    except Exception as e:
        logger.exception("Redis 조회 실패 (job_id=%s)", job_id)
        raise HTTPException(status_code=500, detail=f"Redis 조회 실패: {e}") from e

    if result is None:
        logger.warning("Redis miss (job_id=%s)", job_id)
        raise HTTPException(status_code=404, detail=f"job_id '{job_id}' 결과를 찾을 수 없습니다.")

    logger.info("✓ GET /api/qa/result/%s hit (scenarios=%d)",
                job_id, result.get("scenario_count", 0))
    return QAResultResponse(job_id=job_id, result=result)
