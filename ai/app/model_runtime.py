"""vLLM + LoRA runtime — loads Qwen3-8B base from EBS and qwen3-stage-c-final adapter.

학습 정합성:
  - base: BASE_MODEL_PATH 의 bf16 가중치 (학습 dtype 일치)
  - LoRA: LORA_PATH 의 peft 어댑터 (r=32, alpha=64, Stage A SFT + Stage C DPO stack)
  - tokenizer: LoRA 디렉토리에서 로드 (학습 시 사용한 chat_template.jinja 정합성 보장)

추론 엔진:
  - vLLM 0.10.x with enable_lora=True → SamplingParams + LoRARequest 로 단일 어댑터 동적 적용
  - Blackwell sm_120: VLLM_ATTENTION_BACKEND=TRITON_ATTN_VLLM_V1 (flashinfer 미지원)
  - guided_json: suite_schema.json 강제 디코딩 (USE_GUIDED_JSON=1)
"""
from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)

# ── 환경변수 ─────────────────────────────────────────────────────────────
BASE_MODEL_PATH        = os.getenv("BASE_MODEL_PATH", "/models/qwen3-8b-bf16")
LORA_PATH              = os.getenv("LORA_PATH", "/app/lora")
VLLM_DTYPE             = os.getenv("VLLM_DTYPE", "bfloat16")
VLLM_GPU_MEMORY_UTIL   = float(os.getenv("VLLM_GPU_MEMORY_UTIL", "0.92"))
VLLM_MAX_MODEL_LEN     = int(os.getenv("VLLM_MAX_MODEL_LEN", "32768"))
VLLM_MAX_LORA_RANK     = int(os.getenv("VLLM_MAX_LORA_RANK", "32"))
VLLM_ENFORCE_EAGER     = os.getenv("VLLM_ENFORCE_EAGER", "0") == "1"
USE_GUIDED_JSON        = os.getenv("USE_GUIDED_JSON", "1") == "1"
# MAX_NEW_TOKENS = hard cap. 실제 generation 시점에는 prompt 길이에 맞춰
# min(MAX_NEW_TOKENS, VLLM_MAX_MODEL_LEN - prompt_tokens - GENERATION_SAFETY_MARGIN) 으로 동적 축소.
# 24 라운드 × per-round cap 2000 = 48000 + 여유 마진 → 60000 default.
MAX_NEW_TOKENS         = int(os.getenv("MAX_NEW_TOKENS", "60000"))
GENERATION_SAFETY_MARGIN = int(os.getenv("GENERATION_SAFETY_MARGIN", "256"))
MIN_NEW_TOKENS_FLOOR   = int(os.getenv("MIN_NEW_TOKENS_FLOOR", "2048"))
INFER_TEMPERATURE      = float(os.getenv("INFER_TEMPERATURE", "0.2"))
INFER_TOP_P            = float(os.getenv("INFER_TOP_P", "0.9"))
LORA_NAME              = os.getenv("LORA_NAME", "qwen3-stage-c-final")

# ── 모듈 전역 상태 ─────────────────────────────────────────────────────
_load_lock = threading.Lock()
_llm: Any | None = None
_tokenizer: Any | None = None
_lora_request: Any | None = None
_schema: dict | None = None
_model_label: str = "qwen3-8b+stage-c-final-lora"
_load_error: str | None = None

_SCHEMA_PATH = Path(__file__).resolve().parent / "suite_schema.json"


def _validate_paths() -> None:
    """부팅 시 경로 사전 검증 — 마운트 실패를 즉시 감지."""
    base = Path(BASE_MODEL_PATH)
    lora = Path(LORA_PATH)
    if not base.exists():
        raise RuntimeError(
            f"BASE_MODEL_PATH 미존재: {BASE_MODEL_PATH} "
            "(EBS /mnt/nvme/models → /models 마운트 확인 필요)"
        )
    if not (base / "config.json").exists():
        raise RuntimeError(
            f"BASE_MODEL_PATH 에 config.json 없음: {BASE_MODEL_PATH}"
        )
    if not lora.exists():
        raise RuntimeError(f"LORA_PATH 미존재: {LORA_PATH}")
    if not (lora / "adapter_config.json").exists():
        raise RuntimeError(
            f"LORA_PATH 에 adapter_config.json 없음: {LORA_PATH}"
        )
    if not (lora / "tokenizer_config.json").exists():
        raise RuntimeError(
            f"LORA_PATH 에 tokenizer_config.json 없음 (학습 토크나이저 정합성 필요): {LORA_PATH}"
        )


