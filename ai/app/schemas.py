from typing import Any, Optional
from pydantic import BaseModel


# ── POST /api/qa/analyze ──────────────────────────────────────────────────

class QAAnalyzeRequest(BaseModel):
    s3_url: str                        # s3://bucket/path/to/analysis.json
    job_id: Optional[str] = None       # 미제공 시 서버에서 UUID 생성


class QAAnalyzeResponse(BaseModel):
    status: str                        # "completed"
    job_id: str
    redis_key: str                     # Redis에 저장된 키 (qa:{job_id})
    model_used: str
    fallback: bool                     # 모델 미적재 시 True


# ── GET /api/qa/result/{job_id} ───────────────────────────────────────────

class QAResultResponse(BaseModel):
    job_id: str
    result: dict[str, Any]


# ── POST /api/generate-scenario (기존 호환) ───────────────────────────────

class ScenarioRequest(BaseModel):
    target_url: str
    test_type: str = "smoke"           # smoke | regression | custom
    scenario_hint: Optional[str] = None


class ScenarioResponse(BaseModel):
    scenario: str
    model_used: str
    fallback: bool


# ── GET /health ───────────────────────────────────────────────────────────

class HealthResponse(BaseModel):
    status: str
    model_loaded: bool
    model_used: str
    redis_connected: bool
