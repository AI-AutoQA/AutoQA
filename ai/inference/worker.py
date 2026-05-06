"""Vertex Custom Job 안에서 실행되는 장기 실행 추론 워커.

GCS 큐(jobs/{id}/input.json)를 폴링하다가 새 파일이 보이면:
  1) 다운로드
  2) 추론
  3) 결과를 jobs/{id}/result.json 으로 업로드
  4) 입력 파일 삭제 (큐에서 제거)

idle 30분이 넘으면 자기 자신 종료 (비용 절감).
모델은 한 번만 로드 후 메모리에 유지 → 요청당 ~30초 추론.
"""
import json, os, re, sys, tempfile, time
from pathlib import Path

# google-cloud-storage SDK 사용 (PyTorch 컨테이너에 gcloud SDK가 없어서)
from google.cloud import storage as gcs_storage

BUCKET_NAME = os.getenv("BUCKET") or os.getenv("GCS_BUCKET")
if not BUCKET_NAME:
    sys.exit("ERROR: BUCKET (또는 GCS_BUCKET) 환경변수가 필요합니다.")
QUEUE_PFX = os.getenv("QUEUE_PFX", "inference/queue/")
RESULT_PFX = os.getenv("RESULT_PFX", "inference/results/")
STATUS_KEY = os.getenv("STATUS_KEY", "inference/worker_status.json")
MODEL_PFX = os.getenv("MODEL_PFX", "outputs/qwen3-stage-a-v1/merged_model/")
MODEL_LOCAL = "/tmp/model"
IDLE_TIMEOUT_SEC = int(os.getenv("IDLE_TIMEOUT_SEC", "1800"))   # 30 min
POLL_SEC = int(os.getenv("POLL_SEC", "5"))
# Qwen3-8B 학습 시 max_new_tokens=6144 사용 (16개 시나리오 * 평균 ~350tok 여유)
MAX_NEW_TOKENS = int(os.getenv("MAX_NEW_TOKENS", "6144"))

_client = gcs_storage.Client()
_bucket = _client.bucket(BUCKET_NAME)


def log(msg): print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def write_status(state, **kw):
    payload = {"state": state, "ts": int(time.time()), **kw}
    blob = _bucket.blob(STATUS_KEY)
    blob.upload_from_string(json.dumps(payload, ensure_ascii=False),
                            content_type="application/json")


def download_model():
    Path(MODEL_LOCAL).mkdir(parents=True, exist_ok=True)
    if any(Path(MODEL_LOCAL).iterdir()):
        log("model already on disk, skip download")
        return
    log(f"downloading model gs://{BUCKET_NAME}/{MODEL_PFX} → {MODEL_LOCAL} ...")
    t0 = time.time()
    blobs = list(_client.list_blobs(BUCKET_NAME, prefix=MODEL_PFX))
    if not blobs:
        raise RuntimeError(f"no model files at gs://{BUCKET_NAME}/{MODEL_PFX}")
    for b in blobs:
        rel = b.name[len(MODEL_PFX):]
        if not rel: continue
        dst = Path(MODEL_LOCAL) / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        b.download_to_filename(str(dst))
        log(f"  ← {rel} ({b.size/1024**2:.1f} MB)")
    log(f"model downloaded in {time.time()-t0:.0f}s")


def load_model():
    import torch
    from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig

    log("loading tokenizer...")
    tok = AutoTokenizer.from_pretrained(MODEL_LOCAL)
    # Qwen3 필수: padding_side='left' (학습/inference 일관성)
    tok.padding_side = "left"
    # EOS: <|im_end|> (151645). pad가 없으면 EOS 사용.
    if tok.pad_token_id is None:
        tok.pad_token = tok.eos_token

    use_gpu = torch.cuda.is_available()
    if use_gpu:
        vram = torch.cuda.get_device_properties(0).total_memory / 1024**3
        log(f"GPU={torch.cuda.get_device_name(0)} VRAM={vram:.1f}GB")
        # Qwen3-8B bf16 ≈ 16GB + KV/logits(vocab 151,936 큼) → 32K context면 ~22GB 필요
        if vram >= 35:
            log("bf16 full load (A100 40GB / L40S 48GB)")
            kwargs = {"torch_dtype": torch.bfloat16, "device_map": {"": 0}, "low_cpu_mem_usage": True}
        elif vram >= 20:
            log("bf16 full load (L4 24GB / RTX 4090 24GB) — KV cache 제한 주의")
            kwargs = {"torch_dtype": torch.bfloat16, "device_map": {"": 0}, "low_cpu_mem_usage": True}
        else:
            log("4-bit NF4 quantized load")
            bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                                      bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True)
            kwargs = {"quantization_config": bnb, "device_map": {"": 0}, "low_cpu_mem_usage": True}
    else:
        log("WARNING: no GPU, CPU mode (very slow)")
        kwargs = {"torch_dtype": torch.float32, "device_map": "cpu", "low_cpu_mem_usage": True}

    t0 = time.time()
    mdl = AutoModelForCausalLM.from_pretrained(MODEL_LOCAL, **kwargs)
    mdl.eval()
    log(f"model loaded in {time.time()-t0:.0f}s")
    return tok, mdl


# ── 전처리 + 프롬프트 (server.py 와 동일 로직) ──

def _slim_site_summary(s):
    site = s.get("site") or {}
    pkeys = ("patternId","type","subtype","description","scenarioHints","assertionHints",
             "recommendedTestTypes","recommendedScenarioCount","scenarioPriority","executionComplexity",
             "requiresAuth","requiresDeferredInteraction","directGenerationAllowed",
             "requiresPageBriefRecheck","recommendedExpansionMode","nextActionForGenerator","confidenceTier")
    # 계약: nextActionForGenerator == "avoid_auto_generation" 패턴은 시나리오 생성 금지
    # → 모델 입력에서 아예 제거해 모델이 그 패턴 후보로 시나리오를 짜지 않도록.
    patterns = [{k:p[k] for k in pkeys if k in p}
                for p in (s.get("functionalPatterns") or [])
                if isinstance(p,dict) and p.get("nextActionForGenerator") != "avoid_auto_generation"]
    pgs = [{k:g.get(k) for k in ("group","count") if g.get(k) is not None}
           for g in (s.get("pageGroups") or []) if isinstance(g,dict)]
    return {"site": {k:site.get(k) for k in ("name","rootHost") if site.get(k) is not None},
            "pageGroups": pgs, "functionalPatterns": patterns,
            "scenarioClusters": s.get("scenarioClusters") or {},
            "assertionVocabulary": s.get("assertionVocabulary") or [],
            "executionNotes": s.get("executionNotes") or {}}


