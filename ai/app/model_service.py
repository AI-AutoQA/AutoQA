"""
AutoQA 모델 서비스.

시작 시 /ai/models 디렉터리를 확인한다:
  - adapter_config.json 이 있으면 PEFT LoRA 어댑터로 로드한다.
  - config.json 이 있으면 전체 fine-tuned 모델로 로드한다.
  - 아무 파일도 없으면 템플릿 폴백 모드로 동작한다.

Colab에서 학습 후 /ai/models 에 어댑터 또는 모델 파일을 배치하면
재빌드 없이 자동으로 모델 서빙 모드로 전환된다.
"""

import json
import logging
import os
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)

MODELS_DIR     = Path(__file__).parent.parent / "models"
BASE_MODEL_ID  = os.getenv("BASE_MODEL_ID", "google/gemma-3-4b-it")
MAX_NEW_TOKENS = int(os.getenv("MAX_NEW_TOKENS", "2048"))
DEVICE_MAP     = os.getenv("DEVICE_MAP", "auto")

# 모듈 수준 싱글톤
_tokenizer   = None
_model       = None
_model_label = "template-fallback"
_loaded      = False


def load_model() -> None:
    """애플리케이션 시작 시 한 번 호출한다."""
    global _tokenizer, _model, _model_label, _loaded

    has_adapter    = (MODELS_DIR / "adapter_config.json").exists()
    has_full_model = (MODELS_DIR / "config.json").exists()

    if not has_adapter and not has_full_model:
        logger.warning(
            "/ai/models 에 모델 파일이 없습니다 — 템플릿 폴백 모드로 실행합니다."
        )
        _loaded = True
        return

    try:
        import torch
        from transformers import AutoTokenizer, AutoModelForCausalLM

        dtype = torch.float16 if torch.cuda.is_available() else torch.float32

        if has_adapter:
            from peft import PeftModel

            logger.info("PEFT 어댑터 로드 중 — base: %s  adapter: %s", BASE_MODEL_ID, MODELS_DIR)
            _tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL_ID)
            base = AutoModelForCausalLM.from_pretrained(
                BASE_MODEL_ID,
                torch_dtype=dtype,
                device_map=DEVICE_MAP,
            )
            _model = PeftModel.from_pretrained(base, str(MODELS_DIR))
            _model.eval()
            _model_label = "gemma4-peft-adapter"
            logger.info("PEFT 어댑터 로드 완료")

        else:
            logger.info("전체 모델 로드 중 — path: %s", MODELS_DIR)
            _tokenizer = AutoTokenizer.from_pretrained(str(MODELS_DIR))
            _model = AutoModelForCausalLM.from_pretrained(
                str(MODELS_DIR),
                torch_dtype=dtype,
                device_map=DEVICE_MAP,
            )
            _model.eval()
            _model_label = "gemma4-finetuned"
            logger.info("전체 모델 로드 완료")

    except ImportError as e:
        logger.warning("의존성 미설치 (%s) — 템플릿 폴백 모드로 전환합니다.", e)
    except Exception as e:
        logger.error("모델 로드 실패: %s — 템플릿 폴백 모드로 전환합니다.", e)

    _loaded = True


def is_model_loaded() -> bool:
    return _model is not None


def get_model_label() -> str:
    return _model_label


# ── QA 시나리오 생성 (웹페이지 분석 JSON → QA JSON) ───────────────────────────

def generate_qa_from_analysis(
    analysis: dict[str, Any],
) -> tuple[dict[str, Any], str, bool]:
    """
    웹페이지 분석 JSON을 받아 QA 시나리오 JSON을 생성한다.

    Args:
        analysis: S3에서 가져온 웹페이지 분석 데이터

    Returns:
        (qa_result_dict, model_used, fallback)
    """
    if _model is not None and _tokenizer is not None:
        result = _generate_qa_with_model(analysis)
        return result, _model_label, False
    else:
        result = _generate_qa_from_template(analysis)
        return result, "template-fallback", True


