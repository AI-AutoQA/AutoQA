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
    # 계약: nextActionForGenerator == "avoid_auto_generation" 패턴은 시나리오 생성 금지
    # → 모델 입력에서 사전 제거.
    patterns = [
        {k: p[k] for k in pkeys if k in p}
        for p in (s.get("functionalPatterns") or [])
        if isinstance(p, dict) and p.get("nextActionForGenerator") != "avoid_auto_generation"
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


def _strip_node_prefix(nid):
    """qualifiedId('p001_www_naver_com_:node-381') → 'node-381'.
    페이지 접두사를 제거해 모델이 다루기 쉬운 짧은 nodeId를 노출한다.
    출력 시 _qualify_node_refs 로 다시 qualified 형태로 복원한다."""
    if isinstance(nid, str) and ":" in nid:
        return nid.split(":", 1)[1]
    return nid


def _iter_pages(b):
    """brief 가 단일/멀티 페이지든 [(page_dict, cands, asserts, elems)] 시퀀스로 통일.
    멀티 페이지(pageBriefs[]/pageSummaries[])일 때 각 페이지를 분리 보존한다."""
    if not isinstance(b, dict):
        return []
    pages = b.get("pageBriefs")
    if not (isinstance(pages, list) and pages):
        pages = b.get("pageSummaries")
    if isinstance(pages, list) and pages:
        out = []
        for pb in pages:
            if not isinstance(pb, dict): continue
            page = {k: pb.get(k) for k in ("url", "title", "hostname", "normalizedPath") if pb.get(k) is not None}
            out.append((
                page,
                pb.get("actionCandidates") or [],
                pb.get("assertionTargets") or [],
                pb.get("elements") or [],
            ))
        return out
    return [(
        b.get("page") or {},
        b.get("actionCandidates") or [],
        b.get("assertionTargets") or [],
        b.get("elements") or [],
    )]


def _brief_has_qualified_ids(brief: dict | None) -> bool:
    """brief 의 어디든 qualified id (':' 포함) 가 한 개라도 있는지."""
    if not isinstance(brief, dict):
        return False
    for _, raw_cands, raw_asserts, raw_elems in _iter_pages(brief):
        for items in (raw_cands, raw_asserts, raw_elems):
            for item in items:
                if isinstance(item, dict):
                    nid = item.get("nodeId")
                    if isinstance(nid, str) and ":" in nid:
                        return True
    return False


def _build_short_to_qualified_map(brief: dict | None) -> dict[str, str]:
    """원본 brief 의 actionCandidates/assertionTargets/elements 에서 stripped→qualified 매핑.
    같은 short id 가 여러 페이지에 있으면 첫 매칭 우선."""
    m: dict[str, str] = {}
    if not isinstance(brief, dict):
        return m
    for _, raw_cands, raw_asserts, raw_elems in _iter_pages(brief):
        for items in (raw_cands, raw_asserts, raw_elems):
            for item in items:
                if not isinstance(item, dict):
                    continue
                qualified = item.get("nodeId") or item.get("qualifiedNodeId")
                if not isinstance(qualified, str):
                    continue
                short = _strip_node_prefix(qualified)
                if short and short not in m:
                    m[short] = qualified
    return m


def _slim_one_page(page, raw_cands, raw_asserts, raw_elems, *, strip_ids: bool) -> dict:
    """한 페이지의 후보를 슬리밍. strip_ids=True 일 때만 nodeId 접두사 제거 (단일 페이지 한정)."""
    ckeys = (
        "nodeId", "category", "purpose", "importance", "interactionModel",
        "scenarioHints", "assertionHints", "text", "group", "targetUrl",
    )
    def _maybe_strip(nid):
        return _strip_node_prefix(nid) if strip_ids else nid
    cands = []
    for c in raw_cands:
        if not (isinstance(c, dict) and c.get("autoScenarioEligible") is True):
            continue
        slim = {k: c[k] for k in ckeys if c.get(k) not in (None, "")}
        if "nodeId" in slim:
            slim["nodeId"] = _maybe_strip(slim["nodeId"])
        cands.append(slim)
    asserts = []
    for a in raw_asserts:
        if not isinstance(a, dict):
            continue
        slim = {k: a[k] for k in ("nodeId", "category", "tag", "text", "importance") if a.get(k) not in (None, "")}
        if "nodeId" in slim:
            slim["nodeId"] = _maybe_strip(slim["nodeId"])
        asserts.append(slim)
    elems = []
    for e in raw_elems:
        if not isinstance(e, dict):
            continue
        slim = {k: e[k] for k in ("nodeId", "category", "importance", "text", "purpose") if e.get(k) not in (None, "")}
        if "nodeId" in slim:
            slim["nodeId"] = _maybe_strip(slim["nodeId"])
        elems.append(slim)
    return {
        "page": {k: page.get(k) for k in ("url", "title", "hostname", "normalizedPath") if page.get(k) is not None},
        "actionCandidates": cands,
        "assertionTargets": asserts,
        "elements": elems,
    }


def _slim_brief(b: dict) -> dict:
    """단일 페이지면 평탄 구조, 멀티 페이지면 {pages: [...]} 로 분리.
    멀티 페이지에서는 nodeId 충돌 방지를 위해 qualified ID 를 그대로 유지한다."""
    pages_iter = _iter_pages(b)
    job_id = (b.get("analysisJobId") or b.get("jobId")) if isinstance(b, dict) else None
    page_readiness = (b.get("pageReadiness") if isinstance(b, dict) else None) or {}
    if len(pages_iter) <= 1:
        page, raw_cands, raw_asserts, raw_elems = pages_iter[0] if pages_iter else ({}, [], [], [])
        slim = _slim_one_page(page, raw_cands, raw_asserts, raw_elems, strip_ids=True)
        return {
            "jobId": job_id,
            "page": slim["page"],
            "pageReadiness": page_readiness,
            "actionCandidates": slim["actionCandidates"],
            "assertionTargets": slim["assertionTargets"],
            "elements": slim["elements"],
        }
    # 멀티 페이지 — qualified id 보존 (시나리오 생성 시 page binding 강제)
    pages_out = []
    for idx, (page, rc, ra, re_) in enumerate(pages_iter):
        slim = _slim_one_page(page, rc, ra, re_, strip_ids=False)
        slim["pageIndex"] = idx + 1
        pages_out.append(slim)
    return {"jobId": job_id, "pageReadiness": page_readiness, "pages": pages_out}


def _trim_page(page: dict, *, drop_low: bool, cap: int | None = None) -> None:
    """한 페이지의 elements/actionCandidates 를 in-place 트리밍."""
    if drop_low:
        page["elements"] = [e for e in (page.get("elements") or []) if e.get("importance") != "low"]
    if cap is not None:
        elems = sorted(page.get("elements") or [], key=lambda e: 0 if e.get("importance") == "high" else 1)
        cands = sorted(page.get("actionCandidates") or [], key=lambda c: 0 if c.get("importance") == "high" else 1)
        page["elements"] = elems[:cap]
        page["actionCandidates"] = cands[:cap]


def _preprocess(site: dict, brief: dict, max_chars: int = MAX_INPUT_CHARS) -> str:
    """입력 슬리밍 + 길이 초과 시 importance 기반 트리밍.
    단일 페이지: bs 자체에 elements/actionCandidates 가 있음.
    멀티 페이지: bs["pages"][i] 안에 elements/actionCandidates."""
    ss = _slim_site_summary(site)
    bs = _slim_brief(brief)
    combined = {"siteSummary": ss, "scenarioBrief": bs}
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= max_chars:
        return text

    is_multi = isinstance(bs, dict) and isinstance(bs.get("pages"), list)
    pages_view = bs["pages"] if is_multi else [bs]

    # 1단계: importance=='low' element 제거
    for p in pages_view:
        _trim_page(p, drop_low=True)
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= max_chars:
        return text

    # 2단계: 각 페이지에 동일 cap 으로 자르기 (이진탐색)
    max_len = max(
        (max(len(p.get("elements") or []), len(p.get("actionCandidates") or [])) for p in pages_view),
        default=0,
    )
    lo, hi = 0, max_len
    while lo < hi:
        mid = (lo + hi + 1) // 2
        for p in pages_view:
            _trim_page(p, drop_low=False, cap=mid)
        if len(json.dumps(combined, ensure_ascii=False)) <= max_chars:
            lo = mid
        else:
            hi = mid - 1
    for p in pages_view:
        _trim_page(p, drop_low=False, cap=lo)
    return json.dumps(combined, ensure_ascii=False)


def _build_prompt(combined_text: str) -> str:
    return (
        "다음은 웹사이트 분석 결과 두 가지를 결합한 JSON이다.\n"
        "  · siteSummary - 서비스 전체 요약 (functionalPatterns 는 시나리오 생성 가능한 패턴만 포함됨)\n"
        "  · scenarioBrief - 단일 페이지 (page+actionCandidates...) 또는 멀티 페이지 (pages[] 배열)\n"
        "    멀티 페이지인 경우: 각 시나리오는 pages[] 중 하나를 선택해서 그 페이지 후보로만 만든다.\n"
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
        "8. nodeId 사용 규칙 (절대 위반 금지):\n"
        "   - targetRef.nodeId 와 assertion.targetRef.nodeId 는 반드시 위 scenarioBrief.actionCandidates[].nodeId\n"
        "     또는 scenarioBrief.assertionTargets[].nodeId 또는 scenarioBrief.elements[].nodeId 중 하나를\n"
        "     **그대로 복사**할 것 (예: \"node-381\", \"node-31\", \"node-32\").\n"
        "   - 의미를 추측해 만든 ID 절대 금지: \"node-search-input\", \"node-primary-cta\",\n"
        "     \"node-global-nav-link\", \"node-tab-toggle\", \"node-external-link\" 같은 발명된 이름은 모두 잘못.\n"
        "   - 적합한 후보가 brief에 없으면 그 시나리오 자체를 만들지 말고 다른 후보로 시나리오를 짜라.\n"
        "   ✓ 올바름:  \"targetRef\": {\"nodeId\": \"node-31\"}   (brief.actionCandidates 에 존재)\n"
        "   ✗ 잘못됨:  \"targetRef\": {\"nodeId\": \"node-search-input\"}   (brief에 없음, 검증 실패)\n"
        "9. 페이지 일관성 (멀티 페이지 brief 인 경우 절대 위반 금지):\n"
        "   - 각 scenario 의 첫 preconditions[0].goto.url 은 반드시 그 시나리오가 사용하는 page 의 url/normalizedPath 와 일치.\n"
        "   - targetRef.nodeId 는 그 page 의 actionCandidates/elements/assertionTargets 안의 nodeId 만 허용.\n"
        "   - 다른 page 의 nodeId 를 같은 시나리오에서 섞어 쓰지 마라 (검증 실패로 시나리오 통째 drop 됨).\n"
        "   - pages[] 의 nodeId 는 'p001_..._:node-31' 같은 qualified 형태이며 그대로 복사해서 써야 한다.\n"
        "10. 새 탭 / 팝업 검증:\n"
        "   - 후보의 targetUrl 이 다른 호스트(외부 링크)이거나 target=_blank 의도이면 새 탭으로 열린다.\n"
        "   - 새 탭은 현재 page URL 이 바뀌지 않으므로 urlChanged / toContainURL 절대 사용 금지.\n"
        "   - 대신 expectedSignals 에 {\"type\":\"popupUrlContains\",\"urlContains\":\"...\",\"required\":true} 사용.\n"
        "   - 새 탭 검증 뒤에는 현재 page 에 대한 toContainURL expect 를 추가하지 마라.\n"
        "11. avoid_auto_generation 패턴: siteSummary.functionalPatterns 에서 이미 제거되어 있으니 그 패턴 후보로 시나리오 만들지 마라.\n\n"
        "━━━ assertionHints → matcher/signal 매핑 ━━━\n"
        "후보의 assertionHints 가 \"visible_content_changed\" 면 → signal=\"domChanged\" + matcher=\"toBeVisible\"\n"
        "후보의 assertionHints 가 \"url_changed\" 면 → signal=\"urlChanged\" + matcher=\"toContainURL\"\n"
        "후보의 assertionHints 가 \"modal_opened\" 면 → signal=\"elementVisible\" + matcher=\"toBeVisible\"\n"
        "후보의 assertionHints 가 \"tab_content_changed\" 면 → signal=\"domChanged\" + matcher=\"toContainText\"\n\n"
        "━━━ 시나리오 1~5개. 화이트리스트 ━━━\n"
        "step type(12): goto|click|fill|press|select|check|uncheck|waitFor|scrollToElement|scroll|expect|capture\n"
        "matcher(13): toBeVisible|toBeHidden|toHaveText|toContainText|toHaveURL|toContainURL|toHaveValue|toHaveAttribute|toHaveCountGreaterThan|toSatisfyAny|textOrAriaStateChanged|toChangeFromStored|toHaveScrollYLessThanOrEqual\n"
        "capture.kind(10): text|innerText|textContent|value|attribute|aria|screenshot|visible|url|scrollY\n"
        "expectedSignals[].type(8): urlChanged|urlChangedOptional|domChanged|domChangedOptional|scrollChanged|networkRequest|elementVisible|popupUrlContains\n"
    )


# ── 정규화 (inference/worker.py 와 동일) ─────────────────────────────────

_VALID_SIGNALS = {"urlChanged", "urlChangedOptional", "domChanged", "domChangedOptional",
                  "scrollChanged", "networkRequest", "elementVisible", "popupUrlContains"}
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


# ── nodeId 검증/복구 (모델이 가짜 ID 만들면 brief 후보로 자동 매핑) ───────

# 시나리오 step의 name/nodeId hint 텍스트 → 후보 purpose 추정용 키워드 맵
_PURPOSE_HINT_MAP = {
    "search_input":  ["검색어", "search input", "search-input", "search_input", "쿼리", "query"],
    "search_submit": ["검색 실행", "검색실행", "검색 버튼", "검색버튼", "search-button", "search_submit", "search-submit", "검색하기"],
    "primary_cta":   ["primary-cta", "primary_cta", "primary cta", "메인 cta", "주요 cta", "cta 클릭", "cta 가시", "메인 버튼", "주 버튼"],
    "global_nav":    ["global-nav", "global_nav", "글로벌 내비", "내비게이션", "카테고리"],
    "tab_switch":    ["tab-toggle", "tab_toggle", "tab-switch", "tab_switch", "탭 클릭", "탭클릭", "탭 토글"],
    "external_link": ["external-link", "external_link", "외부 링크", "외부링크", "파트너 링크"],
    "auth_entry":    ["auth-entry", "auth_entry", "로그인 버튼", "로그인 링크", "회원가입"],
}


def _build_valid_nodeid_set(brief: dict | None) -> set[str]:
    """brief 의 actionCandidates / assertionTargets / elements 에서 모든 nodeId 수집 (이미 strip된 short form)."""
    s: set[str] = set()
    if not isinstance(brief, dict):
        return s
    for src in ("actionCandidates", "assertionTargets", "elements"):
        for item in (brief.get(src) or []):
            if isinstance(item, dict):
                nid = item.get("nodeId")
                if isinstance(nid, str):
                    s.add(nid)
    return s


def _build_purpose_index(brief: dict | None) -> dict[str, list[str]]:
    """purpose → [nodeId list]. autoScenarioEligible 후보 우선."""
    idx: dict[str, list[str]] = {}
    if not isinstance(brief, dict):
        return idx
    for c in (brief.get("actionCandidates") or []):
        if not isinstance(c, dict):
            continue
        nid = c.get("nodeId")
        purp = c.get("purpose")
        if nid and purp:
            idx.setdefault(purp, []).append(nid)
    return idx


def _guess_purpose_from_step(step: dict) -> str | None:
    """step name + targetRef.nodeId 힌트로 의도된 purpose 추정."""
    name = (step.get("name") or "").lower()
    tref = step.get("targetRef") or {}
    if not isinstance(tref, dict):
        a = step.get("assertion")
        if isinstance(a, dict):
            tref = a.get("targetRef") or {}
    nid_hint = (tref.get("nodeId") or "").lower() if isinstance(tref, dict) else ""
    blob = f"{name} {nid_hint}"
    for purpose, keywords in _PURPOSE_HINT_MAP.items():
        if any(k.lower() in blob for k in keywords):
            return purpose
    t = step.get("type")
    if t == "fill":
        return "search_input"
    if t == "click" and ("검색" in blob or "search" in blob):
        return "search_submit"
    return None


def _repair_node_refs(scenario: dict, valid_nids: set[str], purpose_idx: dict[str, list[str]]) -> None:
    """invalid nodeId 자동 복구. 못 고치면 step 드롭."""
    for steps_key in ("preconditions", "steps"):
        steps = scenario.get(steps_key) or []
        kept: list[dict] = []
        for step in steps:
            if step.get("type") == "goto":
                kept.append(step)
                continue

            tref = step.get("targetRef")
            invalid = False
            if isinstance(tref, dict) and "nodeId" in tref:
                nid = tref["nodeId"]
                if nid not in valid_nids:
                    purpose = _guess_purpose_from_step(step)
                    cands = purpose_idx.get(purpose) if purpose else None
                    if cands:
                        tref["nodeId"] = cands[0]
                    else:
                        invalid = True

            a = step.get("assertion")
            if isinstance(a, dict):
                atref = a.get("targetRef")
                if isinstance(atref, dict) and "nodeId" in atref:
                    aid = atref["nodeId"]
                    if aid not in valid_nids:
                        purpose = _guess_purpose_from_step(step)
                        cands = purpose_idx.get(purpose) if purpose else None
                        if cands:
                            atref["nodeId"] = cands[0]
                        else:
                            # element 매칭이 불가능한 assertion은 URL 검증으로 강등
                            a["matcher"] = "toContainURL"
                            a["value"] = a.get("value") or "/"
                            a.pop("targetRef", None)
                            a.pop("resolution", None)

            if invalid:
                continue
            kept.append(step)
        scenario[steps_key] = kept


def _qualify_node_refs(scenario: dict, short_to_qualified: dict[str, str]) -> None:
    """모든 step의 targetRef.nodeId / assertion.targetRef.nodeId 를
    short form('node-31') 이면 qualified form('p001_..._:node-31') 으로 복원.
    QA executor 가 qualified id 로 strict match 하므로 필수."""
    def fix(ref):
        if not isinstance(ref, dict):
            return
        nid = ref.get("nodeId")
        if isinstance(nid, str) and ":" not in nid and nid in short_to_qualified:
            ref["nodeId"] = short_to_qualified[nid]
    for steps_key in ("preconditions", "steps"):
        for step in (scenario.get(steps_key) or []):
            fix(step.get("targetRef"))
            a = step.get("assertion")
            if isinstance(a, dict):
                fix(a.get("targetRef"))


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


# ── 페이지별 검증 ─────────────────────────────────────────────────────────

def _path_of(url_or_path: str | None) -> str:
    """url 또는 path 에서 호스트 제거, 경로만 반환 (정규화)."""
    if not isinstance(url_or_path, str) or not url_or_path:
        return "/"
    s = url_or_path.strip()
    if s.startswith("http://") or s.startswith("https://"):
        try:
            from urllib.parse import urlparse
            p = urlparse(s).path or "/"
        except Exception:
            p = "/"
    else:
        p = s
    if not p.startswith("/"):
        p = "/" + p
    if len(p) > 1 and p.endswith("/"):
        p = p.rstrip("/")
    return p


def _build_pages_lookup(slim_brief_multi: dict | None) -> list[dict]:
    """멀티 페이지 slim brief 의 각 페이지에 대해 검증용 메타 계산.
    Returns: [{ pageIndex, path, valid_nids:set, purpose_idx:dict, popup_nids:set }, ...]
    popup_nids: targetUrl 이 cross-host 라 popup 검증 대상인 후보 nodeId."""
    out = []
    if not isinstance(slim_brief_multi, dict):
        return out
    pages = slim_brief_multi.get("pages") or []
    for p in pages:
        if not isinstance(p, dict):
            continue
        page = p.get("page") or {}
        path = _path_of(page.get("normalizedPath") or page.get("url"))
        host = page.get("hostname") or ""
        valid: set[str] = set()
        purpose_idx: dict[str, list[str]] = {}
        popup_nids: set[str] = set()
        for src in ("actionCandidates", "assertionTargets", "elements"):
            for item in (p.get(src) or []):
                if not isinstance(item, dict):
                    continue
                nid = item.get("nodeId")
                if isinstance(nid, str):
                    valid.add(nid)
                if src == "actionCandidates":
                    purp = item.get("purpose")
                    if nid and purp:
                        purpose_idx.setdefault(purp, []).append(nid)
                    turl = item.get("targetUrl")
                    if isinstance(turl, str) and turl and host:
                        try:
                            from urllib.parse import urlparse
                            thost = urlparse(turl).hostname or ""
                            if thost and thost != host:
                                popup_nids.add(nid)
                        except Exception:
                            pass
        out.append({
            "pageIndex": p.get("pageIndex"),
            "path": path,
            "valid_nids": valid,
            "purpose_idx": purpose_idx,
            "popup_nids": popup_nids,
        })
    return out


def _pick_page_for_scenario(scenario: dict, pages_lookup: list[dict]) -> dict | None:
    """scenario 의 첫 goto.url path 와 일치하는 페이지를 찾는다."""
    if not pages_lookup:
        return None
    target_path = "/"
    for step in (scenario.get("preconditions") or []):
        if step.get("type") == "goto" and isinstance(step.get("url"), str):
            target_path = _path_of(step["url"])
            break
    for pl in pages_lookup:
        if pl["path"] == target_path:
            return pl
    for pl in pages_lookup:
        if target_path.startswith(pl["path"] + "/") and pl["path"] != "/":
            return pl
    return None


def _fix_popup_signals(scenario: dict, popup_nids: set[str]) -> None:
    """popup 후보 click 에서 urlChanged 를 popupUrlContains 로 변환."""
    if not popup_nids:
        return
    for step in (scenario.get("steps") or []):
        if step.get("type") != "click":
            continue
        tref = step.get("targetRef")
        if not isinstance(tref, dict):
            continue
        nid = tref.get("nodeId")
        if nid not in popup_nids:
            continue
        sigs = step.get("expectedSignals") or []
        new_sigs = []
        url_changed_seen = False
        for s in sigs:
            if isinstance(s, dict) and s.get("type") in ("urlChanged", "urlChangedOptional"):
                url_changed_seen = True
                continue
            new_sigs.append(s)
        if url_changed_seen and not any(
            isinstance(s, dict) and s.get("type") == "popupUrlContains" for s in new_sigs
        ):
            new_sigs.append({"type": "popupUrlContains", "required": True})
        step["expectedSignals"] = new_sigs


def _filter_scenarios_for_page_binding(result: dict, pages_lookup: list[dict]) -> None:
    """각 scenario 의 goto.url 매칭 페이지 후보로만 검증/복구.
    페이지 매칭 실패 / 모든 nodeId invalid 시 scenario drop. popup 후보는 popupUrlContains 변환."""
    if not pages_lookup:
        return
    scenarios = result.get("scenarios") or []
    kept: list[dict] = []
    for sc in scenarios:
        if not isinstance(sc, dict):
            continue
        page = _pick_page_for_scenario(sc, pages_lookup)
        if page is None:
            continue
        _repair_node_refs(sc, page["valid_nids"], page["purpose_idx"])
        steps = sc.get("steps") or []
        action_steps = [s for s in steps if s.get("type") not in ("goto",)]
        if not action_steps:
            continue
        valid_action_steps = [
            s for s in action_steps
            if isinstance(s.get("targetRef"), dict) and s["targetRef"].get("nodeId") in page["valid_nids"]
        ]
        if not valid_action_steps:
            continue
        _fix_popup_signals(sc, page["popup_nids"])
        kept.append(sc)
    result["scenarios"] = kept


def _normalize_qa_output(result: dict, brief: dict | None = None) -> dict:
    """모델 QA suite 전체를 contract 순응형으로 보정.
    brief가 주어지면:
      - nodeId→text 룩업으로 텍스트 매처의 value 채움
      - invalid nodeId 자동 복구 (purpose-based fuzzy match) / 못 고치면 step 드롭
      - 모든 nodeId 를 qualified 형태(p001_..._:node-31)로 복원 — QA executor 가 strict match"""
    if not isinstance(result, dict):
        return result
    # 입력 brief 가 qualified 형태인지, 멀티 페이지인지 판별.
    is_qualified = _brief_has_qualified_ids(brief)
    slim_brief = _slim_brief(brief) if is_qualified else brief
    is_multi_page = isinstance(slim_brief, dict) and isinstance(slim_brief.get("pages"), list)

    # 단일 페이지: 기존 strip/repair/qualify 라운드트립.
    # 멀티 페이지: qualified id 보존 — 페이지별 검증으로 page binding 강제.
    if is_multi_page:
        pages_lookup = _build_pages_lookup(slim_brief)
        # brief_lookup 은 모든 페이지 element 텍스트를 합쳐서 (assertion value 채우기 용)
        brief_lookup: dict[str, str] = {}
        for pl_page in slim_brief.get("pages") or []:
            for src in ("actionCandidates", "assertionTargets", "elements"):
                for item in (pl_page.get(src) or []):
                    if not isinstance(item, dict):
                        continue
                    nid = item.get("nodeId"); txt = item.get("text")
                    if nid and txt and nid not in brief_lookup:
                        brief_lookup[nid] = txt
        valid_nids: set[str] = set()
        purpose_idx: dict[str, list[str]] = {}
        for pl in pages_lookup:
            valid_nids |= pl["valid_nids"]
            for k, v in pl["purpose_idx"].items():
                purpose_idx.setdefault(k, []).extend(v)
        short_to_qualified: dict[str, str] = {}  # 멀티 페이지는 이미 qualified
    else:
        pages_lookup = []
        short_to_qualified = _build_short_to_qualified_map(brief if is_qualified else None)
        brief_lookup = _build_brief_lookup(slim_brief or {})
        valid_nids = _build_valid_nodeid_set(slim_brief)
        purpose_idx = _build_purpose_index(slim_brief)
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
        # 단일 페이지: 합산 valid_nids 로 invalid nodeId 복구 (멀티는 아래 page-binding 단계에서 페이지별 처리)
        if not is_multi_page and valid_nids:
            _repair_node_refs(sc, valid_nids, purpose_idx)
        # 단일 페이지: short → qualified 복원
        if short_to_qualified:
            _qualify_node_refs(sc, short_to_qualified)

    # 멀티 페이지: scenario 별로 goto.url 매칭 페이지 찾고, 그 페이지 후보로만 검증/복구.
    # popup 후보(cross-host)는 popupUrlContains 변환. 매칭 실패 / 모든 nodeId invalid 인 scenario 는 drop.
    if is_multi_page:
        _filter_scenarios_for_page_binding(result, pages_lookup)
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
            max_new_tokens=max_new_tokens,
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