def _strip_node_prefix(nid):
    """qualifiedId('p001_www_naver_com_:node-381') → 'node-381'.
    페이지 접두사를 제거해 모델이 다루기 쉬운 짧은 nodeId를 노출한다.
    출력 시 _restore_node_prefix 로 다시 qualified 형태로 복원해야 함."""
    if isinstance(nid, str) and ":" in nid:
        return nid.split(":", 1)[1]
    return nid


def _build_short_to_qualified_map(brief: dict | None) -> dict[str, str]:
    """원본 brief 의 actionCandidates/assertionTargets/elements 에서 stripped→qualified 매핑.

    pageBriefs[] / pageSummaries[] 멀티 페이지 구조도 평탄화해서 처리.
    같은 short id 가 여러 페이지에 있을 수 있으면 첫 매칭 우선.
    """
    m: dict[str, str] = {}
    if not isinstance(brief, dict): return m
    raw_cands, raw_asserts, raw_elems, _ = _flatten_brief(brief)
    for items in (raw_cands, raw_asserts, raw_elems):
        for item in items:
            if not isinstance(item, dict): continue
            qualified = item.get("nodeId") or item.get("qualifiedNodeId")
            if not isinstance(qualified, str): continue
            short = _strip_node_prefix(qualified)
            if short and short not in m:
                m[short] = qualified
    return m


def _brief_has_qualified_ids(brief: dict | None) -> bool:
    """brief 에 qualified id (':' 포함) 가 한 개라도 있는지. flatten 후 검사."""
    if not isinstance(brief, dict): return False
    raw_cands, raw_asserts, raw_elems, _ = _flatten_brief(brief)
    for items in (raw_cands, raw_asserts, raw_elems):
        for item in items:
            if isinstance(item, dict):
                nid = item.get("nodeId")
                if isinstance(nid, str) and ":" in nid:
                    return True
    return False


def _flatten_brief(b):
    """Brief가 두 가지 구조 중 하나일 수 있어 평탄화한다:

      A) 단일 페이지 brief:
         { page:{...}, actionCandidates:[...], assertionTargets:[...], elements:[...] }

      B) 멀티 페이지 (analysis-summary 형태):
         { pageBriefs:[ { url, title, actionCandidates:[...], ... }, ... ] }
         또는 pageSummaries 만 있는 경우도 동일 처리.

    Returns: (cands, asserts, elems, page_dict)
    """
    if not isinstance(b, dict):
        return [], [], [], {}
    # B 구조 우선 (pageBriefs 또는 pageSummaries)
    pages = b.get("pageBriefs")
    if not (isinstance(pages, list) and pages):
        pages = b.get("pageSummaries")
    if isinstance(pages, list) and pages:
        all_cands, all_asserts, all_elems = [], [], []
        page = {}
        for pb in pages:
            if not isinstance(pb, dict): continue
            all_cands.extend(pb.get("actionCandidates") or [])
            all_asserts.extend(pb.get("assertionTargets") or [])
            all_elems.extend(pb.get("elements") or [])
            if not page:
                page = {k: pb.get(k) for k in ("url", "title", "normalizedPath") if pb.get(k)}
        return all_cands, all_asserts, all_elems, page
    # A 구조
    return (
        b.get("actionCandidates") or [],
        b.get("assertionTargets") or [],
        b.get("elements") or [],
        b.get("page") or {},
    )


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
            page = {k: pb.get(k) for k in ("url","title","hostname","normalizedPath") if pb.get(k) is not None}
            out.append((
                page,
                pb.get("actionCandidates") or [],
                pb.get("assertionTargets") or [],
                pb.get("elements") or [],
            ))
        return out
    # 단일 페이지
    return [(
        b.get("page") or {},
        b.get("actionCandidates") or [],
        b.get("assertionTargets") or [],
        b.get("elements") or [],
    )]


def _slim_one_page(page, raw_cands, raw_asserts, raw_elems, *, strip_ids: bool):
    """한 페이지의 후보를 슬리밍. strip_ids=True 일 때만 nodeId 접두사 제거 (단일 페이지 한정)."""
    ckeys = ("nodeId","category","purpose","importance","interactionModel","scenarioHints",
             "assertionHints","text","group","targetUrl")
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
        if not isinstance(a, dict): continue
        slim = {k: a[k] for k in ("nodeId","category","tag","text","importance") if a.get(k) not in (None,"")}
        if "nodeId" in slim:
            slim["nodeId"] = _maybe_strip(slim["nodeId"])
        asserts.append(slim)
    elems = []
    for e in raw_elems:
        if not isinstance(e, dict): continue
        slim = {k: e[k] for k in ("nodeId","category","importance","text","purpose") if e.get(k) not in (None,"")}
        if "nodeId" in slim:
            slim["nodeId"] = _maybe_strip(slim["nodeId"])
        elems.append(slim)
    return {
        "page": {k: page.get(k) for k in ("url","title","hostname","normalizedPath") if page.get(k) is not None},
        "actionCandidates": cands,
        "assertionTargets": asserts,
        "elements": elems,
    }


def _slim_brief(b):
    """단일 페이지면 기존 평탄 구조, 멀티 페이지면 {pages: [...]} 로 분리.
    멀티 페이지에서는 nodeId 충돌 방지를 위해 qualified ID 를 그대로 유지한다."""
    pages_iter = _iter_pages(b)
    job_id = b.get("jobId") if isinstance(b, dict) else None
    page_readiness = (b.get("pageReadiness") if isinstance(b, dict) else None) or {}
    if len(pages_iter) <= 1:
        page, raw_cands, raw_asserts, raw_elems = pages_iter[0] if pages_iter else ({},[],[],[])
        slim = _slim_one_page(page, raw_cands, raw_asserts, raw_elems, strip_ids=True)
        return {"jobId": job_id, "page": slim["page"], "pageReadiness": page_readiness,
                "actionCandidates": slim["actionCandidates"],
                "assertionTargets": slim["assertionTargets"],
                "elements": slim["elements"]}
    # 멀티 페이지 — qualified id 보존 (시나리오 생성시 page binding 강제)
    pages_out = []
    for idx, (page, rc, ra, re_) in enumerate(pages_iter):
        slim = _slim_one_page(page, rc, ra, re_, strip_ids=False)
        slim["pageIndex"] = idx + 1  # 1-based for prompt readability
        pages_out.append(slim)
    return {"jobId": job_id, "pageReadiness": page_readiness, "pages": pages_out}


def _trim_page(page: dict, *, drop_low: bool, cap: int | None = None) -> None:
    """한 페이지의 elements/actionCandidates 를 in-place 트리밍.
    drop_low=True: importance=='low' 제거.
    cap: 각 리스트 최대 크기 (importance high 우선)."""
    if drop_low:
        page["elements"] = [e for e in (page.get("elements") or []) if e.get("importance") != "low"]
    if cap is not None:
        elems = sorted(page.get("elements") or [], key=lambda e: 0 if e.get("importance") == "high" else 1)
        cands = sorted(page.get("actionCandidates") or [], key=lambda c: 0 if c.get("importance") == "high" else 1)
        page["elements"] = elems[:cap]
        page["actionCandidates"] = cands[:cap]


