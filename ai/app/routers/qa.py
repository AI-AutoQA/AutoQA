import asyncio
import uuid

from fastapi import APIRouter, HTTPException

from app import model_service
from app.schemas import QAAnalyzeRequest, QAAnalyzeResponse, QAResultResponse
from app.services import redis_service, s3_service

router = APIRouter(prefix="/qa", tags=["qa"])


@router.post("/analyze", response_model=QAAnalyzeResponse)
async def analyze(request: QAAnalyzeRequest) -> QAAnalyzeResponse:
    """
    웹페이지 분석 JSON이 저장된 S3 주소를 받아 QA 시나리오를 생성하고 Redis에 저장한다.

    - **s3_url**: 웹페이지 분석 JSON 파일의 S3 주소 (s3://bucket/key 또는 HTTPS 형식)
    - **job_id**: 작업 식별자 (미제공 시 자동 생성)
    """
    job_id = request.job_id or str(uuid.uuid4())

    # 1. S3에서 웹페이지 분석 JSON 조회
    try:
        analysis = await asyncio.to_thread(s3_service.fetch_json_from_s3, request.s3_url)
    except (ValueError, RuntimeError) as e:
        raise HTTPException(status_code=400, detail=f"S3 파일 조회 실패: {e}") from e

    # 2. 모델 추론 (블로킹 작업을 스레드 풀에서 실행)
    qa_result, model_used, fallback = await asyncio.to_thread(
        model_service.generate_qa_from_analysis, analysis
    )

    # 3. Redis에 결과 저장
    try:
        redis_key = await asyncio.to_thread(redis_service.save_qa_result, job_id, qa_result)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Redis 저장 실패: {e}") from e

    return QAAnalyzeResponse(
        status="completed",
        job_id=job_id,
        redis_key=redis_key,
        model_used=model_used,
        fallback=fallback,
    )


@router.get("/result/{job_id}", response_model=QAResultResponse)
async def get_result(job_id: str) -> QAResultResponse:
    """Redis에 저장된 QA 시나리오 결과를 조회한다."""
    try:
        result = await asyncio.to_thread(redis_service.get_qa_result, job_id)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Redis 조회 실패: {e}") from e

    if result is None:
        raise HTTPException(status_code=404, detail=f"job_id '{job_id}' 결과를 찾을 수 없습니다.")

    return QAResultResponse(job_id=job_id, result=result)
