"""
AutoQA 모델 서비스 — Qwen3-8B Stage C DPO LoRA vLLM 추론.

운영 환경 (handover/ai-server-handover.md §2):
  - 컨테이너 모델 캐시: /models  (호스트 /mnt/nvme/models read-only mount)
  - BASE_MODEL_PATH 기본값: /models/qwen3-8b-fp8 (인프라팀이 AMI 에 추가해야 함)
  - LORA_PATH: Stage C DPO LoRA 어댑터 경로 (이미지 안 /app/lora)

Qwen3 특이사항:
  - ChatML 포맷 (`<|im_start|>...`) — apply_chat_template 사용
  - enable_thinking=False 필수 (학습 데이터 50% thinking 포함)
  - 출력에서 <think>...</think> 블록 strip
  - tokenizer.padding_side = "left"
  - EOS = <|im_end|> (token id 151645)
  - vocab 151,936

LoRA 사양 (qwen3-stage-c-final/adapter_config.json):
  - base_model: Qwen/Qwen3-8B
  - r=32, alpha=64, dropout=0.10 (inference 시 비활성)
  - target_modules: 7개 projection (up/o/gate/down/k/q/v_proj)
  - peft_version: 0.19.1 — Stage A SFT + Stage C DPO 변경이 단일 LoRA 에 흡수됨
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
# 인프라(ai-server-handover.md): 컨테이너에 호스트 /mnt/nvme/models 가 /models 로 ro mount.
# BASE_MODEL_PATH 는 그 하위 경로를 가리켜야 함.
BASE_MODEL_PATH = os.getenv("BASE_MODEL_PATH", "/models/qwen3-merged")
BASE_MODEL_ID   = os.getenv("BASE_MODEL_ID", "Qwen/Qwen3-8B")  # HF 폴백 (인터넷 접근 가능 시)
LORA_PATH       = os.getenv("LORA_PATH", "")  # 비어있으면 LoRA 미사용 (머지 모델)
# Qwen3 학습 시 max_new_tokens=6144 사용
MAX_NEW_TOKENS  = int(os.getenv("MAX_NEW_TOKENS", "6144"))
MAX_INPUT_CHARS = int(os.getenv("MAX_INPUT_CHARS", "20000"))
USER_PROMPT_MAX_CHARS = int(os.getenv("USER_PROMPT_MAX_CHARS", "1200"))

# vLLM 추론 엔진 옵션 (Qwen3 8B + L4/L40S/A100 GPU 가정)
USE_VLLM_LORA       = os.getenv("USE_VLLM_LORA", "0") not in ("0", "false", "False", "")
VLLM_GPU_MEM_UTIL   = float(os.getenv("VLLM_GPU_MEMORY_UTIL", "0.85"))
VLLM_MAX_MODEL_LEN  = int(os.getenv("VLLM_MAX_MODEL_LEN", "16384"))  # input + output
VLLM_MAX_LORA_RANK  = int(os.getenv("VLLM_MAX_LORA_RANK", "32"))     # Qwen3 stage-a r=32
VLLM_DTYPE          = os.getenv("VLLM_DTYPE", "bfloat16")            # FP8 모델은 "auto"
VLLM_QUANTIZATION   = os.getenv("VLLM_QUANTIZATION", "")             # FP8 모델은 "fp8"

# guided_json: vLLM 의 JSON Schema 강제 디코딩. raw eval 기준 non_strict_json_rate
# 0.78 → 0 (JSON 꼬리 미완성 fix). latency 10-15% 증가.
# 기본 OFF — Stage C LoRA + 한국어 큰 site 조합에서 LLMatcher mask 비효율(0.13 chars/token)
# 관측됨. 재활성 시 task def 에 USE_GUIDED_JSON=1 명시.
USE_GUIDED_JSON     = os.getenv("USE_GUIDED_JSON", "0") not in ("0", "false", "False", "")
SUITE_SCHEMA_PATH   = os.getenv("SUITE_SCHEMA_PATH", "")             # 빈 값이면 모듈 옆 기본 경로

# 모듈 수준 싱글톤
_tokenizer    = None  # HF tokenizer (chat_template 적용 용)
_engine       = None  # vllm.LLM 인스턴스
_lora_request = None  # vllm.LoRARequest (LoRA 어댑터 동적 로드)
_model_label  = "not-loaded"
_loaded       = False
_suite_schema = None  # dict — guided_json 용 QA suite JSON Schema (1회 로드)


def _load_suite_schema() -> dict | None:
    """suite_schema.json 1회 로드. 실패하면 None 반환 → guided_json 비활성."""
    global _suite_schema
    if _suite_schema is not None:
        return _suite_schema
    candidate = Path(SUITE_SCHEMA_PATH) if SUITE_SCHEMA_PATH else (Path(__file__).parent / "suite_schema.json")
    try:
        with candidate.open(encoding="utf-8") as f:
            _suite_schema = json.load(f)
        logger.info("suite_schema 로드 완료: %s (keys=%d)", candidate, len(_suite_schema))
        return _suite_schema
    except FileNotFoundError:
        logger.warning("suite_schema.json 미존재 (%s) — guided_json 비활성", candidate)
    except Exception as e:
        logger.warning("suite_schema.json 로드 실패 (%s): %s — guided_json 비활성", candidate, e)
    _suite_schema = None
    return None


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
    """애플리케이션 시작 시 1회 호출. vLLM 엔진을 GPU 에 상주."""
    global _tokenizer, _engine, _lora_request, _model_label, _loaded
    if _loaded:
        return

    try:
        from vllm import LLM
        from vllm.lora.request import LoRARequest
        from transformers import AutoTokenizer
    except ImportError as e:
        logger.error("vllm/transformers 미설치: %s", e)
        _loaded = True
        return

    base_src = _resolve_base()
    lora_dir = Path(LORA_PATH) if LORA_PATH else None
    has_lora = (
        lora_dir is not None
        and lora_dir.is_dir()
        and (lora_dir / "adapter_config.json").exists()
    )
    use_lora = USE_VLLM_LORA and has_lora

    # vLLM 엔진 인자 (Qwen3 base + bfloat16; FP8 모델일 땐 quantization=fp8)
    engine_kwargs: dict[str, Any] = {
        "model": base_src,
        "dtype": VLLM_DTYPE,
        "gpu_memory_utilization": VLLM_GPU_MEM_UTIL,
        "max_model_len": VLLM_MAX_MODEL_LEN,
        "trust_remote_code": True,
    }
    if VLLM_QUANTIZATION:
        engine_kwargs["quantization"] = VLLM_QUANTIZATION
    if use_lora:
        engine_kwargs["enable_lora"] = True
        engine_kwargs["max_lora_rank"] = VLLM_MAX_LORA_RANK
        engine_kwargs["max_loras"] = 1

    try:
        t0 = time.time()
        # 토크나이저: Qwen3 chat_template 이 base 디렉터리 안에 있으므로 base_src 우선.
        # LoRA 디렉터리에 별도 tokenizer 가 있으면(학습 시 저장된 경우) 그것 사용.
        tok_src = (
            str(lora_dir)
            if has_lora and (lora_dir / "tokenizer.json").exists()
            else base_src
        )
        logger.info("토크나이저 로드: %s", tok_src)
        _tokenizer = AutoTokenizer.from_pretrained(tok_src, trust_remote_code=True)
        # Qwen3 필수: padding_side='left' (학습/inference 일관성)
        _tokenizer.padding_side = "left"
        if _tokenizer.pad_token_id is None:
            _tokenizer.pad_token = _tokenizer.eos_token

        logger.info(
            "vLLM 엔진 로드: model=%s lora=%s dtype=%s quant=%s max_model_len=%d gpu_mem_util=%.2f",
            base_src, use_lora, VLLM_DTYPE, VLLM_QUANTIZATION or "-",
            VLLM_MAX_MODEL_LEN, VLLM_GPU_MEM_UTIL,
        )
        _engine = LLM(**engine_kwargs)

        if use_lora:
            _lora_request = LoRARequest(
                lora_name="qa-stage-c",
                lora_int_id=1,
                lora_path=str(lora_dir),
            )
            _model_label = "qwen3-stage-c-dpo+lora"
        else:
            _lora_request = None
            _model_label = "qwen3-stage-c-dpo" if "qwen3" in base_src.lower() else os.path.basename(base_src)
            if has_lora and not USE_VLLM_LORA:
                logger.info(
                    "USE_VLLM_LORA=0 — LoRA 동적 로드 비활성. 머지된 모델을 BASE_MODEL_PATH 에 두는 것을 권장."
                )

        # guided_json 용 schema 1회 로드 (실패해도 모델 로드 자체는 정상 진행)
        if USE_GUIDED_JSON:
            _load_suite_schema()

        logger.info("vLLM 모델 로드 완료 (%.1fs) — label=%s guided_json=%s",
                    time.time() - t0, _model_label,
                    "on" if (USE_GUIDED_JSON and _suite_schema) else "off")

    except Exception as e:
        logger.exception("vLLM 모델 로드 실패: %s", e)
        _tokenizer = None
        _engine = None
        _lora_request = None
        _model_label = "load-failed"

    _loaded = True


def is_model_loaded() -> bool:
    return _engine is not None and _tokenizer is not None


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
    """brief 가 단일/멀티 페이지든 [(page_dict, cands, asserts, elems, paths)] 시퀀스로 통일.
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
            page_src = pb.get("page") if isinstance(pb.get("page"), dict) else pb
            page = {k: page_src.get(k) for k in ("url", "title", "hostname", "normalizedPath", "authMode", "storageStateApplied") if page_src.get(k) is not None}
            out.append((
                page,
                pb.get("actionCandidates") or [],
                pb.get("assertionTargets") or [],
                pb.get("elements") or [],
                pb.get("functionalPaths") or [],
            ))
        return out
    return [(
        b.get("page") or {},
        b.get("actionCandidates") or [],
        b.get("assertionTargets") or [],
        b.get("elements") or [],
        b.get("functionalPaths") or [],
    )]