def preprocess(site, brief, max_chars=20000):
    """입력 슬리밍 + 길이 초과 시 importance 기반 트리밍.
    단일 페이지 brief: bs 자체에 elements/actionCandidates 가 있음.
    멀티 페이지 brief: bs["pages"][i] 안에 elements/actionCandidates 가 있음 → 페이지별로 트리밍."""
    ss = _slim_site_summary(site); bs = _slim_brief(brief)
    combined = {"siteSummary": ss, "scenarioBrief": bs}
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= max_chars: return text

    is_multi = isinstance(bs, dict) and isinstance(bs.get("pages"), list)
    pages_view = bs["pages"] if is_multi else [bs]

    # 1단계: importance=='low' element 제거
    for p in pages_view:
        _trim_page(p, drop_low=True)
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= max_chars: return text

    # 2단계: 각 페이지에 동일한 cap 으로 elements/actionCandidates 자르기 (이진탐색)
    max_len = max((max(len(p.get("elements") or []), len(p.get("actionCandidates") or [])) for p in pages_view), default=0)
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


QWEN_SYSTEM_PROMPT = (
    "You are AutoQA, a senior QA engineer that produces a strict JSON test suite "
    "(QA Execution Contract v2) from a website analysis. "
    "Follow the [CONTRACT] and [POLICY] sections exactly. "
    "Output JSON only — no markdown, no explanations, no <think> blocks."
)


def _build_contract_block() -> str:
    """학습과 동일하게 contract whitelist + 핵심 규칙을 평문으로."""
    return (
        "step.type whitelist (12): goto|click|fill|press|select|check|uncheck|waitFor|scrollToElement|scroll|expect|capture\n"
        "matcher whitelist (13): toBeVisible|toBeHidden|toHaveText|toContainText|toHaveURL|toContainURL|toHaveValue|toHaveAttribute|toHaveCountGreaterThan|toSatisfyAny|textOrAriaStateChanged|toChangeFromStored|toHaveScrollYLessThanOrEqual\n"
        "capture.kind whitelist (10): text|innerText|textContent|value|attribute|aria|screenshot|visible|url|scrollY\n"
        "expectedSignals[].type whitelist (8): urlChanged|urlChangedOptional|domChanged|domChangedOptional|scrollChanged|networkRequest|elementVisible|popupUrlContains\n"
        "Step shape rules:\n"
        "  - 모든 step 첫 필드는 \"type\" (\"step\" 사용 금지).\n"
        "  - expectedSignals 항상 객체 배열: [{\"type\":\"...\", \"required\":true|false}].\n"
        "  - expect step matcher는 \"assertion\":{\"matcher\":\"...\", \"value\":...} 안.\n"
        "  - fill step 텍스트는 \"input\":{\"valueTemplate\":\"...\"} 안.\n"
        "  - select step 값은 \"input\":{\"value\":\"...\"} 안.\n"
        "  - goto step은 targetRef 금지, \"url\":\"/\" (또는 page url path) 사용.\n"
        "  - capture step: 반드시 \"targetRef\":{\"nodeId\":\"...\"} 포함 (kind=url/scrollY 도 page-level 이지만 validator 가 strict 하므로 anchor 요소 nodeId 필수).\n"
        "    \"capture\":{\"kind\":\"text|innerText|textContent|value|attribute|aria|screenshot|visible|url|scrollY\", \"saveAs\":\"key\", \"attributeName\":\"...(kind=attribute일 때만)\"} 형태로 묶을 것.\n"
        "    captureKind / tag 같은 평탄 필드 절대 만들지 마라. capture 객체 안에만.\n"
        "  - press step: 평탄 \"key\":\"Enter|Tab|Escape|...\" 형태. \"input\":{\"key\":...} 또는 \"press\":{\"key\":...} 금지 (validator 는 step.key 평탄 위치 요구).\n"
        "  - waitFor step: \"waitFor\":{\"kind\":\"visible|hidden|attached|detached\"} 형태.\n"
        "nodeId rules:\n"
        "  - targetRef.nodeId / assertion.targetRef.nodeId는 [ANALYSIS-SUMMARY] 의 actionCandidates / assertionTargets / elements 의 nodeId 만 허용.\n"
        "  - 의미 추측한 가짜 ID 금지 (\"node-search-input\", \"node-primary-cta\" 등).\n"
        "  - 멀티 페이지: 한 시나리오는 한 페이지의 nodeId 만 사용. goto.url 도 그 페이지 url/normalizedPath 와 일치.\n"
        "URL 변경 검증 (반드시 이 패턴만 사용 — capture+toChangeFromStored 패턴 절대 금지):\n"
        "  ✓ 올바름: click step 에 \"expectedSignals\":[{\"type\":\"urlChanged\",\"required\":true}] +\n"
        "    이어지는 expect step \"assertion\":{\"matcher\":\"toContainURL\",\"value\":\"/path\"}.\n"
        "  ✗ 잘못됨: capture(kind=url, saveAs=u0) → click → expect(matcher=toChangeFromStored, storedKey=u0)\n"
        "    이유: toChangeFromStored 는 element textContent 변화 검증 전용. URL 비교 용도 아님.\n"
        "    또한 click 직후 navigation 시 framework retry 가 페이지 mismatch 에러를 일으킴.\n"
        "  - toChangeFromStored 사용 가능 케이스: capture(kind=text|innerText|textContent, saveAs=K) 한 요소의\n"
        "    텍스트가 같은 페이지 내 다른 액션 후 변경됐는지 검증할 때만.\n"
        "Clickable target 선택 (no-op 클릭 방지):\n"
        "  - <form> 요소 직접 클릭 금지 — 아무 동작도 일으키지 않아 click step 이 timeout 됨.\n"
        "  - 검색/제출 의도면 actionCandidates 중 purpose=\"search_submit\" 인 button/svg 후보 선택.\n"
        "  - <form> 안의 <button type=\"submit\"> 또는 click 가능한 명시적 submit 후보를 골라야 함.\n"
        "Popup / new tab:\n"
        "  - 후보의 targetUrl 호스트가 다르거나 _blank 의도면 새 탭.\n"
        "  - 새 탭은 urlChanged / toContainURL 금지. expectedSignals 에 popupUrlContains 사용.\n"
        "assertionHints → matcher/signal mapping:\n"
        "  - visible_content_changed → signal=domChanged + matcher=toBeVisible(or toContainText)\n"
        "  - url_changed → signal=urlChanged + matcher=toContainURL (path)\n"
        "  - modal_opened → signal=elementVisible + matcher=toBeVisible\n"
        "  - tab_content_changed → signal=domChanged + matcher=toContainText\n"
        "Diversity (10개 시나리오를 다양한 archetype 으로): smoke (waitFor+expect), regression (h1+nav+login 가시),\n"
        "  e2e (form_fill+click+url 변경), authSensitive (login click+url 변경), contentDiscovery (capture text),\n"
        "  data_variable (fill+toHaveValue), select (dropdown 변경), press (Enter 키 제출),\n"
        "  capture_variable (text capture+다른요소 toContainText), tab_switch (tab click+domChanged) 등을 섞을 것.\n"
        "  단순한 \"클릭→urlChanged\" 패턴만 반복 금지.\n"
        "avoid_auto_generation 패턴: [SITE-SUMMARY].functionalPatterns 에서 이미 제거되어 있으므로 그 패턴으로 시나리오 생성 금지."
    )


