from typing import Optional
from pydantic import BaseModel, HttpUrl


# ── POST /generate-scenario ──────────────────────────────────────────────

class ScenarioRequest(BaseModel):
    target_url: str
    test_type: str = "smoke"           # smoke | regression | custom
    scenario_hint: Optional[str] = None  # 자연어 힌트 (커스텀 유형에서 사용)


class ScenarioResponse(BaseModel):
    scenario: str          # 생성된 자연어 시나리오 (단계 목록)
    model_used: str        # "gemma-finetuned" | "template-fallback"
    fallback: bool         # 모델 미적재 시 True


# ── GET /health ───────────────────────────────────────────────────────────

class HealthResponse(BaseModel):
    status: str
    model_loaded: bool
    model_used: str
