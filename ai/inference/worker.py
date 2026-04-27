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
MODEL_PFX = os.getenv("MODEL_PFX", "outputs/gemma4-stage3-v1/merged_model/")
MODEL_LOCAL = "/tmp/model"
IDLE_TIMEOUT_SEC = int(os.getenv("IDLE_TIMEOUT_SEC", "1800"))   # 30 min
POLL_SEC = int(os.getenv("POLL_SEC", "5"))
MAX_NEW_TOKENS = int(os.getenv("MAX_NEW_TOKENS", "4096"))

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

    use_gpu = torch.cuda.is_available()
    if use_gpu:
        vram = torch.cuda.get_device_properties(0).total_memory / 1024**3
        log(f"GPU={torch.cuda.get_device_name(0)} VRAM={vram:.1f}GB")
        if vram >= 35:
            log("bf16 full load (A100 40GB)")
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
    patterns = [{k:p[k] for k in pkeys if k in p} for p in (s.get("functionalPatterns") or []) if isinstance(p,dict)]
    pgs = [{k:g.get(k) for k in ("group","count") if g.get(k) is not None}
           for g in (s.get("pageGroups") or []) if isinstance(g,dict)]
    return {"site": {k:site.get(k) for k in ("name","rootHost") if site.get(k) is not None},
            "pageGroups": pgs, "functionalPatterns": patterns,
            "scenarioClusters": s.get("scenarioClusters") or {},
            "assertionVocabulary": s.get("assertionVocabulary") or [],
            "executionNotes": s.get("executionNotes") or {}}


def _slim_brief(b):
    page = b.get("page") or {}
    ckeys = ("nodeId","category","purpose","importance","interactionModel","scenarioHints",
             "assertionHints","text","group","targetUrl")
    cands = [{k:c[k] for k in ckeys if c.get(k) not in (None,"")}
             for c in (b.get("actionCandidates") or []) if isinstance(c,dict) and c.get("autoScenarioEligible") is True]
    asserts = [{k:a[k] for k in ("nodeId","category","tag","text","importance") if a.get(k) not in (None,"")}
               for a in (b.get("assertionTargets") or []) if isinstance(a,dict)]
    elems = [{k:e[k] for k in ("nodeId","category","importance","text","purpose") if e.get(k) not in (None,"")}
             for e in (b.get("elements") or []) if isinstance(e,dict)]
    return {"jobId": b.get("jobId"),
            "page": {k:page.get(k) for k in ("url","title","hostname","normalizedPath") if page.get(k) is not None},
            "pageReadiness": b.get("pageReadiness") or {},
            "actionCandidates": cands, "assertionTargets": asserts, "elements": elems}


def preprocess(site, brief, max_chars=20000):
    ss = _slim_site_summary(site); bs = _slim_brief(brief)
    combined = {"siteSummary": ss, "scenarioBrief": bs}
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= max_chars: return text
    bs["elements"] = [e for e in bs["elements"] if e.get("importance") != "low"]
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= max_chars: return text
    elems = sorted(bs["elements"], key=lambda e: 0 if e.get("importance")=="high" else 1)
    cands = sorted(bs["actionCandidates"], key=lambda c: 0 if c.get("importance")=="high" else 1)
    lo, hi = 0, max(len(elems), len(cands))
    while lo < hi:
        mid = (lo+hi+1)//2
        bs["elements"] = elems[:mid]; bs["actionCandidates"] = cands[:mid]
        if len(json.dumps(combined, ensure_ascii=False)) <= max_chars: lo = mid
        else: hi = mid - 1
    bs["elements"] = elems[:lo]; bs["actionCandidates"] = cands[:lo]
    return json.dumps(combined, ensure_ascii=False)