_CONTRACT_BLOCK = _build_contract_block()


def _build_policy_block() -> str:
    return (
        "출력 규칙:\n"
        "  1. JSON 객체 1개만 출력. 마크다운/설명/코드펜스/<think>블록 모두 금지.\n"
        "  2. 출력 keys: suiteId, title, description, analysisContext, environment, defaults, scenarios[]\n"
        "     - analysisContext = {analysisJobId: brief.jobId, finalUrl: brief.page.url, pageTitle: brief.page.title}\n"
        "     - environment = {baseURL: brief.page.url의 origin, locale: \"ko-KR\", viewport:{width:1920,height:1080}}\n"
        "     - suiteId = \"DOMAIN-PURPOSE-NNN\"\n"
        "     - defaults.executionPolicy = {stopOnFailure:false, maxStepRetries:1, timeoutMs:15000, expectTimeoutMs:5000, captureOnFailure:true, captureOnSuccess:false}\n"
        "     - defaults.safety = {allowExternalNavigation:false, allowFileUpload:false, allowDestructiveAction:false, allowSensitiveAuthAction:false}\n"
        "  3. scenario shape: {scenarioId, title, priority(\"P0\"|\"P1\"|\"P2\"|\"P3\"), tags[], data{}, preconditions[goto], steps[]}\n"
        "  4. **시나리오 정확히 10개 생성**. P0 smoke 1개 이상 + P0 regression 1개 이상 포함.\n"
        "     [CONTRACT] 의 Diversity 가이드대로 10개를 서로 다른 archetype 으로 다양화할 것.\n"
        "     반복적인 패턴 금지 — 같은 nodeId 클릭만 반복하거나 같은 matcher 만 사용 금지.\n"
        "  5. 절대 [CONTRACT] 의 whitelist 밖 step.type / matcher / signal 사용 금지."
    )


_POLICY_BLOCK = _build_policy_block()


_INSTRUCTION_BLOCK = (
    "위 [SITE-SUMMARY] 와 [ANALYSIS-SUMMARY] 를 종합해 QA Execution Contract v2 를 만족하는 "
    "QA 시나리오 스위트 JSON 1개를 생성하라. 출력은 JSON 본문 한 개로 끝나야 한다."
)


def build_user_message(combined_text: str) -> str:
    """학습 입력 포맷과 동일: [CONTRACT] / [POLICY] / [SITE-SUMMARY] / [ANALYSIS-SUMMARY] / [INSTRUCTION]."""
    # combined_text 는 {"siteSummary": ..., "scenarioBrief": ...} 으로 직렬화된 JSON.
    # 학습 시 SITE-SUMMARY / ANALYSIS-SUMMARY 가 분리돼 들어가므로 같은 모양으로 풀어준다.
    try:
        combined = json.loads(combined_text)
        site_json = json.dumps(combined.get("siteSummary") or {}, ensure_ascii=False)
        brief_json = json.dumps(combined.get("scenarioBrief") or {}, ensure_ascii=False)
    except Exception:
        # 만일을 위한 fallback — 둘을 합쳐서 ANALYSIS 쪽으로.
        site_json = "{}"
        brief_json = combined_text
    return (
        "[CONTRACT]\n" + _CONTRACT_BLOCK + "\n\n"
        "[POLICY]\n" + _POLICY_BLOCK + "\n\n"
        "[SITE-SUMMARY]\n" + site_json + "\n\n"
        "[ANALYSIS-SUMMARY]\n" + brief_json + "\n\n"
        "[INSTRUCTION]\n" + _INSTRUCTION_BLOCK
    )


def strip_think_blocks(text: str) -> str:
    """학습 데이터 50% 가 thinking 포함 → 모델이 가끔 <think>...</think> 출력. 제거."""
    if "<think>" not in text and "</think>" not in text:
        return text
    # 비탐욕 매칭으로 모든 <think>...</think> 블록 제거 (DOTALL)
    text = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    # 여는 태그만 있고 닫는 태그가 없는 경우(생성 잘림) → 여는 태그 이전만 유지
    if "<think>" in text:
        text = text.split("<think>", 1)[0]
    # 닫는 태그가 따로 남은 경우는 그 뒤만 유지 (chat_template 의 prefilled think 잔재)
    if "</think>" in text:
        text = text.split("</think>", 1)[1]
    return text.strip()


_VALID_SIGNALS = {"urlChanged","urlChangedOptional","domChanged","domChangedOptional",
                  "scrollChanged","networkRequest","elementVisible","popupUrlContains"}
_VALID_MATCHERS = {"toBeVisible","toBeHidden","toHaveText","toContainText","toHaveURL",
                   "toContainURL","toHaveValue","toHaveAttribute","toHaveCountGreaterThan",
                   "toSatisfyAny","textOrAriaStateChanged","toChangeFromStored",
                   "toHaveScrollYLessThanOrEqual"}
# 매처별 필수 필드
_MATCHERS_NEED_VALUE = {"toHaveURL","toContainURL","toHaveText","toContainText",
                        "toHaveValue","toHaveAttribute","toHaveCountGreaterThan",
                        "toHaveScrollYLessThanOrEqual","toSatisfyAny"}
