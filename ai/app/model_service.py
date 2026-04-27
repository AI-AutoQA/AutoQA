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

_DEFAULT_MODELS_DIR = Path(__file__).parent.parent / "models"
_env_models_dir     = os.getenv("MODELS_DIR")
MODELS_DIR     = (Path(__file__).parent.parent / _env_models_dir).resolve() if _env_models_dir else _DEFAULT_MODELS_DIR
BASE_MODEL_ID  = os.getenv("BASE_MODEL_ID", "google/gemma-4-E4B-it")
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

    Returns:
        (qa_result_dict, model_used, fallback)
    """
    if _model is not None and _tokenizer is not None:
        result = _generate_qa_with_model(analysis)
        return result, _model_label, False
    else:
        result = _fallback_response(analysis)
        return result, "template-fallback", True


_USER_PROMPT_TEMPLATE = (
    "다음은 웹페이지 자동 분석 결과 JSON이다. "
    "이 JSON을 분석하여 실제 실행 가능한 QA 테스트 시나리오를 생성하라.\n\n"
    "{analysis}\n\n"
    "아래 JSON 형식으로만 응답하라. JSON 외 다른 텍스트는 출력하지 마라.\n"
    '{{"scenarios": [{{"id": "scenario_1", "type": "smoke|regression|functional", '
    '"title": "시나리오 제목", "priority": "high|medium|low", '
    '"steps": [{{"step": 1, "action": "수행할 동작", "expected": "기대 결과"}}]}}]}}'
)


def _build_qa_prompt(analysis: dict[str, Any]) -> str:
    """tokenizer.apply_chat_template 을 사용해 모델 버전에 맞는 포맷으로 변환한다."""
    analysis_str = json.dumps(analysis, ensure_ascii=False)
    messages = [{"role": "user", "content": _USER_PROMPT_TEMPLATE.format(analysis=analysis_str)}]
    return _tokenizer.apply_chat_template(
        messages,
        tokenize=False,
        add_generation_prompt=True,
    )


def _generate_qa_with_model(analysis: dict[str, Any]) -> dict[str, Any]:
    import re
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

    try:
        if "```" in raw_text:
            match = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw_text)
            if match:
                raw_text = match.group(1).strip()
        return json.loads(raw_text)
    except json.JSONDecodeError:
        logger.warning("모델 출력 JSON 파싱 실패 — raw 텍스트를 result 필드에 저장합니다.")
        return {"raw_output": raw_text, "parse_error": True}


# ── 폴백 ──────────────────────────────────────────────────────────────────

def _fallback_response(analysis: dict[str, Any]) -> dict[str, Any]:
    """모델 미적재 시 반환하는 최소 응답."""
    return {
        "fallback": True,
        "message": "모델이 로드되지 않아 QA 시나리오를 생성할 수 없습니다. /ai/models 에 모델 파일을 배치 후 서버를 재시작하세요.",
        "received_keys": list(analysis.keys()),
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
