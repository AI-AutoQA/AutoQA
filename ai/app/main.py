from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import model_service
from app.routers import scenario
from app.schemas import HealthResponse


@asynccontextmanager
async def lifespan(app: FastAPI):
    # 시작 시 모델 로드 (폴백 포함)
    model_service.load_model()
    yield
    # 종료 시 추가 정리가 필요하면 여기에 작성


app = FastAPI(
    title="AutoQA AI Server",
    description="Gemma 기반 E2E 테스트 시나리오 생성 서빙 API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(scenario.router, prefix="/api")


@app.get("/health", response_model=HealthResponse, tags=["health"])
def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        model_loaded=model_service.is_model_loaded(),
        model_used=model_service.get_model_label(),
    )