_MATCHERS_NEED_STORED_KEY = {"toChangeFromStored"}
# 잘못된 matcher 이름을 → (대체 matcher, 추가할 signal) 로 매핑
_MATCHER_REMAP = {
    "visibleContentChanged": ("toBeVisible", "domChanged"),
    "contentChanged":        ("toBeVisible", "domChanged"),
    "domUpdated":            ("toBeVisible", "domChanged"),
    "elementVisible":        ("toBeVisible", "elementVisible"),  # signal로 잘못 쓴 경우 대체
    "pageTitleChanged":      ("toContainText", "domChanged"),
    "titleChanged":          ("toContainText", "domChanged"),
    "elementHidden":         ("toBeHidden", None),
}
# valueTemplate 변수 참조 시 data 필드에 채울 기본값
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
    """nodeId → 텍스트 맵 빌드 (text 매처에 value 채우기 용)."""
    out = {}
    if not isinstance(brief, dict): return out
    for src in ("actionCandidates", "assertionTargets", "elements"):
        for item in (brief.get(src) or []):
            if not isinstance(item, dict): continue
            nid = item.get("nodeId"); txt = item.get("text")
            if nid and txt and nid not in out:
                out[nid] = txt
    return out


def normalize_step(step: dict) -> None:
    """모델이 출력한 step의 흔한 contract 위반을 in-place 보정."""
    if not isinstance(step, dict): return

    # 1. step → type 리네임
    if "step" in step and "type" not in step:
        step["type"] = step.pop("step")

    t = step.get("type")

    # 2. fill 의 평탄 value → input.valueTemplate
    if t == "fill" and "value" in step and "input" not in step:
        step["input"] = {"valueTemplate": step.pop("value")}
    # 3. select 의 평탄 value → input.value
    if t == "select" and "value" in step and "input" not in step:
        step["input"] = {"value": step.pop("value")}

    # 4. expectedSignal (단일 문자열) → expectedSignals (배열)
    if "expectedSignal" in step and "expectedSignals" not in step:
        sig = step.pop("expectedSignal")
        if isinstance(sig, str):
            step["expectedSignals"] = [{"type": sig, "required": True}]
        elif isinstance(sig, list):
            step["expectedSignals"] = [
                ({"type": s, "required": True} if isinstance(s, str) else s) for s in sig
            ]
    # 5. expectedSignals 안의 평탄 문자열 항목도 객체로 감싸기
    if isinstance(step.get("expectedSignals"), list):
        step["expectedSignals"] = [
            ({"type": s, "required": True} if isinstance(s, str) else s)
            for s in step["expectedSignals"]
        ]

    # 6. matcher 가 step 평탄 위치에 있으면 처리
    if "matcher" in step:
        m = step["matcher"]
        # 6a. matcher 자리에 SIGNAL 이 들어간 경우 → expectedSignals 로 옮기고 matcher 결정
        if m in _VALID_SIGNALS:
            sigs = step.get("expectedSignals") or []
            sigs.append({"type": m, "required": True})
            step["expectedSignals"] = sigs
            # url 관련은 toContainURL 로 대체, 그 외는 toBeVisible
            step["matcher"] = "toContainURL" if "url" in m.lower() else "toBeVisible"
        # 6b. 알려진 잘못된 matcher 이름 매핑
        elif m in _MATCHER_REMAP:
            new_m, add_sig = _MATCHER_REMAP[m]
            step["matcher"] = new_m
            sigs = step.get("expectedSignals") or []
            if not any((isinstance(s, dict) and s.get("type") == add_sig) for s in sigs):
                sigs.append({"type": add_sig, "required": True})
            step["expectedSignals"] = sigs
        # 6c. 알 수 없는 matcher → toBeVisible 로 fallback
        elif m not in _VALID_MATCHERS:
            step["matcher"] = "toBeVisible"

    # 7. expect step의 평탄 matcher → assertion 객체 안으로
    if t == "expect" and "matcher" in step and "assertion" not in step:
        a = {"matcher": step.pop("matcher")}
        for k in ("value", "targetRef", "resolution", "attribute", "attributeName", "storedKey"):
            if k in step:
                a[k] = step.pop(k)
        step["assertion"] = a

    # 7b. assertion.matcher 도 동일하게 검증/정규화
    if isinstance(step.get("assertion"), dict):
        am = step["assertion"].get("matcher")
        if isinstance(am, str):
            if am in _VALID_SIGNALS:
                # signal을 matcher 자리에 잘못 둠 → expectedSignals 로 옮기고 매처 결정
                sigs = step.get("expectedSignals") or []
                sigs.append({"type": am, "required": True})
                step["expectedSignals"] = sigs
                step["assertion"]["matcher"] = "toContainURL" if "url" in am.lower() else "toBeVisible"
            elif am in _MATCHER_REMAP:
                new_m, add_sig = _MATCHER_REMAP[am]
                step["assertion"]["matcher"] = new_m
                if add_sig:
                    sigs = step.get("expectedSignals") or []
                    if not any((isinstance(s, dict) and s.get("type") == add_sig) for s in sigs):
                        sigs.append({"type": add_sig, "required": True})
                    step["expectedSignals"] = sigs
            elif am not in _VALID_MATCHERS:
                # 모르는 매처 (pageTitleChanged 등) → 의도 추정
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

    # 8. waitFor step에 waitFor 객체 누락 → 기본 visible
    if t == "waitFor" and "waitFor" not in step:
        step["waitFor"] = {"kind": "visible"}

    # 9. capture step 정규화
    if t == "capture":
        # 9a. 평탄 captureKind / tag → capture 객체 안으로 흡수
        cap = step.get("capture") if isinstance(step.get("capture"), dict) else {}
        if "captureKind" in step:
            ck = step.pop("captureKind")
            if "kind" not in cap or cap.get("kind") in (None, "url"):
                # 평탄 captureKind 가 더 신뢰할 만한 의도 → 우선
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

    # 10. press step 정규화: validator.js 는 step.key 평탄 위치를 요구.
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
        # press.key → step.key (혹시 nested 로 들어왔을 경우)
        nested = step.get("press")
        if isinstance(nested, dict) and "key" in nested:
            if "key" not in step:
                step["key"] = nested.get("key")
            step.pop("press", None)
        if "key" not in step:
            step["key"] = "Enter"  # 기본값

    # 10. resolution 누락한 targetRef 보유 step → 기본값
    if "targetRef" in step and "resolution" not in step:
        step["resolution"] = {"preferred": "analysisRef", "strict": False}

    # 11. timeoutMs 기본값
    if "timeoutMs" not in step and t in ("click","fill","press","select","check","uncheck",
                                         "waitFor","scrollToElement","scroll","expect","capture"):
        step["timeoutMs"] = 5000

    # 12. stepId 누락 → 자동 부여
    if "stepId" not in step:
        step["stepId"] = "s-auto"

    # 13. name 누락 → type 기반 디폴트
    if "name" not in step:
        step["name"] = f"{t} step"