def load_model() -> None:
    """vLLM 엔진 + LoRA 어댑터 + tokenizer + schema 를 1회 로드."""
    global _llm, _tokenizer, _lora_request, _schema, _load_error

    with _load_lock:
        if _llm is not None:
            logger.info("모델 이미 로드됨 — skip")
            return

        try:
            _validate_paths()

            # Triton attention backend (Blackwell sm_120 필수)
            os.environ.setdefault("VLLM_ATTENTION_BACKEND", "TRITON_ATTN_VLLM_V1")

            logger.info(
                "vLLM LLM 인스턴스화 시작: base=%s lora=%s dtype=%s max_model_len=%d "
                "max_lora_rank=%d gpu_util=%.2f enforce_eager=%s",
                BASE_MODEL_PATH, LORA_PATH, VLLM_DTYPE, VLLM_MAX_MODEL_LEN,
                VLLM_MAX_LORA_RANK, VLLM_GPU_MEMORY_UTIL, VLLM_ENFORCE_EAGER,
            )

            from vllm import LLM
            from vllm.lora.request import LoRARequest
            from transformers import AutoTokenizer

            _llm = LLM(
                model=BASE_MODEL_PATH,
                tokenizer=LORA_PATH,           # 학습 토크나이저/chat_template 사용
                dtype=VLLM_DTYPE,
                max_model_len=VLLM_MAX_MODEL_LEN,
                gpu_memory_utilization=VLLM_GPU_MEMORY_UTIL,
                enable_lora=True,
                max_loras=1,
                max_lora_rank=VLLM_MAX_LORA_RANK,
                enforce_eager=VLLM_ENFORCE_EAGER,
                # 라운드 루프 — site/analysis prompt 가 매 라운드 동일하므로 prefix caching
                # 으로 prefill 비용 크게 감소. v1 engine default 이지만 명시.
                enable_prefix_caching=True,
                trust_remote_code=False,
            )
            _lora_request = LoRARequest(
                lora_name=LORA_NAME,
                lora_int_id=1,
                lora_path=LORA_PATH,
            )

            # chat_template 적용용 HF tokenizer (apply_chat_template)
            _tokenizer = AutoTokenizer.from_pretrained(
                LORA_PATH, trust_remote_code=False
            )

            _schema = json.loads(_SCHEMA_PATH.read_text(encoding="utf-8"))

            logger.info(
                "모델 로드 완료: label=%s schema_required=%s guided_json=%s",
                _model_label, _schema.get("required"), USE_GUIDED_JSON,
            )
        except Exception as e:
            _load_error = f"{type(e).__name__}: {e}"
            logger.exception("모델 로드 실패")
            _llm = None
            _tokenizer = None
            _lora_request = None
            raise


def is_model_loaded() -> bool:
    return _llm is not None and _tokenizer is not None and _lora_request is not None


def get_model_label() -> str:
    if _load_error:
        return f"{_model_label} (load_error={_load_error})"
    return _model_label


def get_llm() -> Any:
    if _llm is None:
        raise RuntimeError("model not loaded — call load_model() first")
    return _llm


def get_tokenizer() -> Any:
    if _tokenizer is None:
        raise RuntimeError("model not loaded — tokenizer unavailable")
    return _tokenizer


def get_lora_request() -> Any:
    if _lora_request is None:
        raise RuntimeError("model not loaded — lora request unavailable")
    return _lora_request


def get_schema() -> dict:
    if _schema is None:
        raise RuntimeError("schema not loaded — call load_model() first")
    return _schema


def get_guided_decoding_params() -> Optional[Any]:
    """USE_GUIDED_JSON=1 일 때 vLLM GuidedDecodingParams(json=schema) 반환."""
    if not USE_GUIDED_JSON:
        return None
    from vllm.sampling_params import GuidedDecodingParams
    return GuidedDecodingParams(json=get_schema())


# ── per-round 1-scenario schema ─────────────────────────────────────────
# 라운드별 추론은 schema 의 scenarios maxItems=1 사본을 사용.
# 모델은 학습 분포대로 suite 전체 출력 → schema 가 첫 scenario 후 array 닫기 강제 → 자연 종료.
_single_scenario_schema_cache: dict | None = None


def get_single_scenario_schema() -> dict:
    """scenarios maxItems=1 + required=["scenarios"] 로 좁힌 suite schema 사본.

    원본 schema 의 required 에 suiteId/title/description/analysisContext/environment/
    defaults 가 모두 포함되어 있어 xgrammar 가 매 라운드 suite-level 헤더 토큰을
    강제 생성 → cap(=2000) 의 상당량 소비 → scenarios 도달 전 truncated 빈발.

    per-round 추론에서는 어차피 assemble_suite 가 suite-level 메타를 결정론적으로
    채우므로 (extract_single_scenario 는 scenarios[0] 만 회수) suite 헤더는 불필요.
    required 를 ["scenarios"] 로 좁혀 모델이 suite 헤더 생략 가능하도록 한다.
    additionalProperties=true 는 유지하여 모델이 만들고 싶으면 만드는 것은 허용.
    """
    global _single_scenario_schema_cache
    if _single_scenario_schema_cache is not None:
        return _single_scenario_schema_cache
    import copy
    base = get_schema()
    cloned = copy.deepcopy(base)
    scns = cloned.setdefault("properties", {}).get("scenarios")
    if isinstance(scns, dict):
        scns["minItems"] = 1
        scns["maxItems"] = 1
    # required 좁힘 — suite-level 헤더 토큰 강제 출력 차단
    cloned["required"] = ["scenarios"]
    _single_scenario_schema_cache = cloned
    return cloned


def get_single_scenario_guided_params() -> Optional[Any]:
    """라운드별 추론용 guided decoding params (scenarios maxItems=1)."""
    if not USE_GUIDED_JSON:
        return None
    from vllm.sampling_params import GuidedDecodingParams
    return GuidedDecodingParams(json=get_single_scenario_schema())