def build_prompt(combined_text):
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
        "━━━ assertionHints → matcher/signal 매핑 (모델이 이를 따를 것) ━━━\n"
        "후보의 assertionHints 가 \"visible_content_changed\" 면 → signal=\"domChanged\" + matcher=\"toBeVisible\" (또는 toContainText)\n"
        "  → 같은 페이지 안에서 컨텐츠가 바뀌는 CTA(탭/필터/캐러셀 등) 는 절대 urlChanged 쓰지 마라.\n"
        "후보의 assertionHints 가 \"url_changed\" 면 → signal=\"urlChanged\" + matcher=\"toContainURL\" (value는 path)\n"
        "후보의 assertionHints 가 \"modal_opened\" 면 → signal=\"elementVisible\" + matcher=\"toBeVisible\"\n"
        "후보의 assertionHints 가 \"tab_content_changed\" 면 → signal=\"domChanged\" + matcher=\"toContainText\"\n\n"
        "━━━ 시나리오 다양성 ━━━\n"
        "단순한 \"클릭 → urlChanged\" 패턴만 반복하지 말고:\n"
        "  · 폼 입력(fill)+검색(click)+결과검증(expect)\n"
        "  · CTA 클릭+컨텐츠 갱신(domChanged + toBeVisible)\n"
        "  · 캡처(capture, kind=text/url/value)+stored 비교\n"
        "  · scroll+toHaveScrollYLessThanOrEqual\n"
        "등을 섞어서 in-page 검증을 충분히 포함하라.\n\n"
        "━━━ 정확한 valid 예시 (필드명/구조 그대로 따라할 것) ━━━\n"
        "{\n"
        '  "suiteId": "GMARKET-HOMEPAGE-001",\n'
        '  "title": "...",\n'
        '  "description": "...",\n'
        '  "analysisContext": {"analysisJobId": "<from brief.jobId>", "finalUrl": "<from brief.page.url>", "pageTitle": "<from brief.page.title>"},\n'
        '  "environment": {"baseURL": "https://www.gmarket.co.kr", "locale": "ko-KR", "viewport": {"width": 1920, "height": 1080}},\n'
        '  "defaults": {"executionPolicy": {"stopOnFailure": false, "maxStepRetries": 1, "timeoutMs": 15000, "expectTimeoutMs": 5000, "captureOnFailure": true, "captureOnSuccess": false},\n'
        '               "safety": {"allowExternalNavigation": false, "allowFileUpload": false, "allowDestructiveAction": false, "allowSensitiveAuthAction": false}},\n'
        '  "scenarios": [\n'
        "    {\n"
        '      "scenarioId": "GMARKET-SMOKE-001",\n'
        '      "title": "메인 페이지 진입 후 로그인 버튼 가시화",\n'
        '      "priority": "P0", "tags": ["@smoke"], "data": {},\n'
        '      "preconditions": [{"stepId": "pre-1", "type": "goto", "name": "페이지 진입", "url": "/", "timeoutMs": 15000}],\n'
        '      "steps": [\n'
        '        {"stepId": "s1", "type": "waitFor", "name": "로그인 버튼 노출 대기",\n'
        '         "targetRef": {"nodeId": "node-59"}, "resolution": {"preferred": "analysisRef", "strict": false},\n'
        '         "waitFor": {"kind": "visible"}, "timeoutMs": 5000},\n'
        '        {"stepId": "s2", "type": "expect", "name": "로그인 가시 검증",\n'
        '         "assertion": {"matcher": "toBeVisible", "targetRef": {"nodeId": "node-59"}, "resolution": {"preferred": "analysisRef", "strict": false}},\n'
        '         "timeoutMs": 5000}\n'
        "      ]\n"
        "    },\n"
        "    {\n"
        '      "scenarioId": "GMARKET-SEARCH-002",\n'
        '      "title": "검색어 입력 후 결과 페이지 이동",\n'
        '      "priority": "P1", "tags": ["@e2e", "@search"], "data": {"keyword": "노트북"},\n'
        '      "preconditions": [{"stepId": "pre-1", "type": "goto", "name": "페이지 진입", "url": "/", "timeoutMs": 15000}],\n'
        '      "steps": [\n'
        '        {"stepId": "s1", "type": "fill", "name": "검색어 입력",\n'
        '         "targetRef": {"nodeId": "node-17"}, "resolution": {"preferred": "analysisRef", "strict": false},\n'
        '         "input": {"valueTemplate": "${data.keyword}"}, "timeoutMs": 5000},\n'
        '        {"stepId": "s2", "type": "click", "name": "검색 실행",\n'
        '         "targetRef": {"nodeId": "node-18"}, "resolution": {"preferred": "analysisRef", "strict": false},\n'
        '         "expectedSignals": [{"type": "urlChanged", "required": true}], "timeoutMs": 5000},\n'
        '        {"stepId": "s3", "type": "expect", "name": "검색 결과 URL 검증",\n'
        '         "assertion": {"matcher": "toContainURL", "value": "/search"}, "timeoutMs": 5000}\n'
        "      ]\n"
        "    },\n"
        "    {\n"
        '      "scenarioId": "GMARKET-CTA-003",\n'
        '      "title": "CTA 클릭 후 같은 페이지 내 콘텐츠 변경 검증",\n'
        '      "priority": "P1", "tags": ["@regression", "@cta"], "data": {},\n'
        '      "preconditions": [{"stepId": "pre-1", "type": "goto", "name": "페이지 진입", "url": "/", "timeoutMs": 15000}],\n'
        '      "steps": [\n'
        '        {"stepId": "s1", "type": "click", "name": "탭 CTA 클릭",\n'
        '         "targetRef": {"nodeId": "node-300"}, "resolution": {"preferred": "analysisRef", "strict": false},\n'
        '         "expectedSignals": [{"type": "domChanged", "required": true}], "timeoutMs": 5000},\n'
        '        {"stepId": "s2", "type": "expect", "name": "탭 콘텐츠 가시 검증",\n'
        '         "assertion": {"matcher": "toBeVisible", "targetRef": {"nodeId": "node-389"}, "resolution": {"preferred": "analysisRef", "strict": false}},\n'
        '         "timeoutMs": 5000}\n'
        "      ]\n"
        "    }\n"
        "  ]\n"
        "}\n\n"
        "━━━ 시나리오 1~5개. 화이트리스트 ━━━\n"
        "step type(12): goto|click|fill|press|select|check|uncheck|waitFor|scrollToElement|scroll|expect|capture\n"
        "matcher(13): toBeVisible|toBeHidden|toHaveText|toContainText|toHaveURL|toContainURL|toHaveValue|toHaveAttribute|toHaveCountGreaterThan|toSatisfyAny|textOrAriaStateChanged|toChangeFromStored|toHaveScrollYLessThanOrEqual\n"
        "capture.kind(10): text|innerText|textContent|value|attribute|aria|screenshot|visible|url|scrollY\n"
        "expectedSignals[].type(7): urlChanged|urlChangedOptional|domChanged|domChangedOptional|scrollChanged|networkRequest|elementVisible\n"
    )