def _fill_assertion_required_fields(step: dict, brief_lookup: dict[str, str]) -> None:
    """매처별 필수 필드(value, storedKey, attributeName) 누락 보정."""
    a = step.get("assertion")
    if not isinstance(a, dict): return
    m = a.get("matcher")

    if m in _MATCHERS_NEED_VALUE and "value" not in a:
        if m in ("toHaveText", "toContainText"):
            # brief에서 element 텍스트 lookup
            tref = a.get("targetRef") or {}
            nid = tref.get("nodeId") if isinstance(tref, dict) else None
            text = brief_lookup.get(nid) if nid else None
            if text:
                a["value"] = text
            else:
                # 텍스트 없으면 toBeVisible 로 강등 (요소 존재만 검증)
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
            # 빈 배열은 의미 없으니 toBeVisible로 강등
            a["matcher"] = "toBeVisible"
            a.pop("value", None)

    if m in _MATCHERS_NEED_STORED_KEY and "storedKey" not in a:
        # storedKey 없으면 toBeVisible로 강등
        a["matcher"] = "toBeVisible"

    # toHaveAttribute는 attribute 이름도 필요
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
    if not isinstance(brief, dict): return s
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
    if not isinstance(brief, dict): return idx
    for c in (brief.get("actionCandidates") or []):
        if not isinstance(c, dict): continue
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
    # step type heuristic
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
                kept.append(step); continue

            # targetRef.nodeId 검증/복구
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

            # assertion.targetRef.nodeId 검증/복구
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
                continue  # step drop
            kept.append(step)
        scenario[steps_key] = kept


def _convert_url_change_pattern(scenario: dict) -> None:
    """학습 모델이 자주 만드는 잘못된 URL 변경 검증 패턴을 validator-호환 패턴으로 자동 변환.

    잘못된 패턴 (모델 출력):
        capture(kind=url, saveAs=K) → click → expect(matcher=toChangeFromStored, storedKey=K)
    올바른 패턴 (변환 후):
        click(expectedSignals=[urlChanged]) → expect(matcher=toContainURL, value="/")
        (capture step 은 redundant 해서 제거)

    이유:
      - toChangeFromStored 는 element textContent 변화 검증 전용. URL 비교 용도 아님.
      - 그리고 capture step 자체가 validator 에러(targetRef 누락) / 시맨틱 오해 유발.
      - urlChanged signal 을 click 에 붙이면 framework 가 navigation 을 예상해서 retry 안 함.

    text/innerText/textContent capture + toChangeFromStored 조합은 보존 (정상 사용).
    """
    steps = scenario.get("steps") or []
    if not steps:
        return

    # url-kind capture 의 saveAs → step index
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
            continue  # click 없으면 의미 있는 패턴 아님

        # 1. click 에 urlChanged signal 추가 (이미 있으면 중복 안 함)
        sigs = click_step.get("expectedSignals") or []
        if not any(
            isinstance(s, dict) and s.get("type") in ("urlChanged", "urlChangedOptional")
            for s in sigs
        ):
            sigs.append({"type": "urlChanged", "required": True})
        click_step["expectedSignals"] = sigs

        # 2. expect 를 toContainURL 로 변환 (page-level 검증)
        # 더 좋은 path 추정: click.targetRef 의 candidate.targetUrl 에서 path 추출 가능하지만,
        # 여기선 가용 정보가 제한적이므로 "/" 로 기본 설정 (validator 통과 + 가장 안전).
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


def _populate_data_for_templates(scenario: dict) -> None:
    """valueTemplate에서 ${data.X} 참조하는데 data.X가 없으면 기본값 채움.
    예: scenario가 검색을 의도하면서 data가 비어있어 검색어가 안 입력되는 문제 해결."""
    refs = set()
    for steps_list in (scenario.get("preconditions") or [], scenario.get("steps") or []):
        for step in steps_list:
            inp = step.get("input")
            if isinstance(inp, dict):
                for v in inp.values():
                    if isinstance(v, str):
                        # ${data.X}, ${X} 둘 다 매칭
                        for m in re.finditer(r"\$\{(?:data\.)?(\w+)\}", v):
                            key = m.group(1)
                            if key not in ("captured", "credential", "runtime"):
                                refs.add(key)
    if not refs: return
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
    """멀티 페이지 slim brief 의 각 페이지에 대해 검증용 메타를 계산.
    Returns: [{ pageIndex, path, valid_nids:set, purpose_idx:dict, popup_nids:set }, ...]
    popup_nids: targetUrl 이 cross-host 또는 새 탭 의도가 있어 popup 검증해야 하는 후보 nodeId."""
    out = []
    if not isinstance(slim_brief_multi, dict): return out
    pages = slim_brief_multi.get("pages") or []
    for p in pages:
        if not isinstance(p, dict): continue
        page = p.get("page") or {}
        path = _path_of(page.get("normalizedPath") or page.get("url"))
        host = page.get("hostname") or ""
        valid: set[str] = set()
        purpose_idx: dict[str, list[str]] = {}
        popup_nids: set[str] = set()
        for src in ("actionCandidates","assertionTargets","elements"):
            for item in (p.get(src) or []):
                if not isinstance(item, dict): continue
                nid = item.get("nodeId")
                if isinstance(nid, str): valid.add(nid)
                if src == "actionCandidates":
                    purp = item.get("purpose")
                    if nid and purp:
                        purpose_idx.setdefault(purp, []).append(nid)
                    # popup 후보 식별: targetUrl 이 다른 호스트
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
    """scenario 의 첫 goto.url path 와 일치하는 페이지를 찾는다. 없으면 None.
    못 찾으면 호출자가 scenario 자체를 drop 하거나 첫 페이지로 fallback."""
    if not pages_lookup: return None
    target_path = "/"
    for step in (scenario.get("preconditions") or []):
        if step.get("type") == "goto" and isinstance(step.get("url"), str):
            target_path = _path_of(step["url"])
            break
    # exact match 우선
    for pl in pages_lookup:
        if pl["path"] == target_path:
            return pl
    # path prefix fallback (예: /NOTICE/123 → /NOTICE)
    for pl in pages_lookup:
        if target_path.startswith(pl["path"] + "/") and pl["path"] != "/":
            return pl
    return None


def _fix_popup_signals(scenario: dict, popup_nids: set[str]) -> None:
    """popup 후보를 click 한 step 의 expectedSignals/assertion 을 popupUrlContains 기반으로 보정.
    같은 page 의 urlChanged / toContainURL 은 popup 에서 동작하지 않으므로 제거 또는 변환.
    targetUrl 정보가 없으면 보정 스킵."""
    if not popup_nids: return
    for step in (scenario.get("steps") or []):
        if step.get("type") != "click": continue
        tref = step.get("targetRef")
        if not isinstance(tref, dict): continue
        nid = tref.get("nodeId")
        if nid not in popup_nids: continue
        # urlChanged → popupUrlContains 변환 (urlContains 는 모델이 안 채웠으면 빈값으로 두고 executor 가 host 비교)
        sigs = step.get("expectedSignals") or []
        new_sigs = []
        url_changed_seen = False
        for s in sigs:
            if isinstance(s, dict) and s.get("type") in ("urlChanged","urlChangedOptional"):
                url_changed_seen = True
                continue
            new_sigs.append(s)
        if url_changed_seen and not any(isinstance(s, dict) and s.get("type") == "popupUrlContains" for s in new_sigs):
            new_sigs.append({"type": "popupUrlContains", "required": True})
        step["expectedSignals"] = new_sigs


