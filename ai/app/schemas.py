from typing import Any, Optional
from pydantic import BaseModel


# ── POST /api/qa/analyze (로컬 테스트용) ──────────────────────────────────

class QAAnalyzeRequest(BaseModel):
    summary_s3_url: str                # s3://bucket/jobs/{job_id}/summary.json
    bref_s3_url: str                   # s3://bucket/jobs/{job_id}/bref.json
    job_id: Optional[str] = None       # 미제공 시 서버에서 UUID 생성


class QAAnalyzeResponse(BaseModel):
    status: str                        # "completed"
    job_id: str
    redis_key: str
    model_used: str
    scenario_count: int
    stats: dict[str, Any]


# ── GET /api/qa/result/{job_id} ───────────────────────────────────────────

class QAResultResponse(BaseModel):
    job_id: str
    result: dict[str, Any]


# ── GET /health ───────────────────────────────────────────────────────────

class HealthResponse(BaseModel):
    status: str
    model_loaded: bool
    model_used: str
    redis_connected: bool
