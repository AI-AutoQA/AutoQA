"""
AutoQA 모델 서비스 — Gemma4 + LoRA(Stage3) 추론.

운영 환경 (handover §2):
  - BASE_MODEL_PATH=/models/base/gemma4   (EBS 마운트, HuggingFace cache 아님)
  - LORA_PATH=/app/models/lora            (Docker 이미지 내장)

전처리/프롬프트/정규화 로직은 inference/worker.py 의 검증된 구현을 그대로 가져온다.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

# ── 환경 설정 ────────────────────────────────────────────────────────────
BASE_MODEL_PATH = os.getenv("BASE_MODEL_PATH", "/models/base/gemma4")
BASE_MODEL_ID   = os.getenv("BASE_MODEL_ID", "google/gemma-4-E4B-it")  # 폴백
LORA_PATH       = os.getenv("LORA_PATH", "/app/models/lora")
MAX_NEW_TOKENS  = int(os.getenv("MAX_NEW_TOKENS", "4096"))
DEVICE_MAP      = os.getenv("DEVICE_MAP", "auto")
MAX_INPUT_CHARS = int(os.getenv("MAX_INPUT_CHARS", "20000"))

# 모듈 수준 싱글톤
_tokenizer   = None
_model       = None
_model_label = "not-loaded"
_loaded      = False


def _resolve_base() -> str:
    """BASE_MODEL_PATH 가 유효한 로컬 디렉터리이면 그 경로, 아니면 HF ID 폴백."""
    p = Path(BASE_MODEL_PATH)
    if p.is_dir() and (p / "config.json").exists():
        logger.info("base 모델 경로 사용: %s", p)
        return str(p)
    logger.warning(
        "BASE_MODEL_PATH(%s)에 모델이 없음 — HuggingFace ID(%s) 폴백",
        BASE_MODEL_PATH, BASE_MODEL_ID,
    )
    return BASE_MODEL_ID


def load_model() -> None:
    """애플리케이션 시작 시 1회 호출."""
    global _tokenizer, _model, _model_label, _loaded
    if _loaded:
        return

    try:
        import torch
        from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig
    except ImportError as e:
        logger.error("torch/transformers 미설치: %s", e)
        _loaded = True
        return

    base_src = _resolve_base()
    lora_dir = Path(LORA_PATH)
    has_lora = lora_dir.is_dir() and (lora_dir / "adapter_config.json").exists()

    use_gpu = torch.cuda.is_available()
    if use_gpu:
        vram_gb = torch.cuda.get_device_properties(0).total_memory / 1024**3
        logger.info("GPU=%s VRAM=%.1fGB", torch.cuda.get_device_name(0), vram_gb)
        # L4 24GB 기준: bf16 풀로드. 24GB 미만이면 4-bit.
        if vram_gb >= 22:
            kwargs = {
                "torch_dtype": torch.bfloat16,
                "device_map": DEVICE_MAP,
                "low_cpu_mem_usage": True,
            }
            quant_label = "bf16"
        else:
            bnb = BitsAndBytesConfig(
                load_in_4bit=True, bnb_4bit_quant_type="nf4",
                bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True,
            )
            kwargs = {
                "quantization_config": bnb,
                "device_map": DEVICE_MAP,
                "low_cpu_mem_usage": True,
            }
            quant_label = "nf4"
    else:
        logger.warning("GPU 없음 — CPU 모드 (실서비스에서는 매우 느림)")
        kwargs = {"torch_dtype": torch.float32, "device_map": "cpu", "low_cpu_mem_usage": True}
        quant_label = "fp32-cpu"

    try:
        t0 = time.time()
        # 토크나이저는 LoRA 디렉터리에 chat_template.jinja 가 있으므로 우선 사용
        tok_src = str(lora_dir) if has_lora and (lora_dir / "tokenizer.json").exists() else base_src
        logger.info("토크나이저 로드: %s", tok_src)
        _tokenizer = AutoTokenizer.from_pretrained(tok_src)

        logger.info("base 모델 로드: %s (%s)", base_src, quant_label)
        base = AutoModelForCausalLM.from_pretrained(base_src, **kwargs)

        if has_lora:
            from peft import PeftModel
            logger.info("LoRA 어댑터 로드: %s", lora_dir)
            _model = PeftModel.from_pretrained(base, str(lora_dir))
            _model_label = "gemma4-stage3-v1"
        else:
            logger.warning("LORA_PATH(%s)에 어댑터 없음 — base 모델만 사용", LORA_PATH)
            _model = base
            _model_label = "gemma4-base"

        _model.eval()
        logger.info("모델 로드 완료 (%.1fs) — label=%s", time.time() - t0, _model_label)

    except Exception as e:
        logger.exception("모델 로드 실패: %s", e)
        _tokenizer = None
        _model = None
        _model_label = "load-failed"

    _loaded = True


def is_model_loaded() -> bool:
    return _model is not None and _tokenizer is not None


def get_model_label() -> str:
    return _model_label


# ── 전처리 (inference/worker.py 와 동일) ─────────────────────────────────

def _slim_site_summary(s: dict) -> dict:
    site = s.get("site") or {}
    pkeys = (
        "patternId", "type", "subtype", "description", "scenarioHints", "assertionHints",
        "recommendedTestTypes", "recommendedScenarioCount", "scenarioPriority",
        "executionComplexity", "requiresAuth", "requiresDeferredInteraction",
        "directGenerationAllowed", "requiresPageBriefRecheck", "recommendedExpansionMode",
        "nextActionForGenerator", "confidenceTier",
    )
    patterns = [
        {k: p[k] for k in pkeys if k in p}
        for p in (s.get("functionalPatterns") or []) if isinstance(p, dict)
    ]
    pgs = [
        {k: g.get(k) for k in ("group", "count") if g.get(k) is not None}
        for g in (s.get("pageGroups") or []) if isinstance(g, dict)
    ]
    return {
        "site": {k: site.get(k) for k in ("name", "rootHost") if site.get(k) is not None},
        "pageGroups": pgs,
        "functionalPatterns": patterns,
        "scenarioClusters": s.get("scenarioClusters") or {},
        "assertionVocabulary": s.get("assertionVocabulary") or [],
        "executionNotes": s.get("executionNotes") or {},
    }


def _slim_brief(b: dict) -> dict:
    page = b.get("page") or {}
    ckeys = (
        "nodeId", "category", "purpose", "importance", "interactionModel",
        "scenarioHints", "assertionHints", "text", "group", "targetUrl",
    )
    cands = [
        {k: c[k] for k in ckeys if c.get(k) not in (None, "")}
        for c in (b.get("actionCandidates") or [])
        if isinstance(c, dict) and c.get("autoScenarioEligible") is True
    ]
    asserts = [
        {k: a[k] for k in ("nodeId", "category", "tag", "text", "importance") if a.get(k) not in (None, "")}
        for a in (b.get("assertionTargets") or []) if isinstance(a, dict)
    ]
    elems = [
        {k: e[k] for k in ("nodeId", "category", "importance", "text", "purpose") if e.get(k) not in (None, "")}
        for e in (b.get("elements") or []) if isinstance(e, dict)
    ]
    # AIdoc §5-3: jobId 와 analysisJobId 둘 다 허용
    analysis_job_id = b.get("analysisJobId") or b.get("jobId")
    return {
        "jobId": analysis_job_id,
        "page": {k: page.get(k) for k in ("url", "title", "hostname", "normalizedPath") if page.get(k) is not None},
        "pageReadiness": b.get("pageReadiness") or {},
        "actionCandidates": cands,
        "assertionTargets": asserts,
        "elements": elems,
    }


def _preprocess(site: dict, brief: dict, max_chars: int = MAX_INPUT_CHARS) -> str:
    ss = _slim_site_summary(site)
    bs = _slim_brief(brief)
    combined = {"siteSummary": ss, "scenarioBrief": bs}
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= max_chars:
        return text
    bs["elements"] = [e for e in bs["elements"] if e.get("importance") != "low"]
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= max_chars:
        return text
    elems = sorted(bs["elements"], key=lambda e: 0 if e.get("importance") == "high" else 1)
    cands = sorted(bs["actionCandidates"], key=lambda c: 0 if c.get("importance") == "high" else 1)
    lo, hi = 0, max(len(elems), len(cands))
    while lo < hi:
        mid = (lo + hi + 1) // 2
        bs["elements"] = elems[:mid]
        bs["actionCandidates"] = cands[:mid]
        if len(json.dumps(combined, ensure_ascii=False)) <= max_chars:
            lo = mid
        else:
            hi = mid - 1
    bs["elements"] = elems[:lo]
    bs["actionCandidates"] = cands[:lo]
    return json.dumps(combined, ensure_ascii=False)


def _build_prompt(combined_text: str) -> str:
    return (
        "다음은 웹사이트 분석 결과 두 가지를 결합한 JSON이다.\n"
        "  · siteSummary - 서비스 전체 요약\n"
        "  · scenarioBrief - 단일 페이지 (actionCandidates, assertionTargets, elements)\n"
        "이 두 입력을 종합해 QA Execution Contract 규칙에 맞는 QA 시나리오 스위트 JSON을 생성하라.\n"
        "JSON 외 다른 텍스트(설명, 마크다운, 코드블록)는 절대 출력하지 마라.\n\n"
        f"{combined_text}\n\n"
        "━━━ 절대 규칙 (위반 시 검증 실패) ━━━\n"
        "1. 모든 step의 첫 필드는 \"type\" 이다. \"step\" 절대 사용 금지.\n"
        "2. expectedSignals 는 항상 객체 배열: [{\"type\":\"...\", \"required\":true|false}]. 문자열 단일값 금지.\n"
        "3. matcher 는 위 13종 화이트리스트만. urlChanged / domChanged / elementVisible 등은 SIGNAL이지 matcher 아니다.\n"
        "4. expect step 의 matcher 는 반드시 \"assertion\":{\"matcher\":\"...\", \"value\":...} 객체 안에 들어간다. 평탄하게 두지 마라.\n"
        "5. fill step 의 텍스트는 \"input\":{\"valueTemplate\":\"...\"} 안에 넣는다. 평탄한 \"value\":\"...\" 금지.\n"
        "6. select step 의 값은 \"input\":{\"value\":\"...\"} 안에.\n"
        "7. goto step 은 targetRef 사용 금지. 반드시 \"url\":\"/\" (또는 brief.page.url 의 path) 를 적는다.\n"
        "8. scenarioBrief 안에 없는 nodeId 는 절대 만들어내지 마라.\n\n"
        "━━━ assertionHints → matcher/signal 매핑 ━━━\n"
        "후보의 assertionHints 가 \"visible_content_changed\" 면 → signal=\"domChanged\" + matcher=\"toBeVisible\"\n"
        "후보의 assertionHints 가 \"url_changed\" 면 → signal=\"urlChanged\" + matcher=\"toContainURL\"\n"
        "후보의 assertionHints 가 \"modal_opened\" 면 → signal=\"elementVisible\" + matcher=\"toBeVisible\"\n"
        "후보의 assertionHints 가 \"tab_content_changed\" 면 → signal=\"domChanged\" + matcher=\"toContainText\"\n\n"
        "━━━ 시나리오 1~5개. 화이트리스트 ━━━\n"
        "step type(12): goto|click|fill|press|select|check|uncheck|waitFor|scrollToElement|scroll|expect|capture\n"
        "matcher(13): toBeVisible|toBeHidden|toHaveText|toContainText|toHaveURL|toContainURL|toHaveValue|toHaveAttribute|toHaveCountGreaterThan|toSatisfyAny|textOrAriaStateChanged|toChangeFromStored|toHaveScrollYLessThanOrEqual\n"
        "capture.kind(10): text|innerText|textContent|value|attribute|aria|screenshot|visible|url|scrollY\n"
        "expectedSignals[].type(7): urlChanged|urlChangedOptional|domChanged|domChangedOptional|scrollChanged|networkRequest|elementVisible\n"
    )


# ── 정규화 (inference/worker.py 와 동일) ─────────────────────────────────

_VALID_SIGNALS = {"urlChanged", "urlChangedOptional", "domChanged", "domChangedOptional",
                  "scrollChanged", "networkRequest", "elementVisible"}
_VALID_MATCHERS = {"toBeVisible", "toBeHidden", "toHaveText", "toContainText", "toHaveURL",
                   "toContainURL", "toHaveValue", "toHaveAttribute", "toHaveCountGreaterThan",
                   "toSatisfyAny", "textOrAriaStateChanged", "toChangeFromStored",
                   "toHaveScrollYLessThanOrEqual"}
_MATCHERS_NEED_VALUE = {"toHaveURL", "toContainURL", "toHaveText", "toContainText",
                        "toHaveValue", "toHaveAttribute", "toHaveCountGreaterThan",
                        "toHaveScrollYLessThanOrEqual", "toSatisfyAny"}
_MATCHERS_NEED_STORED_KEY = {"toChangeFromStored"}
_MATCHER_REMAP = {
    "visibleContentChanged": ("toBeVisible", "domChanged"),
    "contentChanged":        ("toBeVisible", "domChanged"),
    "domUpdated":            ("toBeVisible", "domChanged"),
    "elementVisible":        ("toBeVisible", "elementVisible"),
    "pageTitleChanged":      ("toContainText", "domChanged"),
    "titleChanged":          ("toContainText", "domChanged"),
    "elementHidden":         ("toBeHidden", None),
}
_DATA_DEFAULTS = {
    "keyword": "테스트", "query": "테스트", "search": "테스트", "term": "테스트",
    "username": "test_user", "userid": "test_user", "user": "test_user",
    "password": "test_pass_123", "pw": "test_pass_123",
    "email": "test@example.com", "mail": "test@example.com",
    "phone": "01012345678", "mobile": "01012345678",
    "name": "홍길동", "title": "테스트 제목", "content": "테스트 내용",
    "address": "서울시 강남구", "zip": "06000",
}


def _build_brief_lookup(brief: dict) -> dict[str, str]:
    out: dict[str, str] = {}
    if not isinstance(brief, dict):
        return out
    for src in ("actionCandidates", "assertionTargets", "elements"):
        for item in (brief.get(src) or []):
            if not isinstance(item, dict):
                continue
            nid = item.get("nodeId")
            txt = item.get("text")
            if nid and txt and nid not in out:
                out[nid] = txt
    return out


def _normalize_step(step: dict) -> None:
    if not isinstance(step, dict):
        return
    if "step" in step and "type" not in step:
        step["type"] = step.pop("step")
    t = step.get("type")
    if t == "fill" and "value" in step and "input" not in step:
        step["input"] = {"valueTemplate": step.pop("value")}
    if t == "select" and "value" in step and "input" not in step:
        step["input"] = {"value": step.pop("value")}
    if "expectedSignal" in step and "expectedSignals" not in step:
        sig = step.pop("expectedSignal")
        if isinstance(sig, str):
            step["expectedSignals"] = [{"type": sig, "required": True}]
        elif isinstance(sig, list):
            step["expectedSignals"] = [
                ({"type": s, "required": True} if isinstance(s, str) else s) for s in sig
            ]
    if isinstance(step.get("expectedSignals"), list):
        step["expectedSignals"] = [
            ({"type": s, "required": True} if isinstance(s, str) else s)
            for s in step["expectedSignals"]
        ]
    if "matcher" in step:
        m = step["matcher"]
        if m in _VALID_SIGNALS:
            sigs = step.get("expectedSignals") or []
            sigs.append({"type": m, "required": True})
            step["expectedSignals"] = sigs
            step["matcher"] = "toContainURL" if "url" in m.lower() else "toBeVisible"
        elif m in _MATCHER_REMAP:
            new_m, add_sig = _MATCHER_REMAP[m]
            step["matcher"] = new_m
            sigs = step.get("expectedSignals") or []
            if add_sig and not any(isinstance(s, dict) and s.get("type") == add_sig for s in sigs):
                sigs.append({"type": add_sig, "required": True})
            step["expectedSignals"] = sigs
        elif m not in _VALID_MATCHERS:
            step["matcher"] = "toBeVisible"
    if t == "expect" and "matcher" in step and "assertion" not in step:
        a = {"matcher": step.pop("matcher")}
        for k in ("value", "targetRef", "resolution", "attribute", "attributeName", "storedKey"):
            if k in step:
                a[k] = step.pop(k)
        step["assertion"] = a
    if isinstance(step.get("assertion"), dict):
        am = step["assertion"].get("matcher")
        if isinstance(am, str):
            if am in _VALID_SIGNALS:
                sigs = step.get("expectedSignals") or []
                sigs.append({"type": am, "required": True})
                step["expectedSignals"] = sigs
                step["assertion"]["matcher"] = "toContainURL" if "url" in am.lower() else "toBeVisible"
            elif am in _MATCHER_REMAP:
                new_m, add_sig = _MATCHER_REMAP[am]
                step["assertion"]["matcher"] = new_m
                if add_sig:
                    sigs = step.get("expectedSignals") or []
                    if not any(isinstance(s, dict) and s.get("type") == add_sig for s in sigs):
                        sigs.append({"type": add_sig, "required": True})
                    step["expectedSignals"] = sigs
            elif am not in _VALID_MATCHERS:
                low = am.lower()
                if "url" in low:
                    step["assertion"]["matcher"] = "toContainURL"
                elif "title" in low or "text" in low:
                    step["assertion"]["matcher"] = "toContainText"
                elif "hidden" in low or "invisible" in low or "disappear" in low:
                    step["assertion"]["matcher"] = "toBeHidden"
                elif "count" in low:
                    step["assertion"]["matcher"] = "toHaveCountGreaterThan"
                elif "scroll" in low:
                    step["assertion"]["matcher"] = "toHaveScrollYLessThanOrEqual"
                else:
                    step["assertion"]["matcher"] = "toBeVisible"
    if t == "waitFor" and "waitFor" not in step:
        step["waitFor"] = {"kind": "visible"}
    if t == "capture" and "capture" not in step:
        step["capture"] = {"kind": "url", "saveAs": step.get("stepId", "captured_value")}
    if "targetRef" in step and "resolution" not in step:
        step["resolution"] = {"preferred": "analysisRef", "strict": False}
    if "timeoutMs" not in step and t in ("click", "fill", "press", "select", "check", "uncheck",
                                          "waitFor", "scrollToElement", "scroll", "expect", "capture"):
        step["timeoutMs"] = 5000
    if "stepId" not in step:
        step["stepId"] = "s-auto"
    if "name" not in step:
        step["name"] = f"{t} step"


def _fill_assertion_required_fields(step: dict, brief_lookup: dict[str, str]) -> None:
    a = step.get("assertion")
    if not isinstance(a, dict):
        return
    m = a.get("matcher")
    if m in _MATCHERS_NEED_VALUE and "value" not in a:
        if m in ("toHaveText", "toContainText"):
            tref = a.get("targetRef") or {}
            nid = tref.get("nodeId") if isinstance(tref, dict) else None
            text = brief_lookup.get(nid) if nid else None
            if text:
                a["value"] = text
            else:
                a["matcher"] = "toBeVisible"
        elif m in ("toHaveURL", "toContainURL"):
            a["value"] = "/"
        elif m == "toHaveValue":
            a["value"] = ""
        elif m == "toHaveAttribute":
            a["value"] = ""
            if "attribute" not in a and "attributeName" not in a:
                a["attributeName"] = "id"
        elif m == "toHaveCountGreaterThan":
            a["value"] = 0
        elif m == "toHaveScrollYLessThanOrEqual":
            a["value"] = 1000000
        elif m == "toSatisfyAny":
            a["matcher"] = "toBeVisible"
            a.pop("value", None)
    if m in _MATCHERS_NEED_STORED_KEY and "storedKey" not in a:
        a["matcher"] = "toBeVisible"
    if m == "toHaveAttribute" and "attribute" not in a and "attributeName" not in a:
        a["attributeName"] = "id"


def _populate_data_for_templates(scenario: dict) -> None:
    refs: set[str] = set()
    for steps_list in (scenario.get("preconditions") or [], scenario.get("steps") or []):
        for step in steps_list:
            inp = step.get("input")
            if isinstance(inp, dict):
                for v in inp.values():
                    if isinstance(v, str):
                        for m in re.finditer(r"\$\{(?:data\.)?(\w+)\}", v):
                            key = m.group(1)
                            if key not in ("captured", "credential", "runtime"):
                                refs.add(key)
    if not refs:
        return
    data = scenario.setdefault("data", {})
    for ref in refs:
        if ref not in data:
            data[ref] = _DATA_DEFAULTS.get(ref.lower(), f"테스트_{ref}")


def _normalize_qa_output(result: dict, brief: dict | None = None) -> dict:
    if not isinstance(result, dict):
        return result
    brief_lookup = _build_brief_lookup(brief or {})
    defaults = result.setdefault("defaults", {})
    defaults.setdefault("executionPolicy", {
        "stopOnFailure": False, "maxStepRetries": 1, "timeoutMs": 15000,
        "expectTimeoutMs": 5000, "captureOnFailure": True, "captureOnSuccess": False,
    })
    defaults.setdefault("safety", {
        "allowExternalNavigation": False, "allowFileUpload": False,
        "allowDestructiveAction": False, "allowSensitiveAuthAction": False,
    })
    for sc in (result.get("scenarios") or []):
        if not isinstance(sc, dict):
            continue
        sc.setdefault("data", {})
        sc.setdefault("tags", [])
        if not sc.get("preconditions"):
            sc["preconditions"] = [{
                "stepId": "pre-1", "type": "goto", "name": "페이지 진입",
                "url": "/", "timeoutMs": 15000,
            }]
        for step_idx, step in enumerate(sc.get("preconditions") or []):
            _normalize_step(step)
            _fill_assertion_required_fields(step, brief_lookup)
            if step.get("stepId") == "s-auto":
                step["stepId"] = f"pre-{step_idx + 1}"
            if step.get("type") == "goto" and "url" not in step:
                step["url"] = "/"
                step.pop("targetRef", None)
                step.pop("resolution", None)
        for step_idx, step in enumerate(sc.get("steps") or []):
            _normalize_step(step)
            _fill_assertion_required_fields(step, brief_lookup)
            if step.get("stepId") == "s-auto":
                step["stepId"] = f"s{step_idx + 1}"
        _populate_data_for_templates(sc)
    return result


# ── 추론 진입점 ─────────────────────────────────────────────────────────

def generate_scenarios(
    summary: dict[str, Any],
    brief: dict[str, Any],
    options: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], str, dict[str, Any]]:
    """
    summary.json + bref.json → QA suite dict 생성.

    options (AIdoc §4-2):
        max_new_tokens: 모델 생성 토큰 한도 (default = MAX_NEW_TOKENS env)
        max_input_chars: 입력 슬리밍 임계 (default = MAX_INPUT_CHARS env)

    Returns:
        (qa_suite_dict, model_used, stats)

    Raises:
        RuntimeError: 모델 미적재 / 추론 실패
    """
    if _model is None or _tokenizer is None:
        raise RuntimeError("model not loaded")

    import torch

    opts = options or {}
    max_new_tokens  = int(opts.get("max_new_tokens") or MAX_NEW_TOKENS)
    max_input_chars = int(opts.get("max_input_chars") or MAX_INPUT_CHARS)

    combined = _preprocess(summary, brief, max_chars=max_input_chars)
    prompt = _tokenizer.apply_chat_template(
        [{"role": "user", "content": _build_prompt(combined)}],
        tokenize=False, add_generation_prompt=True,
    )
    inputs = _tokenizer(prompt, return_tensors="pt").to(_model.device)

    t0 = time.time()
    with torch.no_grad():
        out = _model.generate(
            **inputs,
            max_new_tokens=MAX_NEW_TOKENS,
            do_sample=False,
            pad_token_id=_tokenizer.eos_token_id,
        )
    elapsed = time.time() - t0
    generated = out[0][inputs["input_ids"].shape[1]:]
    raw = _tokenizer.decode(generated, skip_special_tokens=True).strip()
    tokens_generated = int(generated.shape[0])

    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    if "```" in raw:
        m = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw)
        if m:
            raw = m.group(1).strip()

    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as e:
        logger.warning("모델 출력 JSON 파싱 실패 line=%s col=%s", e.lineno, e.colno)
        raise RuntimeError(f"model output not valid JSON: {e}") from e

    normalized = _normalize_qa_output(parsed, brief=brief)
    stats = {
        "inference_seconds": round(elapsed, 2),
        "tokens_generated": tokens_generated,
    }
    return normalized, _model_label, stats