def _build_qa_prompt(analysis: dict[str, Any]) -> str:
    analysis_str = json.dumps(analysis, ensure_ascii=False, indent=2)
    return (
        "<start_of_turn>user\n"
        "다음은 웹페이지 분석 결과 JSON입니다. "
        "이 분석을 바탕으로 QA 테스트 시나리오를 JSON 형식으로 작성해주세요.\n\n"
        f"웹페이지 분석:\n{analysis_str}\n\n"
        "다음 JSON 스키마로 응답해주세요:\n"
        "{\n"
        '  "url": "분석된 페이지 URL",\n'
        '  "scenarios": [\n'
        "    {\n"
        '      "id": "scenario_1",\n'
        '      "type": "smoke|regression|functional",\n'
        '      "title": "시나리오 제목",\n'
        '      "priority": "high|medium|low",\n'
        '      "steps": [\n'
        '        {"step": 1, "action": "수행할 동작", "expected": "기대 결과"}\n'
        "      ]\n"
        "    }\n"
        "  ]\n"
        "}\n"
        "JSON 외 다른 텍스트 없이 JSON만 응답하세요."
        "<end_of_turn>\n"
        "<start_of_turn>model\n"
    )


def _generate_qa_with_model(analysis: dict[str, Any]) -> dict[str, Any]:
    import torch

    prompt = _build_qa_prompt(analysis)
    inputs = _tokenizer(prompt, return_tensors="pt").to(_model.device)

    with torch.no_grad():
        output_ids = _model.generate(
            **inputs,
            max_new_tokens=MAX_NEW_TOKENS,
            do_sample=False,
            pad_token_id=_tokenizer.eos_token_id,
        )

    generated = output_ids[0][inputs["input_ids"].shape[1]:]
    raw_text = _tokenizer.decode(generated, skip_special_tokens=True).strip()

    # 모델 출력에서 JSON 파싱 시도
    try:
        # ```json ... ``` 블록 추출
        if "```" in raw_text:
            import re
            match = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw_text)
            if match:
                raw_text = match.group(1).strip()
        return json.loads(raw_text)
    except json.JSONDecodeError:
        logger.warning("모델 출력 JSON 파싱 실패 — raw 텍스트를 result 필드에 저장합니다.")
        return {"raw_output": raw_text, "parse_error": True}


# ── 템플릿 폴백 ────────────────────────────────────────────────────────────

def _generate_qa_from_template(analysis: dict[str, Any]) -> dict[str, Any]:
    """모델 미적재 시 분석 JSON의 구조를 바탕으로 기본 시나리오를 생성한다."""
    url = analysis.get("url", "")
    page_title = analysis.get("title", "")
    elements = analysis.get("elements", [])

    scenarios = []
    scenario_id = 1

    # Smoke 시나리오 (항상 생성)
    scenarios.append({
        "id": f"scenario_{scenario_id}",
        "type": "smoke",
        "title": "기본 페이지 로드 확인",
        "priority": "high",
        "steps": [
            {"step": 1, "action": f"{url} 에 접속한다", "expected": "페이지가 정상적으로 로드된다"},
            {"step": 2, "action": "페이지 타이틀을 확인한다", "expected": f"타이틀이 '{page_title}' 로 표시된다"},
            {"step": 3, "action": "주요 UI 요소(헤더, 푸터, 네비게이션)를 확인한다", "expected": "모든 UI 요소가 정상 표시된다"},
            {"step": 4, "action": "브라우저 콘솔 오류를 확인한다", "expected": "콘솔 오류가 없다"},
        ],
    })
    scenario_id += 1

    # elements 기반 시나리오 동적 생성
    forms = [e for e in elements if e.get("type") in ("form", "input", "button")]
    links = [e for e in elements if e.get("type") == "link"]

    if forms:
        steps = [{"step": 1, "action": f"{url} 에 접속한다", "expected": "페이지가 로드된다"}]
        for i, el in enumerate(forms[:5], start=2):
            label = el.get("label") or el.get("text") or el.get("type", "요소")
            steps.append({
                "step": i,
                "action": f"'{label}' 요소와 상호작용한다",
                "expected": f"'{label}' 요소가 정상 동작한다",
            })
        scenarios.append({
            "id": f"scenario_{scenario_id}",
            "type": "functional",
            "title": "폼 및 인터랙션 요소 검증",
            "priority": "high",
            "steps": steps,
        })
        scenario_id += 1

    if links:
        steps = [{"step": 1, "action": f"{url} 에 접속한다", "expected": "페이지가 로드된다"}]
        for i, el in enumerate(links[:5], start=2):
            href = el.get("href", "#")
            text = el.get("text", "링크")
            steps.append({
                "step": i,
                "action": f"'{text}' 링크를 클릭한다",
                "expected": f"'{href}' 페이지로 이동한다",
            })
        scenarios.append({
            "id": f"scenario_{scenario_id}",
            "type": "regression",
            "title": "링크 동작 검증",
            "priority": "medium",
            "steps": steps,
        })
        scenario_id += 1

    return {
        "url": url,
        "title": page_title,
        "scenarios": scenarios,
    }


