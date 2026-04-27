from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

load_dotenv()

from app import model_service
from app.routers import scenario
from app.routers import qa as qa_router
from app.schemas import HealthResponse
from app.services import redis_service


@asynccontextmanager
async def lifespan(app: FastAPI):
    model_service.load_model()

    if redis_service.ping():
        import logging
        logging.getLogger(__name__).info("Redis 연결 확인 완료")
    else:
        import logging
        logging.getLogger(__name__).warning("Redis 연결 실패 — QA 결과 저장이 불가능합니다.")

    yield


app = FastAPI(
    title="AutoQA AI Server",
    description="Gemma4 기반 웹페이지 QA 시나리오 자동 생성 API",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(qa_router.router, prefix="/api")
app.include_router(scenario.router, prefix="/api")


@app.get("/health", response_model=HealthResponse, tags=["health"])
def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        model_loaded=model_service.is_model_loaded(),
        model_used=model_service.get_model_label(),
        redis_connected=redis_service.ping(),
    )
