from pydantic import BaseModel


# ── GET /health ───────────────────────────────────────────────────────────

class HealthResponse(BaseModel):
    status: str
    model_loaded: bool
    model_used: str
    redis_connected: bool