# ── 기존 텍스트 시나리오 생성 (하위 호환) ──────────────────────────────────

def generate_scenario(
    target_url: str,
    test_type: str,
    scenario_hint: Optional[str] = None,
) -> tuple[str, str, bool]:
    if _model is not None and _tokenizer is not None:
        text = _generate_with_model(target_url, test_type, scenario_hint)
        return text, _model_label, False
    else:
        text = _generate_from_template(target_url, test_type, scenario_hint)
        return text, "template-fallback", True


def _build_prompt(target_url: str, test_type: str, scenario_hint: Optional[str]) -> str:
    hint_line = f"\n시나리오 힌트: {scenario_hint}" if scenario_hint else ""
    return (
        "<start_of_turn>user\n"
        f"다음 URL에 대한 {test_type} 테스트 시나리오를 단계별로 작성해주세요.\n"
        f"URL: {target_url}"
        f"{hint_line}\n"
        "각 단계를 번호 목록으로 한국어로 명확하게 작성해주세요."
        "<end_of_turn>\n"
        "<start_of_turn>model\n"
    )


def _generate_with_model(
    target_url: str,
    test_type: str,
    scenario_hint: Optional[str],
) -> str:
    import torch

    prompt = _build_prompt(target_url, test_type, scenario_hint)
    inputs = _tokenizer(prompt, return_tensors="pt").to(_model.device)

    with torch.no_grad():
        output_ids = _model.generate(
            **inputs,
            max_new_tokens=MAX_NEW_TOKENS,
            do_sample=False,
            pad_token_id=_tokenizer.eos_token_id,
        )

    generated = output_ids[0][inputs["input_ids"].shape[1]:]
    return _tokenizer.decode(generated, skip_special_tokens=True).strip()


_SMOKE_TEMPLATE = """\
1. 브라우저를 열고 {url} 에 접속한다.
2. 페이지가 정상적으로 로드되는지 확인한다.
3. 페이지 타이틀이 비어있지 않은지 확인한다.
4. 주요 UI 요소(헤더, 푸터, 네비게이션)가 표시되는지 확인한다.
5. 콘솔 오류가 없는지 확인한다."""

_REGRESSION_TEMPLATE = """\
1. 브라우저를 열고 {url} 에 접속한다.
2. 페이지가 정상적으로 로드되는지 확인한다.
3. 주요 링크를 클릭하여 이동이 올바른지 확인한다.
4. 폼 입력 필드가 존재하고 동작하는지 확인한다.
5. 네트워크 응답 코드가 200인지 확인한다.
6. 이전 버전과 UI 구조가 동일한지 비교한다.
7. 콘솔 오류가 없는지 확인한다."""

_CUSTOM_TEMPLATE = """\
1. 브라우저를 열고 {url} 에 접속한다.
2. {hint}
3. 각 단계가 예상대로 동작하는지 확인한다.
4. 오류 메시지가 표시되지 않는지 확인한다.
5. 최종 상태가 기대 결과와 일치하는지 검증한다."""


def _generate_from_template(
    target_url: str,
    test_type: str,
    scenario_hint: Optional[str],
) -> str:
    if test_type == "regression":
        return _REGRESSION_TEMPLATE.format(url=target_url)
    if test_type == "custom" and scenario_hint:
        return _CUSTOM_TEMPLATE.format(url=target_url, hint=scenario_hint)
    return _SMOKE_TEMPLATE.format(url=target_url)