def _brief_has_qualified_ids(brief: dict | None) -> bool:
    """brief 의 어디든 qualified id (':' 포함) 가 한 개라도 있는지."""
    if not isinstance(brief, dict):
        return False
    for _, raw_cands, raw_asserts, raw_elems, raw_paths in _iter_pages(brief):
        for items in (raw_cands, raw_asserts, raw_elems):
            for item in items:
                if isinstance(item, dict):
                    nid = item.get("nodeId")
                    if isinstance(nid, str) and ":" in nid:
                        return True
        for path in raw_paths:
            if not isinstance(path, dict):
                continue
            nid = (path.get("feature") or {}).get("nodeId")
            if isinstance(nid, str) and ":" in nid:
                return True
    return False


def _build_short_to_qualified_map(brief: dict | None) -> dict[str, str]:
    """원본 brief 의 actionCandidates/assertionTargets/elements 에서 stripped→qualified 매핑.
    같은 short id 가 여러 페이지에 있으면 첫 매칭 우선."""
    m: dict[str, str] = {}
    if not isinstance(brief, dict):
        return m
    for _, raw_cands, raw_asserts, raw_elems, raw_paths in _iter_pages(brief):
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
        for path in raw_paths:
            if not isinstance(path, dict):
                continue
            qualified = (path.get("feature") or {}).get("nodeId") or (path.get("feature") or {}).get("qualifiedNodeId")
            if not isinstance(qualified, str):
                continue
            short = _strip_node_prefix(qualified)
            if short and short not in m:
                m[short] = qualified
    return m


