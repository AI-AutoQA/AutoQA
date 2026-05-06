import logging
import os
import time
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

load_dotenv()

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="[%(asctime)s] %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("ai.app")

from app import model_service
from app.routers import qa as qa_router
from app.schemas import HealthResponse
from app.services import redis_service


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("=== AutoQA AI Server 시작 (FastAPI lifespan) ===")
    t0 = time.time()
    logger.info("모델 로드 시작...")
    model_service.load_model()
    if model_service.is_model_loaded():
        logger.info("모델 로드 완료 (%.1fs) — label=%s",
                    time.time() - t0, model_service.get_model_label())
    else:
        logger.error("모델 로드 실패 — /health 가 model_loaded=false 로 응답함")

    logger.info("Redis 연결 확인 중...")
    if redis_service.ping():
        logger.info("Redis 연결 확인 완료")
    else:
        logger.warning("Redis 연결 실패 — QA 결과 저장이 불가능합니다.")

    logger.info("=== Lifespan startup 완료 — 요청 수락 시작 ===")
    yield
    logger.info("=== AutoQA AI Server 종료 ===")


app = FastAPI(
    title="AutoQA AI Server",
    description="Qwen3-8B Stage A (LoRA merged) 기반 웹페이지 QA 시나리오 자동 생성 API",
    version="2.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(qa_router.router, prefix="/api")


@app.get("/health", response_model=HealthResponse, tags=["health"])
def health() -> HealthResponse:
    model_loaded = model_service.is_model_loaded()
    redis_ok = redis_service.ping()
    logger.debug("health check: model_loaded=%s redis=%s", model_loaded, redis_ok)
    return HealthResponse(
        status="ok",
        model_loaded=model_loaded,
        model_used=model_service.get_model_label(),
        redis_connected=redis_ok,
    )