_VALID_SIGNALS = {"urlChanged","urlChangedOptional","domChanged","domChangedOptional",
                  "scrollChanged","networkRequest","elementVisible"}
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

    # 9. capture step에 capture 객체 누락 → 기본 url
    if t == "capture" and "capture" not in step:
        step["capture"] = {"kind": "url", "saveAs": step.get("stepId", "captured_value")}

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


def normalize_qa_output(result: dict, brief: dict | None = None) -> dict:
    """모델 QA suite 전체를 contract 순응형으로 보정.
    brief가 주어지면 nodeId→text 룩업으로 텍스트 매처의 value를 채울 수 있다."""
    if not isinstance(result, dict): return result
    brief_lookup = _build_brief_lookup(brief or {})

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
    return result


def run_inference(tok, mdl, site, brief):
    import torch
    combined = preprocess(site, brief)
    prompt = tok.apply_chat_template([{"role":"user", "content": build_prompt(combined)}],
                                      tokenize=False, add_generation_prompt=True)
    inputs = tok(prompt, return_tensors="pt").to(mdl.device)
    t0 = time.time()
    with torch.no_grad():
        out = mdl.generate(**inputs, max_new_tokens=MAX_NEW_TOKENS, do_sample=False,
                            pad_token_id=tok.eos_token_id)
    raw = tok.decode(out[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True).strip()
    log(f"  inference {time.time()-t0:.1f}s, output {len(raw)} chars")
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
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

    try:
        result = run_inference(tok, mdl, payload["siteSummary"], payload["scenarioBrief"])
        result_obj = {"jobId": job_id, "filename": payload.get("filename"),
                      "status": "completed", "result": result, "ts": int(time.time())}
    except Exception as e:
        log(f"  inference exception: {e}")
        result_obj = {"jobId": job_id, "filename": payload.get("filename"),
                      "status": "failed", "error": f"{type(e).__name__}: {e}", "ts": int(time.time())}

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
