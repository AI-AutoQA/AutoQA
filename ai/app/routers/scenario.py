from fastapi import APIRouter
from app import model_service
from app.schemas import ScenarioRequest, ScenarioResponse

router = APIRouter()


@router.post("/generate-scenario", response_model=ScenarioResponse)
async def generate_scenario(request: ScenarioRequest) -> ScenarioResponse:
    """
    대상 URL과 테스트 유형을 받아 자연어 시나리오를 반환한다.

    - **target_url**: 분석할 URL
    - **test_type**: smoke | regression | custom
    - **scenario_hint**: 커스텀 유형에서 사용할 자연어 힌트 (선택)
    """
    scenario, model_used, fallback = model_service.generate_scenario(
        target_url=request.target_url,
        test_type=request.test_type,
        scenario_hint=request.scenario_hint,
    )
    return ScenarioResponse(
        scenario=scenario,
        model_used=model_used,
        fallback=fallback,
    )
