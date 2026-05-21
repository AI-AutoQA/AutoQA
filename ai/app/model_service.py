"""Public facade for AutoQA model inference (Qwen3-8B + qwen3-stage-c-final LoRA).

Split by responsibility:
- model_runtime    : vLLM 0.10.x engine + LoRA adapter + tokenizer + schema (load once)
- model_preprocess : summary.json + bref.json -> compact-input format (training-aligned)
- model_prompts    : SYSTEM_TEXT / CONTRACT_BLOCK / chat_template render (training-aligned)
- model_normalize  : raw output -> JSON repair, nodeId qualification, backend contract bind
- model_generation : orchestrator (preprocess -> prompt -> generate -> normalize)
"""

from __future__ import annotations

from .model_generation import generate_scenarios
from .model_runtime import get_model_label, is_model_loaded, load_model

__all__ = [
    "generate_scenarios",
    "get_model_label",
    "is_model_loaded",
    "load_model",
]