def _slim_one_page(page, raw_cands, raw_asserts, raw_elems, raw_paths, *, strip_ids: bool) -> dict:
    """한 페이지의 후보를 슬리밍. strip_ids=True 일 때만 nodeId 접두사 제거 (단일 페이지 한정)."""
    ckeys = (
        "nodeId", "category", "purpose", "actionType", "tag", "role", "inputType", "importance", "interactionModel",
        "scenarioHints", "assertionHints", "text", "group", "targetUrl",
        "candidateConfidence", "confidenceBasis", "autoScenarioEligible", "reviewNeeded", "exclusionReason",
        "authMode", "storageStateApplied",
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
        slim = {k: a[k] for k in ("nodeId", "category", "tag", "text", "importance", "authMode", "storageStateApplied") if a.get(k) not in (None, "")}
        if "nodeId" in slim:
            slim["nodeId"] = _maybe_strip(slim["nodeId"])
        asserts.append(slim)
    elems = []
    for e in raw_elems:
        if not isinstance(e, dict):
            continue
        slim = {k: e[k] for k in ("nodeId", "category", "importance", "text", "purpose", "authMode", "storageStateApplied") if e.get(k) not in (None, "")}
        if "nodeId" in slim:
            slim["nodeId"] = _maybe_strip(slim["nodeId"])
        elems.append(slim)
    paths = []
    for p in raw_paths:
        if not isinstance(p, dict):
            continue
        feature = p.get("feature") if isinstance(p.get("feature"), dict) else {}
        interaction = p.get("interaction") if isinstance(p.get("interaction"), dict) else {}
        outcome = p.get("outcome") if isinstance(p.get("outcome"), dict) else {}
        safety = p.get("safety") if isinstance(p.get("safety"), dict) else {}
        evidence = p.get("evidence") if isinstance(p.get("evidence"), dict) else {}
        feature_slim = {k: feature[k] for k in ("nodeId", "text", "category", "purpose", "group") if feature.get(k) not in (None, "")}
        if "nodeId" in feature_slim:
            feature_slim["nodeId"] = _maybe_strip(feature_slim["nodeId"])
        sequence = []
        for step in interaction.get("sequence") or []:
            if not isinstance(step, dict):
                continue
            slim_step = {k: step[k] for k in ("type", "key", "dataKey", "valueSource") if step.get(k) not in (None, "")}
            if step.get("targetNodeId"):
                slim_step["targetNodeId"] = _maybe_strip(step.get("targetNodeId"))
            sequence.append(slim_step)
        path_slim = {
            "pathId": p.get("pathId"),
            "authMode": p.get("authMode"),
            "storageStateApplied": p.get("storageStateApplied"),
            "feature": feature_slim,
            "interaction": {
                k: interaction[k]
                for k in ("primaryAction", "inputRequired", "suggestedData")
                if interaction.get(k) not in (None, "")
            },
            "outcome": {
                k: outcome[k]
                for k in ("kind", "source", "status", "summary", "targetUrl", "urlChanged", "routeChanged", "domChanged", "modalOpened", "dropdownOpened", "tabChanged", "urlChangeKind", "assertionHints")
                if outcome.get(k) not in (None, "")
            },
            "safety": {
                k: safety[k]
                for k in ("safeForAutoScenario", "dataMutationRisk", "requiresPopupHandling", "confidence", "reason")
                if safety.get(k) not in (None, "")
            },
            "evidence": {
                k: evidence[k]
                for k in ("observedByProbe", "triggerId", "interactionModel", "scenarioHints", "assertionHints")
                if evidence.get(k) not in (None, "")
            },
        }
        if sequence:
            path_slim["interaction"]["sequence"] = sequence
        paths.append(path_slim)
    return {
        "page": {k: page.get(k) for k in ("url", "title", "hostname", "normalizedPath", "authMode", "storageStateApplied") if page.get(k) is not None},
        "actionCandidates": cands,
        "assertionTargets": asserts,
        "elements": elems,
        "functionalPaths": paths,
    }


def _slim_brief(b: dict) -> dict:
    """단일 페이지면 평탄 구조, 멀티 페이지면 {pages: [...]} 로 분리.
    멀티 페이지에서는 nodeId 충돌 방지를 위해 qualified ID 를 그대로 유지한다."""
    pages_iter = _iter_pages(b)
    job_id = (b.get("analysisJobId") or b.get("jobId")) if isinstance(b, dict) else None
    page_readiness = (b.get("pageReadiness") if isinstance(b, dict) else None) or {}
    auth_modes = b.get("authModes") if isinstance(b, dict) else None
    auth_session = b.get("authSession") if isinstance(b, dict) else None
    if len(pages_iter) <= 1:
        page, raw_cands, raw_asserts, raw_elems, raw_paths = pages_iter[0] if pages_iter else ({}, [], [], [], [])
        slim = _slim_one_page(page, raw_cands, raw_asserts, raw_elems, raw_paths, strip_ids=True)
        return {
            "jobId": job_id,
            "page": slim["page"],
            "authModes": auth_modes,
            "authSession": auth_session,
            "pageReadiness": page_readiness,
            "actionCandidates": slim["actionCandidates"],
            "assertionTargets": slim["assertionTargets"],
            "elements": slim["elements"],
            "functionalPaths": slim["functionalPaths"],
        }
    # 멀티 페이지 — qualified id 보존 (시나리오 생성 시 page binding 강제)
    pages_out = []
    for idx, (page, rc, ra, re_, rp) in enumerate(pages_iter):
        slim = _slim_one_page(page, rc, ra, re_, rp, strip_ids=False)
        slim["pageIndex"] = idx + 1
        pages_out.append(slim)
    return {"jobId": job_id, "authModes": auth_modes, "authSession": auth_session, "pageReadiness": page_readiness, "pages": pages_out}


def _trim_page(page: dict, *, drop_low: bool, cap: int | None = None) -> None:
    """한 페이지의 elements/actionCandidates 를 in-place 트리밍."""
    if drop_low:
        page["elements"] = [e for e in (page.get("elements") or []) if e.get("importance") != "low"]
    if cap is not None:
        elems = sorted(page.get("elements") or [], key=lambda e: 0 if e.get("importance") == "high" else 1)
        cands = sorted(page.get("actionCandidates") or [], key=lambda c: 0 if c.get("importance") == "high" else 1)
        paths = sorted(
            page.get("functionalPaths") or [],
            key=lambda p: (
                0 if (p.get("safety") or {}).get("safeForAutoScenario") is True else 1,
                -float((p.get("safety") or {}).get("confidence") or 0),
            ),
        )
        page["elements"] = elems[:cap]
        page["actionCandidates"] = cands[:cap]
        page["functionalPaths"] = paths[:cap]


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
        (max(len(p.get("elements") or []), len(p.get("actionCandidates") or []), len(p.get("functionalPaths") or [])) for p in pages_view),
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


# ── 프롬프트 (Qwen3 학습 포맷: 시스템 + [CONTRACT]/[POLICY]/[SITE-SUMMARY]/[ANALYSIS-SUMMARY]/[INSTRUCTION]) ──

QWEN_SYSTEM_PROMPT = (
    "You are AutoQA, a senior QA engineer that produces a strict JSON test suite "
    "for QA Execution Contract v2 from website analysis data. "
    "Use only page-brief evidence. Generate every stable executable scenario you can; "
    "avoid invented flows, fake nodeIds, and unsupported assertions. "
    "Output JSON only — no markdown, no explanations, no <think> blocks."
)

_CONTRACT_BLOCK = (
    "── Allowed values ───────────────────────────────────────────────────────\n"
    "step.type whitelist (12): goto|click|fill|press|select|check|uncheck|waitFor|scrollToElement|scroll|expect|capture\n"
    "matcher whitelist (13): toBeVisible|toBeHidden|toHaveText|toContainText|toHaveURL|toContainURL|toHaveValue|toHaveAttribute|toHaveCountGreaterThan|toSatisfyAny|textOrAriaStateChanged|toChangeFromStored|toHaveScrollYLessThanOrEqual\n"
    "capture.kind whitelist (10): text|innerText|textContent|value|attribute|aria|screenshot|visible|url|scrollY\n"
    "expectedSignals[].type whitelist (9): urlChanged|urlChangedOptional|domChanged|domChangedOptional|scrollChanged|networkRequest|elementVisible|popupUrlContains|popupOpened\n"
    "\n"
    "── Data and step shape ────────────────────────────────────────────────\n"
    "  - 모든 step 은 \"type\" 필수 (\"step\" 사용 금지).\n"
    "  - scenario.data 에는 실제 입력값/기대값만 넣는다. nodeId, selector, locator, CSS, XPath 절대 금지.\n"
    "    nodeId 는 targetRef.nodeId 또는 assertion.targetRef.nodeId 에만 둔다.\n"
    "    좋은 예: data={\"searchQuery\":\"테스트\"}, input.valueTemplate=\"${data.searchQuery}\".\n"
    "    나쁜 예: data={\"searchInput\":\"p001...:node-30\"}.\n"
    "  - expectedSignals 는 click/fill/press/select/check/uncheck/scroll 같은 action step 에만 둔다. expect step 에 붙이지 않는다.\n"
    "  - expect step matcher는 \"assertion\":{\"matcher\":\"...\", \"value\":...} 안.\n"
    "  - goto 는 순수 URL 이동만 수행: {\"type\":\"goto\",\"url\":\"/path\"}. targetRef/resolution/locatorFallback 금지.\n"
    "  - fill 은 실제 입력 후보에만 사용한다. purpose=search_input 또는 category/search 입력 후보를 우선한다.\n"
    "    링크/버튼/컨테이너/탭 후보에는 fill 금지.\n"
    "  - press Enter 제출은 fill 한 같은 input nodeId 에 수행한다. 검색 제출은 fill → press Enter 우선.\n"
    "  - select.input.value 는 실제 option.value. options/value 정보가 없으면 select scenario 생성 금지.\n"
    "  - capture 는 capture={\"kind\":\"...\",\"saveAs\":\"key\"}; targetRef.nodeId 포함.\n"
    "  - timeoutMs <= 120000. 순수 시간 대기 사용 금지에 가깝게 피한다.\n"
    "\n"
    "── Assertion target rules ────────────────────────────────────────────\n"
    "  - page-level matcher: toHaveURL, toContainURL, toHaveScrollYLessThanOrEqual, toSatisfyAny 는 targetRef 없이 사용 가능.\n"
    "  - element matcher: toBeVisible, toBeHidden, toHaveText, toContainText, toHaveValue,\n"
    "    toHaveAttribute, toHaveCountGreaterThan, toChangeFromStored, textOrAriaStateChanged 는\n"
    "    assertion.targetRef.nodeId 필수.\n"
    "  - fill 뒤 toHaveValue 는 같은 input nodeId 를 assertion.targetRef.nodeId 로 사용하고 실제 입력 기대값을 value 로 둔다.\n"
    "  - 단순 텍스트 확인은 해당 텍스트를 가진 assertionTargets/elements nodeId 를 targetRef 로 둔다.\n"
    "    대상 nodeId 를 모르면 toContainText/toBeVisible expect 를 만들지 않는다.\n"
    "\n"
    "── Page binding (가장 자주 깨지는 규칙) ────────────────────────────────\n"
    "  - 한 scenario 의 모든 targetRef.nodeId 는 같은 page brief 의 actionCandidates/assertionTargets/elements 안에서만 선택.\n"
    "  - scenario 의 첫 goto.url 의 path == 그 page brief 의 page.normalizedPath (또는 page.url 의 path).\n"
    "  - 멀티 페이지에서는 페이지 prefix(p001_..._:node-XX)가 그대로 살아있다 — 한 scenario 안에서 다른 prefix 섞지 말 것.\n"
    "  - 의미 추측한 가짜 ID 금지 (\"node-search-input\", \"node-primary-cta\" 등). 후보 풀 안에서만 고른다.\n"
    "  - autoScenarioEligible:false 후보를 action step (click/fill/select/press) 의 targetRef 로 사용 금지.\n"
    "    eligible 후보가 없으면 그 시나리오를 만들지 않는다.\n"
    "\n"
    "── Functional path 우선 사용 ─────────────────────────────────────\n"
    "  - page brief 에 functionalPaths[] 가 있으면 URL 목록보다 이것을 우선 사용한다.\n"
    "  - functionalPaths[].safety.safeForAutoScenario === true 인 경로만 자동 scenario 로 생성한다.\n"
    "  - scenario 의 action target 은 functionalPaths[].feature.nodeId 이며 같은 페이지 actionCandidates 에도 존재해야 한다.\n"
    "  - interaction.sequence 를 step 으로 변환한다: fill→press Enter, click, select, check 순서를 보존.\n"
    "  - outcome.source == observed_safe_probe 이면 관찰된 outcome 을 기대 신호로 사용한다.\n"
    "  - outcome.kind 가 route_navigation/spa_route_change/auth_gate_navigation 이면 urlChanged 또는 urlChangedOptional 과 URL matcher 를 사용한다.\n"
    "  - outcome.kind 가 modal_opened/dropdown_opened/tab_content_changed/visible_content_changed 이면 domChanged 또는 elementVisible 을 사용한다.\n"
    "  - safety.dataMutationRisk true, safety.safeForAutoScenario false, 또는 outcome.kind=no_observable_change 인 경로는 생성 금지.\n"
    "  - functionalPaths 가 없을 때만 기존 actionCandidates + assertionHints 규칙으로 fallback 한다.\n"
    "\n"
    "── Clickable target 선택 (no-op / timeout 방지) ─────────────────────\n"
    "  - <form> 요소 직접 click 금지 — 아무 동작 안 일으키고 timeout. selectorHint=\"#search\" / tag=form 모두 제외.\n"
    "  - 컨테이너 노드 (div, section, nav, header, footer, main, ul, ol) 를 click target 으로 쓰지 말 것.\n"
    "    leaf elements: a, button, input, select, role=link/button/tab/menuitem 만 click target.\n"
    "  - 검색/제출 의도: 입력 필드 fill → 같은 입력 필드 press Enter 우선.\n"
    "    명시적 submit button 후보(purpose=\"search_submit\") 가 있을 때만 button click.\n"
    "  - 목적과 target 이 맞아야 한다. external link scenario 는 purpose=external_link 인 링크를 클릭해야 하며\n"
    "    search box/search_submit 컨테이너를 클릭하지 않는다.\n"
    "\n"
    "── 페이지 이동 vs 신탭/팝업 (현재 페이지 URL 검증 혼동 금지) ────────\n"
    "  ▶ 같은 탭 navigation:\n"
    "    click 에 expectedSignals=[{\"type\":\"urlChanged\",\"required\":true}] +\n"
    "    이어지는 expect 의 assertion={\"matcher\":\"toContainURL\",\"value\":\"/path\"}.\n"
    "  ▶ 새 탭 / 팝업 (target=_blank, window.open(), 외부기관 링크, 인증서 도움말):\n"
    "    click 에 expectedSignals=[{\"type\":\"popupUrlContains\",\"urlContains\":\"<host or path 일부>\",\"required\":true}].\n"
    "    URL 일부도 모르면 [{\"type\":\"popupOpened\",\"required\":true}].\n"
    "    popup click 다음에 toContainURL/toHaveURL 같은 현재 페이지 URL expect 절대 추가 금지.\n"
    "  - 후보의 targetUrl 호스트가 page.hostname 과 다르거나 _blank 의도면 무조건 신탭으로 처리.\n"
    "\n"
    "── navigation 이후 이전 페이지 nodeId 재사용 금지 ──────────────────\n"
    "  - click 에 urlChanged/urlChangedOptional 이 붙은 직후의 capture / waitFor / expect 는\n"
    "    이전 페이지의 targetRef.nodeId 를 다시 쓰면 안 된다 (도착 페이지에 그 노드가 없어 timeout).\n"
    "  - 이동 검증은 page-level: toContainURL / toHaveURL / body text. element 검증이 필요하면\n"
    "    도착 페이지 brief 에서 새 nodeId 를 골라야 한다 — 그게 없으면 element 검증을 빼라.\n"
    "\n"
    "── toChangeFromStored 사용 제한 ────────────────────────────────────\n"
    "  ✓ 같은 페이지 안에서 같은 요소의 text/innerText/textContent 가 다른 action 후 변하는 것만 검증.\n"
    "    capture(kind=text|innerText|textContent, saveAs=K) → 같은 페이지 click → expect toChangeFromStored(storedKey=K).\n"
    "  ✗ URL 변경 비교에 사용 금지 (capture(kind=url) + toChangeFromStored 패턴 절대 금지).\n"
    "  ✗ \"하위 사이트맵 링크 텍스트\" vs \"사이트맵 페이지 제목\" 처럼 우연히 같은 텍스트가 될 수 있는\n"
    "    다른 페이지/다른 요소 비교에 사용 금지. 이동 후 렌더링 검증은 도착 페이지 heading/body text 로.\n"
    "\n"
    "── 입력 필드: maxlength 반영 ───────────────────────────────────────\n"
    "  - 후보의 maxLength 가 있으면 fill 후 toHaveValue 의 기댓값을 inputValue.slice(0, maxLength) 로 잘라라.\n"
    "  - 긴 입력 안전성 시나리오는 \"실패 검증\" 이 아니라 \"maxlength 제한 확인\" 목적으로 작성.\n"
    "  - 도메인 용어는 현재 사이트 문구 우선 (예: \"공인인증서\" 대신 \"공동인증서\").\n"
    "\n"
    "── select: option.value 만 사용 ────────────────────────────────────\n"
    "  - select.input.value 는 화면 label 이 아니라 실제 <option value=\"...\"> 의 value.\n"
    "  - 후보에 options[] 가 있으면 그 안의 value 중 하나를 사용. 없으면 그 select 시나리오 생성 X.\n"
    "  - 관련기관/관련사이트 select 는 보통 선택만으로 이동 안 한다 — 별도 \"이동\" 버튼 후보가 있으면\n"
    "    select 다음에 그 버튼 click + popupOpened/popupUrlContains 추가.\n"
    "\n"
    "── 인증 모드 분리 ─────────────────────────────────────────────────\n"
    "  - analysis.authModes/page.authMode 가 있으면 모든 scenario 에 authMode 를 반드시 넣는다: anonymous | authenticated.\n"
    "  - anonymous scenario 는 authMode=anonymous 페이지/후보만 사용하고 비로그인 컨텍스트에서 실행된다.\n"
    "  - authenticated scenario 는 authMode=authenticated 페이지/후보만 사용하고 분석 단계 storageState 를 재사용한다.\n"
    "  - authenticated scenario 는 authModes.authenticated.sessionEstablished 또는 authSession.reuseAvailable 이 true 일 때만 생성한다.\n"
    "  - authenticated scenario 에 로그인 폼 입력/로그인 버튼 클릭 step 을 넣지 말 것. 이미 로그인된 상태에서 시작한다.\n"
    "  - 인증 세션이 없으면 기존처럼 인증 진입점/안내 페이지/도움말 popup 까지만 anonymous scenario 로 생성한다.\n"
    "  - 금지: 민감한 권한 변경, 결제, 데이터 삭제, 실제 민원 제출 결과 검증.\n"
    "\n"
    "── 봇 방지 / 자동화 차단 우회 금지 ────────────────────────────────\n"
    "  - CAPTCHA, Cloudflare Turnstile, browser verification 같은 챌린지를 우회/자동 통과시키는 step 만들지 말 것.\n"
    "    그런 흐름이 필요한 후보면 시나리오를 만들지 않는다.\n"
    "\n"
    "── assertionHints → matcher/signal 매핑 ────────────────────────────\n"
    "  - visible_content_changed → signal=domChanged + matcher=toBeVisible (또는 toContainText)\n"
    "  - url_changed             → signal=urlChanged + matcher=toContainURL (path)\n"
    "  - modal_opened            → signal=elementVisible + matcher=toBeVisible\n"
    "  - tab_content_changed     → signal=domChanged + matcher=toContainText\n"
    "\n"
    "── Scenario coverage ─────────────────────────────────────────────────\n"
    "  - 안정적으로 실행 가능한 scenario 를 최소 3개, 최대 30개 생성한다.\n"
    "  - 가능한 범위에서 smoke visible, search fill+press, auth entry, tab switch, external popup,\n"
    "    content visibility, data input verification 을 다양하게 포함한다.\n"
    "  - select/maxLength/capture_variable 은 근거 필드가 있을 때만 생성한다. 근거 없으면 다른 안정 흐름으로 대체한다.\n"
    "\n"
    "── avoid_auto_generation ───────────────────────────────────────────\n"
    "  [SITE-SUMMARY].functionalPatterns 에서 이미 제거되어 있다 — 그 패턴 의도로 시나리오 생성 금지."
)

_POLICY_BLOCK = (
    "출력 규칙:\n"
    "  1. JSON 객체 1개만 출력. 마크다운/설명/코드펜스/<think>블록 모두 금지.\n"
    "  2. 출력 keys: suiteId, title, description, analysisContext, environment, defaults, scenarios[]\n"
    "     - analysisContext = {analysisJobId: brief.jobId, finalUrl: brief.page.url, pageTitle: brief.page.title}\n"
    "       멀티 페이지면 brief.pages[0] 의 url/title 을 대표값으로 사용.\n"
    "     - environment = {baseURL: brief.page.url 의 origin, locale: \"ko-KR\", viewport:{width:1920,height:1080}}\n"
    "     - suiteId = \"DOMAIN-PURPOSE-NNN\"\n"
    "     - defaults.executionPolicy = {stopOnFailure:false, maxStepRetries:1, timeoutMs:15000, expectTimeoutMs:5000, captureOnFailure:true, captureOnSuccess:false}\n"
    "     - defaults.safety = {allowExternalNavigation:false, allowFileUpload:false, allowDestructiveAction:false, allowSensitiveAuthAction:false}\n"
    "  3. scenario shape: {scenarioId, title, authMode(\"anonymous\"|\"authenticated\"), priority(\"P0\"|\"P1\"|\"P2\"|\"P3\"), tags[], data{}, preconditions[goto], steps[]}\n"
    "  4. 실행 가능한 시나리오를 최소 3개, 최대 30개 생성한다.\n"
    "     P0 smoke 또는 P0 regression 을 우선 포함하고, 후보가 충분해도 30개를 넘지 않는다.\n"
    "     같은 nodeId/matcher 반복은 피하되, 개수보다 실행 가능성을 우선한다.\n"
    "  5. 절대 [CONTRACT] 의 whitelist 밖 step.type / matcher / signal / capture.kind 사용 금지.\n"
    "\n"
    "출력 직전 자체 검증 체크리스트 (하나라도 위반이면 그 시나리오를 고치고, 못 고치면 다른 안정 scenario 로 대체):\n"
    "  □ scenario.data 에 nodeId/selector/locator 가 없음\n"
    "  □ goto 는 url 만 갖고 targetRef/resolution/locatorFallback 이 없음\n"
    "  □ 모든 targetRef.nodeId 가 같은 page brief 의 actionCandidates / assertionTargets / elements / functionalPaths.feature 에 존재\n"
    "  □ 모든 actionCandidates 사용 후보가 autoScenarioEligible === true\n"
    "  □ functionalPaths 를 사용했다면 safety.safeForAutoScenario === true 이고 outcome.kind 가 검증 가능\n"
    "  □ scenario 첫 goto.url 의 path == 그 page brief 의 normalizedPath\n"
    "  □ element matcher 는 assertion.targetRef.nodeId 를 가짐, page-level URL matcher 는 targetRef 없음\n"
    "  □ expectedSignals 는 expect step 이 아니라 action step 에 있음\n"
    "  □ fill/press 대상은 실제 입력 후보이며 press 는 fill 한 같은 input 에 수행됨\n"
    "  □ 한 scenario 안에서 다른 page prefix(p001 / p002 ...) 의 nodeId 섞이지 않음\n"
    "  □ 컨테이너 노드(div/section/nav/header/footer/main/ul/ol) 와 form 노드를 click target 으로 쓰지 않음\n"
    "  □ 신탭/팝업 click 다음에 현재 페이지 toContainURL/toHaveURL 추가하지 않음\n"
    "  □ click 에 urlChanged 가 붙은 다음 step 에서 이전 페이지 nodeId 재사용하지 않음\n"
    "  □ fill 다음 toHaveValue 의 기댓값이 후보의 maxLength 를 반영(slice)\n"
    "  □ select.input.value 가 후보의 options[].value 중 하나 (label 아님)\n"
    "  □ toChangeFromStored 가 같은 페이지 같은 요소 text 변화 외 용도로 쓰이지 않음 (URL/다른요소 비교 금지)\n"
    "  □ 모든 scenario 에 authMode 가 있고, anonymous/authenticated 페이지와 후보를 섞지 않음\n"
    "  □ authenticated scenario 는 authSession.reuseAvailable 이 있을 때만 생성하고 로그인 step 을 넣지 않음\n"
    "  □ 인증 세션이 없으면 인증 시나리오는 진입점/안내 페이지 이동까지만 검증, 실제 로그인 성공/민원 제출 검증 안 함\n"
    "  □ functionalPatterns[].nextActionForGenerator==\"avoid_auto_generation\" 의도의 시나리오 없음\n"
    "  □ 모든 step.timeoutMs ≤ 120000, waitFor.ms ≤ 60000\n"
    "  □ CAPTCHA / Turnstile / Cloudflare browser verification 우회 step 없음\n"
    "  □ ${data.X} 템플릿이 사용된 모든 키가 scenario.data 에 실제 값으로 정의되어 있음\n"
    "  □ scenarios 배열 길이가 30 이하 (출력 토큰 한도 보호 — 30 도달 시 추가 시나리오 생성 중단)"
)

_INSTRUCTION_BLOCK = (
    "위 [SITE-SUMMARY] 와 [ANALYSIS-SUMMARY] 를 종합해 QA Execution Contract v2 를 만족하는 "
    "QA 시나리오 스위트 JSON 1개를 생성하라.\n"
    "절차:\n"
    "  1) 멀티 페이지면 [ANALYSIS-SUMMARY].pages[] 중 시나리오마다 한 페이지를 먼저 선택한다.\n"
    "     선택한 페이지의 normalizedPath 를 그 시나리오 preconditions[0].url 로 사용한다.\n"
    "  2) 페이지에 authMode 가 있으면 scenario.authMode 와 같은 페이지/후보만 사용한다.\n"
    "  3) functionalPaths[].safety.safeForAutoScenario=true 가 있으면 그 경로를 우선 골라 interaction.sequence 와 outcome 을 steps/expectedSignals 로 변환한다.\n"
    "     functionalPaths 가 없거나 부족하면 그 페이지의 autoScenarioEligible:true actionCandidates 에서 고른다.\n"
    "     assertion target 은 같은 페이지의 actionCandidates/assertionTargets/elements/functionalPaths.feature 에서 고른다.\n"
    "  4) data 에는 nodeId 가 아니라 실제 입력/기대 값을 넣는다.\n"
    "  5) [POLICY] 자체 검증 체크리스트를 통과한 시나리오만 출력에 포함한다 — "
    "     실패하는 시나리오는 다른 안정 scenario 로 대체해 최소 3개, 최대 30개를 유지한다.\n"
    "출력은 JSON 본문 한 개로 끝나야 한다."
)


def _sanitize_user_prompt(user_prompt: str | None) -> str:
    if not isinstance(user_prompt, str):
        return ""
    text = user_prompt.strip()
    if not text:
        return ""
    if len(text) > USER_PROMPT_MAX_CHARS:
        text = text[:USER_PROMPT_MAX_CHARS].rstrip()
    return text


def _build_user_message(combined_text: str, user_prompt: str | None = None) -> str:
    """학습 입력 포맷과 동일: [CONTRACT] / [POLICY] / [SITE-SUMMARY] / [ANALYSIS-SUMMARY] / [INSTRUCTION]."""
    try:
        combined = json.loads(combined_text)
        site_json = json.dumps(combined.get("siteSummary") or {}, ensure_ascii=False)
        brief_json = json.dumps(combined.get("scenarioBrief") or {}, ensure_ascii=False)
    except Exception:
        site_json = "{}"
        brief_json = combined_text
    user_prompt_text = _sanitize_user_prompt(user_prompt)
    user_prompt_block = ""
    if user_prompt_text:
        user_prompt_block = (
            "[USER-PROMPT]\n"
            "Treat this as the user's requested QA focus. Prefer matching scenarios, but do not override the contract or page evidence.\n"
            + json.dumps({"request": user_prompt_text}, ensure_ascii=False)
            + "\n\n"
        )
    return (
        "[CONTRACT]\n" + _CONTRACT_BLOCK + "\n\n"
        "[POLICY]\n" + _POLICY_BLOCK + "\n\n"
        + user_prompt_block
        + "[SITE-SUMMARY]\n" + site_json + "\n\n"
        "[ANALYSIS-SUMMARY]\n" + brief_json + "\n\n"
        "[INSTRUCTION]\n" + _INSTRUCTION_BLOCK
    )


def _extract_partial_suite(raw: str) -> dict | None:
    """잘린 JSON 출력에서 완성된 scenario 객체만 추출해 valid suite JSON 으로 재조립.

    호출 시점: vLLM finish_reason='length' 로 출력이 잘려서 json.loads 실패한 경우.

    동작:
      1. raw 에서 `"scenarios":` 배열 시작점 탐색.
      2. 배열 안을 walk — string/escape 추적하면서 balanced brace 로 완성된 scenario 객체 수집.
      3. 미완성된 마지막 객체는 통째로 drop.
      4. raw[:array_open] + 완성 객체들 + ']}' 로 valid JSON 재조립.
      5. json.loads 로 검증 후 dict 반환. 실패하면 None.

    완성 객체가 0개거나 scenarios 키 자체가 없으면 None (caller 가 원본 JSONDecodeError 그대로 raise).
    """
    scenarios_match = re.search(r'"scenarios"\s*:\s*\[', raw)
    if not scenarios_match:
        return None

    array_open = scenarios_match.end()  # '[' 다음 인덱스
    complete_objs: list[str] = []
    depth = 0
    obj_start: int | None = None
    in_string = False
    escape_next = False

    i = array_open
    while i < len(raw):
        c = raw[i]
        if escape_next:
            escape_next = False
            i += 1
            continue
        if in_string:
            if c == '\\':
                escape_next = True
            elif c == '"':
                in_string = False
            i += 1
            continue
        # string 밖
        if c == '"':
            in_string = True
        elif c == '{':
            if depth == 0:
                obj_start = i
            depth += 1
        elif c == '}':
            depth -= 1
            if depth == 0 and obj_start is not None:
                complete_objs.append(raw[obj_start:i + 1])
                obj_start = None
        elif c == ']' and depth == 0:
            # 정상 종료된 배열 — 잘림 아니었을 수도 (드물게 trailing 데이터로 parse 실패한 경우)
            break
        i += 1

    if not complete_objs:
        return None

    # raw[:array_open] 은 suite 헤더 + '"scenarios":[' 까지 포함
    # 거기에 완성 객체들 join + ']}' 로 닫음
    suite_str = raw[:array_open] + ','.join(complete_objs) + ']}'
    try:
        return json.loads(suite_str)
    except json.JSONDecodeError:
        return None


def _strip_think_blocks(text: str) -> str:
    """학습 데이터 50% 가 thinking 포함 → 모델이 가끔 <think>...</think> 출력. 제거."""
    if "<think>" not in text and "</think>" not in text:
        return text
    text = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    if "<think>" in text:
        text = text.split("<think>", 1)[0]
    if "</think>" in text:
        text = text.split("</think>", 1)[1]
    return text.strip()


# ── 정규화 (inference/worker.py 와 동일) ─────────────────────────────────

_VALID_SIGNALS = {"urlChanged", "urlChangedOptional", "domChanged", "domChangedOptional",
                  "scrollChanged", "networkRequest", "elementVisible",
                  "popupUrlContains", "popupOpened"}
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
    for fp in (brief.get("functionalPaths") or []):
        if not isinstance(fp, dict):
            continue
        feature = fp.get("feature") or {}
        nid = feature.get("nodeId")
        txt = feature.get("text")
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

    # capture step 정규화 (inference/worker.py 와 동일)
    if t == "capture":
        cap = step.get("capture") if isinstance(step.get("capture"), dict) else {}
        # 평탄 captureKind / tag / saveAs → capture 객체 안으로 흡수
        if "captureKind" in step:
            ck = step.pop("captureKind")
            if "kind" not in cap or cap.get("kind") in (None, "url"):
                cap["kind"] = ck
        if "tag" in step and "saveAs" not in cap:
            cap["saveAs"] = step.pop("tag")
        elif "tag" in step:
            step.pop("tag")
        if "saveAs" in step and "saveAs" not in cap:
            cap["saveAs"] = step.pop("saveAs")
        if "kind" not in cap:
            cap["kind"] = "url"
        if "saveAs" not in cap:
            cap["saveAs"] = step.get("stepId", "captured_value")
        step["capture"] = cap

    # press step 정규화: validator.js 는 step.key 평탄 위치를 요구.
    # input.key / press.key 가 있으면 평탄 step.key 로 끌어올림.
    if t == "press":
        # input.key → step.key
        inp = step.get("input")
        if isinstance(inp, dict) and "key" in inp:
            if "key" not in step:
                step["key"] = inp.pop("key")
            else:
                inp.pop("key")
            if not inp:
                step.pop("input")
            else:
                step["input"] = inp
        # press.key → step.key
        nested = step.get("press")
        if isinstance(nested, dict) and "key" in nested:
            if "key" not in step:
                step["key"] = nested.get("key")
            step.pop("press", None)
        if "key" not in step:
            step["key"] = "Enter"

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
    for fp in (brief.get("functionalPaths") or []):
        if not isinstance(fp, dict):
            continue
        nid = (fp.get("feature") or {}).get("nodeId")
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
    for fp in (brief.get("functionalPaths") or []):
        if not isinstance(fp, dict):
            continue
        feature = fp.get("feature") or {}
        nid = feature.get("nodeId")
        purp = feature.get("purpose")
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


def _ensure_capture_targets(scenario: dict, nodeid_pool) -> None:
    """validator 가 capture step 에 targetRef 를 강제하므로, 누락 시 anchor nodeId 자동 부여."""
    pool = list(nodeid_pool) if nodeid_pool else []
    if not pool:
        return
    anchor = pool[0]
    for steps_key in ("preconditions", "steps"):
        for step in (scenario.get(steps_key) or []):
            if step.get("type") != "capture":
                continue
            tref = step.get("targetRef")
            if not (isinstance(tref, dict) and isinstance(tref.get("nodeId"), str) and tref.get("nodeId")):
                step["targetRef"] = {"nodeId": anchor}
                step.setdefault("resolution", {"preferred": "analysisRef", "strict": False})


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


def _convert_url_change_pattern(scenario: dict) -> None:
    """학습 모델이 자주 만드는 잘못된 URL 변경 검증 패턴을 validator-호환 패턴으로 자동 변환.

    잘못된 패턴 (모델 출력):
        capture(kind=url, saveAs=K) → click → expect(matcher=toChangeFromStored, storedKey=K)
    올바른 패턴 (변환 후):
        click(expectedSignals=[urlChanged]) → expect(matcher=toContainURL, value="/")
        (capture step 은 redundant 해서 제거)

    이유:
      - toChangeFromStored 는 element textContent 변화 검증 전용. URL 비교 용도 아님.
      - capture step 자체가 validator 에러(targetRef 누락) / 시맨틱 오해 유발.
      - urlChanged signal 을 click 에 붙이면 framework 가 navigation 을 예상해서 retry 안 함.

    text/innerText/textContent capture + toChangeFromStored 조합은 보존 (정상 사용).
    """
    steps = scenario.get("steps") or []
    if not steps:
        return

    url_captures: dict[str, int] = {}
    for i, step in enumerate(steps):
        if step.get("type") != "capture":
            continue
        cap = step.get("capture") if isinstance(step.get("capture"), dict) else {}
        if cap.get("kind") == "url":
            save_as = cap.get("saveAs")
            if isinstance(save_as, str) and save_as:
                url_captures[save_as] = i

    if not url_captures:
        return

    drop_indices: set[int] = set()
    for i, step in enumerate(steps):
        if step.get("type") != "expect":
            continue
        a = step.get("assertion") if isinstance(step.get("assertion"), dict) else {}
        if a.get("matcher") != "toChangeFromStored":
            continue
        stored_key = a.get("storedKey")
        if stored_key not in url_captures:
            continue  # text 등 다른 kind capture 와 매칭 — 정상 사용, 보존
        capture_idx = url_captures[stored_key]
        if capture_idx >= i:
            continue  # capture 가 expect 뒤 — 비정상 순서, 패스

        # capture 와 expect 사이의 click 찾기
        click_step = None
        for j in range(capture_idx + 1, i):
            if steps[j].get("type") == "click":
                click_step = steps[j]
                break
        if click_step is None:
            continue

        # 1. click 에 urlChanged signal 추가 (이미 있으면 중복 안 함)
        sigs = click_step.get("expectedSignals") or []
        if not any(
            isinstance(s, dict) and s.get("type") in ("urlChanged", "urlChangedOptional")
            for s in sigs
        ):
            sigs.append({"type": "urlChanged", "required": True})
        click_step["expectedSignals"] = sigs

        # 2. expect 를 toContainURL 로 변환 (page-level 검증)
        a["matcher"] = "toContainURL"
        a["value"] = "/"
        a.pop("storedKey", None)
        a.pop("targetRef", None)
        a.pop("resolution", None)
        step["assertion"] = a

        # 3. redundant 한 url-capture step 드롭
        drop_indices.add(capture_idx)

    if drop_indices:
        scenario["steps"] = [s for i, s in enumerate(steps) if i not in drop_indices]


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


def _normalize_auth_mode(value: str | None) -> str:
    return "authenticated" if value == "authenticated" else "anonymous"


def _build_pages_lookup(slim_brief_multi: dict | None) -> list[dict]:
    """멀티 페이지 slim brief 의 각 페이지에 대해 검증용 메타 계산."""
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
        for fp in (p.get("functionalPaths") or []):
            if not isinstance(fp, dict):
                continue
            feature = fp.get("feature") or {}
            nid = feature.get("nodeId")
            if isinstance(nid, str):
                valid.add(nid)
                purp = feature.get("purpose")
                if purp:
                    purpose_idx.setdefault(purp, []).append(nid)
        out.append({
            "pageIndex": p.get("pageIndex"),
            "path": path,
            "authMode": _normalize_auth_mode(page.get("authMode")),
            "valid_nids": valid,
            "purpose_idx": purpose_idx,
            "popup_nids": popup_nids,
        })
    return out


def _pick_page_for_scenario(scenario: dict, pages_lookup: list[dict]) -> dict | None:
    """scenario 의 첫 goto.url path 와 일치하는 페이지를 찾는다."""
    if not pages_lookup:
        return None
    scenario_auth_mode = _normalize_auth_mode(scenario.get("authMode"))
    target_path = "/"
    for step in (scenario.get("preconditions") or []):
        if step.get("type") == "goto" and isinstance(step.get("url"), str):
            target_path = _path_of(step["url"])
            break
    for pl in pages_lookup:
        if pl["path"] == target_path and pl.get("authMode") == scenario_auth_mode:
            return pl
    for pl in pages_lookup:
        if target_path.startswith(pl["path"] + "/") and pl["path"] != "/" and pl.get("authMode") == scenario_auth_mode:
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
    drops_no_page = 0
    drops_no_action = 0
    drops_no_valid_target = 0
    for sc in scenarios:
        if not isinstance(sc, dict):
            continue
        page = _pick_page_for_scenario(sc, pages_lookup)
        if page is None:
            drops_no_page += 1
            logger.warning("scenario 드롭 (페이지 매칭 실패): id=%s",
                           sc.get("scenarioId", "?"))
            continue
        _repair_node_refs(sc, page["valid_nids"], page["purpose_idx"])
        _ensure_capture_targets(sc, page["valid_nids"])
        steps = sc.get("steps") or []
        action_steps = [s for s in steps if s.get("type") not in ("goto",)]
        if not action_steps:
            drops_no_action += 1
            logger.warning("scenario 드롭 (action step 없음): id=%s",
                           sc.get("scenarioId", "?"))
            continue
        valid_action_steps = [
            s for s in action_steps
            if isinstance(s.get("targetRef"), dict) and s["targetRef"].get("nodeId") in page["valid_nids"]
        ]
        if not valid_action_steps:
            drops_no_valid_target += 1
            logger.warning("scenario 드롭 (모든 nodeId invalid): id=%s",
                           sc.get("scenarioId", "?"))
            continue
        _fix_popup_signals(sc, page["popup_nids"])
        kept.append(sc)
    if drops_no_page or drops_no_action or drops_no_valid_target:
        logger.info("멀티페이지 page-binding 결과: kept=%d, dropped=%d (no_page=%d, no_action=%d, no_valid_target=%d)",
                    len(kept),
                    drops_no_page + drops_no_action + drops_no_valid_target,
                    drops_no_page, drops_no_action, drops_no_valid_target)
    result["scenarios"] = kept


def _normalize_qa_output(result: dict, brief: dict | None = None) -> dict:
    """모델 QA suite 전체를 contract 순응형으로 보정.
    brief가 주어지면:
      - nodeId→text 룩업으로 텍스트 매처의 value 채움
      - invalid nodeId 자동 복구 (purpose-based fuzzy match) / 못 고치면 step 드롭
      - 모든 nodeId 를 qualified 형태(p001_..._:node-31)로 복원 — QA executor 가 strict match"""
    if not isinstance(result, dict):
        return result
    is_qualified = _brief_has_qualified_ids(brief)
    slim_brief = _slim_brief(brief) if is_qualified else brief
    is_multi_page = isinstance(slim_brief, dict) and isinstance(slim_brief.get("pages"), list)

    if is_multi_page:
        pages_lookup = _build_pages_lookup(slim_brief)
        brief_lookup: dict[str, str] = {}
        for pl_page in slim_brief.get("pages") or []:
            for src in ("actionCandidates", "assertionTargets", "elements"):
                for item in (pl_page.get(src) or []):
                    if not isinstance(item, dict):
                        continue
                    nid = item.get("nodeId"); txt = item.get("text")
                    if nid and txt and nid not in brief_lookup:
                        brief_lookup[nid] = txt
            for fp in (pl_page.get("functionalPaths") or []):
                if not isinstance(fp, dict):
                    continue
                feature = fp.get("feature") or {}
                nid = feature.get("nodeId"); txt = feature.get("text")
                if nid and txt and nid not in brief_lookup:
                    brief_lookup[nid] = txt
        valid_nids: set[str] = set()
        purpose_idx: dict[str, list[str]] = {}
        for pl in pages_lookup:
            valid_nids |= pl["valid_nids"]
            for k, v in pl["purpose_idx"].items():
                purpose_idx.setdefault(k, []).extend(v)
        short_to_qualified: dict[str, str] = {}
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
        sc["authMode"] = _normalize_auth_mode(sc.get("authMode"))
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
        # 학습 모델이 자주 만드는 잘못된 URL 변경 패턴 자동 변환:
        # capture(url)+toChangeFromStored → click(urlChanged)+toContainURL.
        # 단일/멀티 페이지 공통 — qualify/page-binding 전에 변환해야 step 인덱스가 안정.
        _convert_url_change_pattern(sc)
        # 단일 페이지: 합산 valid_nids 로 invalid nodeId 복구 + capture anchor 부여
        if not is_multi_page and valid_nids:
            _repair_node_refs(sc, valid_nids, purpose_idx)
            _ensure_capture_targets(sc, valid_nids)
        # 단일 페이지: short → qualified 복원
        if short_to_qualified:
            _qualify_node_refs(sc, short_to_qualified)

    # 멀티 페이지: scenario 별로 goto.url 매칭 페이지 찾고, 그 페이지 후보로만 검증/복구.
    if is_multi_page:
        _filter_scenarios_for_page_binding(result, pages_lookup)
    return result


# ── 추론 진입점 ─────────────────────────────────────────────────────────

def generate_scenarios(
    summary: dict[str, Any],
    brief: dict[str, Any],
    options: dict[str, Any] | None = None,
    *,
    user_prompt: str | None = None,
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
    if _engine is None or _tokenizer is None:
        logger.error("generate_scenarios 호출됐으나 모델 미적재")
        raise RuntimeError("model not loaded")

    from vllm import SamplingParams

    opts = options or {}
    max_new_tokens  = int(opts.get("max_new_tokens") or MAX_NEW_TOKENS)
    max_input_chars = int(opts.get("max_input_chars") or MAX_INPUT_CHARS)
    user_prompt_text = _sanitize_user_prompt(user_prompt)

    logger.info("generate_scenarios 시작 (max_new_tokens=%d, max_input_chars=%d, model=%s)",
                max_new_tokens, max_input_chars, _model_label)

    t_pre = time.time()
    combined = _preprocess(summary, brief, max_chars=max_input_chars)
    logger.info("전처리 완료: combined_input=%d chars (%.2fs)",
                len(combined), time.time() - t_pre)

    messages = [
        {"role": "system", "content": QWEN_SYSTEM_PROMPT},
        {"role": "user", "content": _build_user_message(combined, user_prompt=user_prompt_text)},
    ]
    # Qwen3 chat_template 의 enable_thinking=False 분기는 add_generation_prompt 시
    # '<|im_start|>assistant\n<think>\n\n</think>\n\n' 를 미리 채워 thinking 모드 차단.
    prompt = _tokenizer.apply_chat_template(
        messages, tokenize=False, add_generation_prompt=True, enable_thinking=False,
    )
    prompt_tokens = len(_tokenizer.encode(prompt))
    logger.info("프롬프트 빌드 완료: prompt_chars=%d prompt_tokens=%d",
                len(prompt), prompt_tokens)

    sampling_kwargs: dict[str, Any] = {
        "max_tokens": max_new_tokens,
        "temperature": 0.0,            # do_sample=False 등가
        "skip_special_tokens": True,
        # Qwen3 ChatML EOS / endoftext — 출력 끝 token 인식 안 되어 max_tokens 까지 가는 것 방지
        "stop": ["<|im_end|>", "<|endoftext|>"],
    }
    guided_on = False
    if USE_GUIDED_JSON and _suite_schema:
        try:
            from vllm.sampling_params import GuidedDecodingParams
            sampling_kwargs["guided_decoding"] = GuidedDecodingParams(json=_suite_schema)
            guided_on = True
        except ImportError:
            logger.warning("GuidedDecodingParams 임포트 실패 — guided_json 비활성")
    sampling = SamplingParams(**sampling_kwargs)

    logger.info("vLLM generate 호출 시작 (lora=%s, guided_json=%s)",
                "on" if _lora_request else "off",
                "on" if guided_on else "off")
    t0 = time.time()
    results = _engine.generate(
        [prompt], sampling,
        lora_request=_lora_request,
    )
    elapsed = time.time() - t0
    output = results[0].outputs[0]
    raw = (output.text or "").strip()
    tokens_generated = len(output.token_ids)
    logger.info("vLLM generate 완료: %.2fs, tokens=%d, raw_chars=%d (finish=%s)",
                elapsed, tokens_generated, len(raw), output.finish_reason)

    # Qwen3: <think>...</think> 가 출력에 섞여 들어올 수 있어 제거 후 JSON 파싱
    pre_strip_len = len(raw)
    raw = _strip_think_blocks(raw)
    if pre_strip_len != len(raw):
        logger.info("<think> 블록 제거: %d → %d chars", pre_strip_len, len(raw))
    if "```" in raw:
        logger.info("코드 펜스 감지 — JSON 본문 추출")
        m = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw)
        if m:
            raw = m.group(1).strip()

    try:
        parsed = json.loads(raw)
        scenarios_raw = len(parsed.get("scenarios") or [])
        logger.info("JSON 파싱 성공: scenarios=%d (정규화 전)", scenarios_raw)
    except json.JSONDecodeError as e:
        logger.warning("모델 출력 JSON 파싱 실패 line=%s col=%s — preview=%r",
                       e.lineno, e.colno, raw[:200])
        # finish=length 로 출력이 잘려서 fail 인 경우 partial recovery 시도:
        # 완성된 scenario 객체만 추출해 valid suite JSON 으로 재조립.
        recovered = None
        if output.finish_reason == "length" and '"scenarios"' in raw:
            recovered = _extract_partial_suite(raw)
        if recovered is None:
            raise RuntimeError(f"model output not valid JSON: {e}") from e
        parsed = recovered
        scenarios_raw = len(parsed.get("scenarios") or [])
        logger.warning(
            "partial JSON recovery 성공 — finish=length 로 잘렸으나 완성 scenarios=%d 만 추출 (마지막 미완성 객체 drop)",
            scenarios_raw,
        )

    t_norm = time.time()
    normalized = _normalize_qa_output(parsed, brief=brief)
    scenarios_after = len(normalized.get("scenarios") or [])
    logger.info("정규화 완료: scenarios %d → %d (%.2fs)",
                scenarios_raw, scenarios_after, time.time() - t_norm)

    stats = {
        "inference_seconds": round(elapsed, 2),
        "tokens_generated": tokens_generated,
        "prompt_tokens": prompt_tokens,
        "user_prompt_chars": len(user_prompt_text),
        "scenarios_raw": scenarios_raw,
        "scenarios_normalized": scenarios_after,
    }
    return normalized, _model_label, stats