def _filter_scenarios_for_page_binding(result: dict, pages_lookup: list[dict]) -> None:
    """멀티 페이지 brief 인 경우에만 호출. 각 scenario 마다:
      1) goto.url 이 일치하는 페이지를 찾고
      2) 그 페이지의 valid_nids / purpose_idx 로 nodeId 검증/복구
      3) popup 후보면 popupUrlContains 로 보정
    페이지를 못 찾거나 모든 nodeId 가 invalid 한 scenario 는 drop."""
    if not pages_lookup: return
    scenarios = result.get("scenarios") or []
    kept: list[dict] = []
    for sc in scenarios:
        if not isinstance(sc, dict): continue
        page = _pick_page_for_scenario(sc, pages_lookup)
        if page is None:
            # 매칭 페이지 없음 → drop
            continue
        # 페이지별 검증/복구 (repair 가 못 고치는 step 은 drop, 다른 페이지 nodeId 도 자동 drop)
        _repair_node_refs(sc, page["valid_nids"], page["purpose_idx"])
        # capture step 에 targetRef 누락 시 그 페이지의 anchor nodeId 자동 부여
        _ensure_capture_targets(sc, page["valid_nids"])
        # 복구 후 action step 이 하나도 안 남았거나, 남은 step 의 targetRef 가 모두 invalid 면 scenario drop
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
        # popup 보정
        _fix_popup_signals(sc, page["popup_nids"])
        kept.append(sc)
    result["scenarios"] = kept


def normalize_qa_output(result: dict, brief: dict | None = None) -> dict:
    """모델 QA suite 전체를 contract 순응형으로 보정.
    brief가 주어지면:
      - nodeId→text 룩업으로 텍스트 매처의 value를 채움
      - invalid nodeId 자동 복구 (purpose-based fuzzy match) / 못 고치면 step 드롭
      - 모든 nodeId 를 qualified 형태(p001_..._:node-31)로 복원 — QA executor 가 strict match 함"""
    if not isinstance(result, dict): return result
    # 입력 brief 가 qualified 형태인지(원본) stripped 형태인지, 그리고 멀티 페이지인지 판별.
    is_qualified = _brief_has_qualified_ids(brief)
    slim_brief = _slim_brief(brief) if is_qualified else brief
    is_multi_page = isinstance(slim_brief, dict) and isinstance(slim_brief.get("pages"), list)

    # 단일 페이지: 기존 strip/repair/qualify 라운드트립.
    # 멀티 페이지: qualified id 보존 — 페이지별 검증으로 page binding 강제.
    if is_multi_page:
        pages_lookup = _build_pages_lookup(slim_brief)
        # brief_lookup 은 모든 페이지 element 텍스트를 합쳐서 (assertion value 채우기 용)
        brief_lookup = {}
        for pl_page in slim_brief.get("pages") or []:
            for src in ("actionCandidates","assertionTargets","elements"):
                for item in (pl_page.get(src) or []):
                    if not isinstance(item, dict): continue
                    nid = item.get("nodeId"); txt = item.get("text")
                    if nid and txt and nid not in brief_lookup:
                        brief_lookup[nid] = txt
        # 단일 페이지 호환 변수 (정규화 step 단계에서 fallback)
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

    # defaults 누락 보정 (모델이 종종 빠뜨림)
    defaults = result.setdefault("defaults", {})
    defaults.setdefault("executionPolicy", {
        "stopOnFailure": False, "maxStepRetries": 1, "timeoutMs": 15000,
        "expectTimeoutMs": 5000, "captureOnFailure": True, "captureOnSuccess": False,
    })
    defaults.setdefault("safety", {
        "allowExternalNavigation": False, "allowFileUpload": False,
        "allowDestructiveAction": False, "allowSensitiveAuthAction": False,
    })

    for sc_idx, sc in enumerate(result.get("scenarios") or []):
        if not isinstance(sc, dict): continue
        sc.setdefault("data", {})
        sc.setdefault("tags", [])
        # preconditions 가 없거나 비어있으면 기본 goto 1개
        if not sc.get("preconditions"):
            sc["preconditions"] = [{
                "stepId": "pre-1", "type": "goto", "name": "페이지 진입",
                "url": "/", "timeoutMs": 15000,
            }]
        for step_idx, step in enumerate(sc.get("preconditions") or []):
            normalize_step(step)
            _fill_assertion_required_fields(step, brief_lookup)
            if step.get("stepId") == "s-auto":
                step["stepId"] = f"pre-{step_idx+1}"
            # goto 가 targetRef 만 있고 url 없으면 / 로 추정
            if step.get("type") == "goto" and "url" not in step:
                step["url"] = "/"
                step.pop("targetRef", None)
                step.pop("resolution", None)
        for step_idx, step in enumerate(sc.get("steps") or []):
            normalize_step(step)
            _fill_assertion_required_fields(step, brief_lookup)
            if step.get("stepId") == "s-auto":
                step["stepId"] = f"s{step_idx+1}"
        # ${data.X} 참조하는데 data.X 없으면 기본값 채움 (검색어 빈 값 문제 해결)
        _populate_data_for_templates(sc)
        # 학습 모델이 자주 만드는 잘못된 URL 변경 패턴 자동 변환:
        # capture(url)+toChangeFromStored → click(urlChanged)+toContainURL.
        # 단일/멀티 페이지 공통 — qualify/page-binding 전에 변환해야 step 인덱스가 안정.
        _convert_url_change_pattern(sc)
        # 단일 페이지: 합산 valid_nids 로 invalid nodeId 복구 (멀티 페이지는 아래 _filter_scenarios_for_page_binding 에서 페이지별 처리)
        if not is_multi_page and valid_nids:
            _repair_node_refs(sc, valid_nids, purpose_idx)
            # capture step 에 targetRef 누락 시 anchor 자동 부여 (validator 강제)
            _ensure_capture_targets(sc, valid_nids)
        # 단일 페이지: short → qualified 복원 (executor 는 qualified id 로 strict match)
        if short_to_qualified:
            _qualify_node_refs(sc, short_to_qualified)

    # 멀티 페이지: scenario 별로 goto.url 매칭 페이지 찾고, 그 페이지 후보로만 검증/복구.
    # popup 후보(cross-host targetUrl)는 popupUrlContains 로 보정.
    # 페이지 매칭 실패 또는 모든 nodeId invalid 인 scenario 는 drop.
    if is_multi_page:
        _filter_scenarios_for_page_binding(result, pages_lookup)
    return result


def _ensure_capture_targets(scenario: dict, nodeid_pool: list[str] | set[str]) -> None:
    """validator 가 capture step 에 targetRef 를 강제하므로, 누락 시 anchor nodeId 자동 부여.
    nodeid_pool 은 해당 페이지(멀티) 또는 전체(단일)의 nodeId 집합/리스트."""
    pool = list(nodeid_pool) if nodeid_pool else []
    if not pool: return
    anchor = pool[0]  # importance 정렬은 호출부에서 보장
    for steps_key in ("preconditions", "steps"):
        for step in (scenario.get(steps_key) or []):
            if step.get("type") != "capture": continue
            tref = step.get("targetRef")
            if not (isinstance(tref, dict) and isinstance(tref.get("nodeId"), str) and tref.get("nodeId")):
                step["targetRef"] = {"nodeId": anchor}
                step.setdefault("resolution", {"preferred": "analysisRef", "strict": False})


def _qualify_node_refs(scenario: dict, short_to_qualified: dict[str, str]) -> None:
    """모든 step의 targetRef.nodeId / assertion.targetRef.nodeId 를
    short form('node-31') 이면 qualified form('p001_..._:node-31') 으로 복원."""
    def fix(ref):
        if not isinstance(ref, dict): return
        nid = ref.get("nodeId")
        if isinstance(nid, str) and ":" not in nid and nid in short_to_qualified:
            ref["nodeId"] = short_to_qualified[nid]
    for steps_key in ("preconditions", "steps"):
        for step in (scenario.get(steps_key) or []):
            fix(step.get("targetRef"))
            a = step.get("assertion")
            if isinstance(a, dict):
                fix(a.get("targetRef"))


def run_inference(tok, mdl, site, brief):
    import torch
    combined = preprocess(site, brief)
    messages = [
        {"role": "system", "content": QWEN_SYSTEM_PROMPT},
        {"role": "user", "content": build_user_message(combined)},
    ]
    # Qwen3 chat_template 의 enable_thinking=False 분기는 add_generation_prompt 시
    # '<|im_start|>assistant\n<think>\n\n</think>\n\n' 를 미리 채워줌 → think 모드 차단.
    prompt = tok.apply_chat_template(
        messages, tokenize=False, add_generation_prompt=True, enable_thinking=False,
    )
    inputs = tok(prompt, return_tensors="pt").to(mdl.device)
    t0 = time.time()
    with torch.no_grad():
        out = mdl.generate(
            **inputs, max_new_tokens=MAX_NEW_TOKENS, do_sample=False,
            eos_token_id=tok.eos_token_id, pad_token_id=tok.pad_token_id or tok.eos_token_id,
        )
    raw = tok.decode(out[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True).strip()
    log(f"  inference {time.time()-t0:.1f}s, output {len(raw)} chars")
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    # Qwen3: 학습 데이터 50% 가 thinking 포함 → 출력에서 <think>...</think> 제거
    raw = strip_think_blocks(raw)
    if "```" in raw:
        m = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw)
        if m: raw = m.group(1).strip()
    try:
        parsed = json.loads(raw)
        normalized = normalize_qa_output(parsed, brief=brief)
        log(f"  normalized: scenarios={len(normalized.get('scenarios') or [])}")
        return normalized
    except json.JSONDecodeError as e:
        log(f"  JSON parse failed line={e.lineno} col={e.colno}")
        return {"raw_output": raw, "parse_error": True}


def list_queue():
    """큐 prefix 안의 .json 파일 blob 리스트."""
    return sorted(
        [b for b in _client.list_blobs(BUCKET_NAME, prefix=QUEUE_PFX) if b.name.endswith(".json")],
        key=lambda b: b.name
    )


def process_one(tok, mdl, queue_blob):
    job_id = Path(queue_blob.name).stem
    log(f"▶ processing {job_id}")
    write_status("running", current_job=job_id)

    try:
        payload = json.loads(queue_blob.download_as_text())
    except Exception as e:
        log(f"  failed to download {queue_blob.name}: {e}")
        return

    # 실제 추론 (모델 generate) 시작/종료 timestamp 와 소요시간 기록.
    # FLEX_START 큐 대기 / 모델 다운로드 / 모델 로드 시간을 제외한, 순수 generate 시간.
    inf_started_at = int(time.time())
    inf_t0 = time.time()
    try:
        result = run_inference(tok, mdl, payload["siteSummary"], payload["scenarioBrief"])
        inf_finished_at = int(time.time())
        inf_duration_sec = round(time.time() - inf_t0, 2)
        result_obj = {
            "jobId": job_id, "filename": payload.get("filename"),
            "status": "completed", "result": result,
            "inferenceStartedAt": inf_started_at,
            "inferenceFinishedAt": inf_finished_at,
            "inferenceDurationSec": inf_duration_sec,
            "ts": int(time.time()),
        }
        log(f"  ⏱ inference took {inf_duration_sec}s")
    except Exception as e:
        inf_finished_at = int(time.time())
        inf_duration_sec = round(time.time() - inf_t0, 2)
        log(f"  inference exception after {inf_duration_sec}s: {e}")
        result_obj = {
            "jobId": job_id, "filename": payload.get("filename"),
            "status": "failed", "error": f"{type(e).__name__}: {e}",
            "inferenceStartedAt": inf_started_at,
            "inferenceFinishedAt": inf_finished_at,
            "inferenceDurationSec": inf_duration_sec,
            "ts": int(time.time()),
        }

    result_blob = _bucket.blob(RESULT_PFX + f"{job_id}.json")
    result_blob.upload_from_string(json.dumps(result_obj, ensure_ascii=False),
                                    content_type="application/json")
    queue_blob.delete()
    log(f"✓ done {job_id}")


def main():
    log("=== AutoQA Vertex inference worker starting ===")
    write_status("starting")

    download_model()
    write_status("loading_model")
    tok, mdl = load_model()
    write_status("idle")
    log(f"worker ready; idle timeout = {IDLE_TIMEOUT_SEC}s")

    last_activity = time.time()
    while True:
        items = list_queue()
        if items:
            for q in items:
                process_one(tok, mdl, q)
                last_activity = time.time()
            write_status("idle")
        else:
            idle = time.time() - last_activity
            if idle >= IDLE_TIMEOUT_SEC:
                log(f"idle for {idle:.0f}s ≥ timeout {IDLE_TIMEOUT_SEC}s — exiting")
                write_status("stopped", reason="idle_timeout")
                sys.exit(0)
            time.sleep(POLL_SEC)


if __name__ == "__main__":
    main()
