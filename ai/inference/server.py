"""
AutoQA 클라우드 추론 서버 (test_server.py를 GCE L4 VM용으로 변환).

변경점 (vs test/test_server.py):
1. CORS 허용 (브라우저 cross-origin 호출)
2. MODEL_DIR 환경변수화 (/opt/inference/model)
3. GCS_MODEL_URI 환경변수로 부팅 시 자동 다운로드 (없으면 스킵)
4. 0.0.0.0 바인딩 + 환경변수 PORT
5. 헬스체크 엔드포인트 추가

사용법:
  MODEL_DIR=/opt/inference/model PORT=8001 python server.py
"""

import json
import logging
import os
import re
import threading
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from queue import Queue
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger(__name__)

THIS_DIR        = Path(__file__).parent
MODEL_DIR       = Path(os.getenv("MODEL_DIR", str(THIS_DIR / "model")))
GCS_MODEL_URI   = os.getenv("GCS_MODEL_URI", "")  # 비어있으면 스킵
MAX_NEW_TOKENS  = int(os.getenv("MAX_NEW_TOKENS", "4096"))
MAX_INPUT_CHARS = int(os.getenv("MAX_INPUT_CHARS", "20000"))

_tokenizer = None
_model     = None


# ── 모델 다운로드 (GCS → 로컬 디스크) ───────────────────────────────────

def _download_model_if_needed() -> None:
    """GCS_MODEL_URI 가 지정되어 있고 MODEL_DIR 가 비어있으면 다운로드."""
    if not GCS_MODEL_URI:
        logger.info("[모델] GCS_MODEL_URI 미지정 → 다운로드 생략 (로컬 사용)")
        return
    if MODEL_DIR.exists() and any(MODEL_DIR.iterdir()):
        logger.info("[모델] %s 이미 존재 → 다운로드 생략", MODEL_DIR)
        return
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    logger.info("[모델] %s → %s 다운로드 시작", GCS_MODEL_URI, MODEL_DIR)
    import subprocess
    t0 = time.time()
    res = subprocess.run(
        ["gcloud", "storage", "cp", "-r", f"{GCS_MODEL_URI.rstrip('/')}/*", str(MODEL_DIR) + "/"],
        capture_output=True, text=True,
    )
    if res.returncode != 0:
        logger.error("[모델] 다운로드 실패: %s", res.stderr[-1000:])
        raise RuntimeError("Model download failed")
    logger.info("[모델] 다운로드 완료 (%.1fs)", time.time() - t0)


# ── 모델 로드 ──────────────────────────────────────────────────────────

def _load_model() -> None:
    global _tokenizer, _model

    logger.info("=" * 60)
    logger.info("[모델 로드] 시작 - %s", MODEL_DIR)

    _download_model_if_needed()

    if not MODEL_DIR.exists():
        raise FileNotFoundError(f"모델 디렉토리 없음: {MODEL_DIR}")

    import torch
    from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig
    logger.info("[패키지] torch=%s cuda=%s", torch.__version__, torch.cuda.is_available())

    logger.info("[1/2] 토크나이저 로드 중...")
    _tokenizer = AutoTokenizer.from_pretrained(str(MODEL_DIR))

    use_gpu = torch.cuda.is_available()
    if use_gpu:
        gpu_name = torch.cuda.get_device_name(0)
        vram_gb = torch.cuda.get_device_properties(0).total_memory / 1024 ** 3
        logger.info("[2/2] GPU=%s VRAM=%.1fGB", gpu_name, vram_gb)
        # L4 24GB라면 bf16 풀 로드 가능. VRAM < 18GB면 4-bit 양자화로 fallback.
        if vram_gb >= 20:
            logger.info("[2/2] bf16 풀 로드 (양자화 없음, 최고 품질)")
            load_kwargs = {
                "torch_dtype":       torch.bfloat16,
                "device_map":        {"": 0},
                "low_cpu_mem_usage": True,
            }
        else:
            logger.info("[2/2] VRAM < 20GB → 4-bit NF4 양자화 로드")
            bnb = BitsAndBytesConfig(
                load_in_4bit=True, bnb_4bit_quant_type="nf4",
                bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True,
            )
            load_kwargs = {"quantization_config": bnb, "device_map": {"": 0}, "low_cpu_mem_usage": True}
    else:
        logger.warning("[2/2] GPU 없음 → CPU 모드 (매우 느림)")
        load_kwargs = {"torch_dtype": torch.float32, "device_map": "cpu", "low_cpu_mem_usage": True}

    t0 = time.time()
    _model = AutoModelForCausalLM.from_pretrained(str(MODEL_DIR), **load_kwargs)
    _model.eval()
    logger.info("[2/2] 모델 로드 완료 (%.1fs)", time.time() - t0)
    if use_gpu:
        alloc = torch.cuda.memory_allocated(0) / 1024 ** 3
        logger.info("[2/2] VRAM 사용=%.2fGB", alloc)
    logger.info("[모델 로드] 완료 - 추론 준비됨")


# ── 전처리 ──────────────────────────────────────────────────────────────

def _slim_site_summary(summary: dict[str, Any]) -> dict[str, Any]:
    site = summary.get("site") or {}
    patterns_in = summary.get("functionalPatterns") or []
    pattern_keys_keep = (
        "patternId", "type", "subtype", "description",
        "scenarioHints", "assertionHints",
        "recommendedTestTypes", "recommendedScenarioCount",
        "scenarioPriority", "executionComplexity",
        "requiresAuth", "requiresDeferredInteraction",
        "directGenerationAllowed", "requiresPageBriefRecheck",
        "recommendedExpansionMode", "nextActionForGenerator",
        "confidenceTier",
    )
    slim_patterns = [
        {k: p[k] for k in pattern_keys_keep if k in p}
        for p in patterns_in if isinstance(p, dict)
    ]
    page_groups = [
        {k: g.get(k) for k in ("group", "count") if g.get(k) is not None}
        for g in (summary.get("pageGroups") or []) if isinstance(g, dict)
    ]
    return {
        "site": {k: site.get(k) for k in ("name", "rootHost") if site.get(k) is not None},
        "pageGroups": page_groups,
        "functionalPatterns": slim_patterns,
        "scenarioClusters": summary.get("scenarioClusters") or {},
        "assertionVocabulary": summary.get("assertionVocabulary") or [],
        "executionNotes": summary.get("executionNotes") or {},
    }


def _slim_scenario_brief(brief: dict[str, Any]) -> dict[str, Any]:
    page = brief.get("page") or {}
    cands_in = brief.get("actionCandidates") or []
    asserts_in = brief.get("assertionTargets") or []
    elems_in = brief.get("elements") or []

    cand_keys = (
        "nodeId", "category", "purpose", "importance",
        "interactionModel", "scenarioHints", "assertionHints",
        "text", "group", "targetUrl",
    )
    slim_cands = [
        {k: c[k] for k in cand_keys if c.get(k) not in (None, "")}
        for c in cands_in if isinstance(c, dict) and c.get("autoScenarioEligible") is True
    ]
    assert_keys = ("nodeId", "category", "tag", "text", "importance")
    slim_asserts = [
        {k: a[k] for k in assert_keys if a.get(k) not in (None, "")}
        for a in asserts_in if isinstance(a, dict)
    ]
    elem_keys = ("nodeId", "category", "importance", "text", "purpose")
    slim_elems = [
        {k: e[k] for k in elem_keys if e.get(k) not in (None, "")}
        for e in elems_in if isinstance(e, dict)
    ]
    return {
        "jobId": brief.get("jobId"),
        "page": {k: page.get(k) for k in ("url", "title", "hostname", "normalizedPath") if page.get(k) is not None},
        "pageReadiness": brief.get("pageReadiness") or {},
        "actionCandidates": slim_cands,
        "assertionTargets": slim_asserts,
        "elements": slim_elems,
    }


def preprocess(site_summary: dict[str, Any], scenario_brief: dict[str, Any]) -> str:
    summary_slim = _slim_site_summary(site_summary)
    brief_slim   = _slim_scenario_brief(scenario_brief)
    combined = {"siteSummary": summary_slim, "scenarioBrief": brief_slim}
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= MAX_INPUT_CHARS:
        return text
    # 1차 트림: importance=low elements 제거
    elems = brief_slim.get("elements") or []
    brief_slim["elements"] = [e for e in elems if e.get("importance") != "low"]
    text = json.dumps(combined, ensure_ascii=False)
    if len(text) <= MAX_INPUT_CHARS:
        return text
    # 2차 트림: bsearch로 elements/candidates 잘라내기
    elems = brief_slim["elements"]
    elems.sort(key=lambda e: 0 if e.get("importance") == "high" else 1)
    cands = brief_slim["actionCandidates"]
    cands.sort(key=lambda c: 0 if c.get("importance") == "high" else 1)
    lo, hi = 0, max(len(elems), len(cands))
    while lo < hi:
        mid = (lo + hi + 1) // 2
        brief_slim["elements"] = elems[:mid]
        brief_slim["actionCandidates"] = cands[:mid]
        if len(json.dumps(combined, ensure_ascii=False)) <= MAX_INPUT_CHARS:
            lo = mid
        else:
            hi = mid - 1
    brief_slim["elements"] = elems[:lo]
    brief_slim["actionCandidates"] = cands[:lo]
    return json.dumps(combined, ensure_ascii=False)


# ── 프롬프트 ────────────────────────────────────────────────────────────

def _build_qa_prompt(combined_text: str) -> str:
    return (
        "다음은 웹사이트 분석 결과 두 가지를 결합한 JSON이다.\n"
        "  · siteSummary   - 서비스 전체 요약\n"
        "  · scenarioBrief - 이번 시나리오를 생성할 단일 페이지 (actionCandidates, assertionTargets, elements)\n"
        "이 두 입력을 종합하여 QA Execution Contract 규칙에 맞는 QA 시나리오 스위트 JSON을 생성하라.\n"
        "JSON 외 다른 텍스트(설명, 마크다운, 코드블록)는 절대 출력하지 마라.\n\n"
        f"{combined_text}\n\n"
        "출력은 다음 키만 포함:\n"
        "{ suiteId, title, description, analysisContext, environment, defaults, scenarios[] }\n"
        "- analysisContext = { analysisJobId: scenarioBrief.jobId, finalUrl: scenarioBrief.page.url, pageTitle: scenarioBrief.page.title }\n"
        "- environment = { baseURL: scenarioBrief.page.url 의 origin, locale: \"ko-KR\", viewport: {width:1920,height:1080} }\n"
        "- suiteId = \"DOMAIN-PURPOSE-NNN\"\n"
        "- defaults.executionPolicy = { stopOnFailure:false, maxStepRetries:1, timeoutMs:15000, expectTimeoutMs:5000, captureOnFailure:true, captureOnSuccess:false }\n"
        "- defaults.safety = { allowExternalNavigation:false, allowFileUpload:false, allowDestructiveAction:false, allowSensitiveAuthAction:false }\n"
        "- 각 scenario: { scenarioId, title, priority:\"P0|P1|P2|P3\", tags:[], data:{}, preconditions:[goto], steps:[] }\n"
        "- step type 12종: goto|click|fill|press|select|check|uncheck|waitFor|scrollToElement|scroll|expect|capture\n"
        "- matcher 13종: toBeVisible|toBeHidden|toHaveText|toContainText|toHaveURL|toContainURL|toHaveValue|toHaveAttribute|toHaveCountGreaterThan|toSatisfyAny|textOrAriaStateChanged|toChangeFromStored|toHaveScrollYLessThanOrEqual\n"
        "- capture.kind 10종: text|innerText|textContent|value|attribute|aria|screenshot|visible|url|scrollY\n"
        "- expectedSignal 7종: urlChanged|urlChangedOptional|domChanged|domChangedOptional|scrollChanged|networkRequest|elementVisible\n"
        "- targetRef = { \"nodeId\": \"node-XX\" } 객체로. nodeId는 scenarioBrief 안에서만 선택. 절대 새로 만들지 마라.\n"
        "- 시나리오 1~5개. P0 smoke 1개 필수. 다양한 사용자 의도(검색·로그인·내비·CTA·모달 등)를 다룸.\n"
    )


# ── 추론 ────────────────────────────────────────────────────────────────

def _run_inference(site_summary, scenario_brief, progress_cb=None):
    from threading import Thread
    from transformers import TextIteratorStreamer

    combined_text = preprocess(site_summary, scenario_brief)
    user_content = _build_qa_prompt(combined_text)
    messages = [{"role": "user", "content": user_content}]
    prompt = _tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = _tokenizer(prompt, return_tensors="pt").to(_model.device)

    streamer = TextIteratorStreamer(_tokenizer, skip_special_tokens=True, skip_prompt=True)
    gen_kwargs = dict(
        **inputs,
        max_new_tokens=MAX_NEW_TOKENS,
        do_sample=False,
        pad_token_id=_tokenizer.eos_token_id,
        streamer=streamer,
    )
    t0 = time.time()
    Thread(target=_model.generate, kwargs=gen_kwargs).start()

    raw = ""
    chunks = 0
    last_log = time.time()
    for chunk in streamer:
        raw += chunk
        chunks += 1
        now = time.time()
        if progress_cb:
            try: progress_cb(chunks, len(raw), now - t0)
            except Exception: pass
        if now - last_log >= 5.0:
            logger.info("[추론] chunks=%d chars=%d elapsed=%.1fs", chunks, len(raw), now - t0)
            last_log = now

    elapsed = time.time() - t0
    logger.info("[추론] 완료 elapsed=%.1fs chars=%d", elapsed, len(raw))

    import torch
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    raw = raw.strip()
    if "```" in raw:
        m = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw)
        if m:
            raw = m.group(1).strip()
    try:
        return json.loads(raw)
    except json.JSONDecodeError as e:
        logger.warning("[추론] JSON 파싱 실패 line=%s col=%s", e.lineno, e.colno)
        return {"raw_output": raw, "parse_error": True}


# ── Job 큐 ──────────────────────────────────────────────────────────────

class Job:
    def __init__(self, filename, site_summary, scenario_brief, site_summary_filename):
        self.id = uuid.uuid4().hex[:8]
        self.filename = filename
        self.site_summary_filename = site_summary_filename
        self.site_summary = site_summary
        self.scenario_brief = scenario_brief
        self.status = "queued"
        self.result = None
        self.error = None
        self.created_at = datetime.now().isoformat(timespec="seconds")
        self.started_at = None
        self.finished_at = None
        self.progress_chunks = 0
        self.progress_chars = 0
        self.progress_elapsed = 0.0

    def to_summary(self):
        return {
            "id": self.id,
            "filename": self.filename,
            "siteSummaryFilename": self.site_summary_filename,
            "status": self.status,
            "createdAt": self.created_at,
            "startedAt": self.started_at,
            "finishedAt": self.finished_at,
            "progress": {
                "chunks": self.progress_chunks,
                "chars": self.progress_chars,
                "elapsed": round(self.progress_elapsed, 1),
            },
            "hasResult": self.result is not None,
            "error": self.error,
        }


_jobs: dict[str, Job] = {}
_job_order: list[str] = []
_jobs_lock = threading.Lock()
_job_queue: "Queue[str]" = Queue()


def _worker_loop():
    while True:
        job_id = _job_queue.get()
        if job_id is None: break
        with _jobs_lock:
            job = _jobs.get(job_id)
        if job is None: continue
        job.status = "running"
        job.started_at = datetime.now().isoformat(timespec="seconds")

        def _progress(chunks, chars, elapsed):
            job.progress_chunks = chunks
            job.progress_chars = chars
            job.progress_elapsed = elapsed

        try:
            job.result = _run_inference(job.site_summary, job.scenario_brief, progress_cb=_progress)
            job.status = "completed"
        except Exception as e:
            logger.exception("[Worker] job %s 실패", job.id)
            job.error = f"{type(e).__name__}: {e}"
            job.status = "failed"
        finally:
            job.finished_at = datetime.now().isoformat(timespec="seconds")


# ── FastAPI ────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    _load_model()
    threading.Thread(target=_worker_loop, daemon=True, name="qa-worker").start()
    yield
    _job_queue.put(None)


app = FastAPI(title="AutoQA Inference Server", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=False,
)


@app.get("/")
def index():
    p = THIS_DIR / "index.html"
    if p.exists():
        return FileResponse(p)
    return PlainTextResponse("AutoQA inference server. POST /jobs with site_summary + scenario_briefs.")


@app.get("/health")
def health():
    return {"status": "ok", "model_loaded": _model is not None, "tokenizer_loaded": _tokenizer is not None}


@app.post("/jobs")
async def create_jobs(
    site_summary: UploadFile = File(...),
    scenario_briefs: list[UploadFile] = File(...),
):
    if _model is None or _tokenizer is None:
        raise HTTPException(status_code=503, detail="모델 로드 안 됨")

    sum_fname = site_summary.filename or "site-summary.json"
    if not sum_fname.endswith(".json"):
        raise HTTPException(status_code=400, detail="site-summary는 JSON 파일이어야 합니다.")
    try:
        summary_data = json.loads((await site_summary.read()).decode("utf-8"))
        if not isinstance(summary_data, dict):
            raise ValueError("객체여야 함")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"site-summary 파싱 실패: {e}")

    created, errors = [], []
    for file in scenario_briefs:
        fname = file.filename or "unknown.json"
        if not fname.endswith(".json"):
            errors.append({"filename": fname, "error": "JSON 파일만 허용"})
            continue
        try:
            brief_data = json.loads((await file.read()).decode("utf-8"))
            if not isinstance(brief_data, dict):
                raise ValueError("객체여야 함")
        except Exception as e:
            errors.append({"filename": fname, "error": str(e)})
            continue
        job = Job(fname, summary_data, brief_data, sum_fname)
        with _jobs_lock:
            _jobs[job.id] = job
            _job_order.append(job.id)
        _job_queue.put(job.id)
        created.append(job.to_summary())
    return JSONResponse(content={"created": created, "errors": errors})


@app.get("/jobs")
def list_jobs():
    with _jobs_lock:
        items = [_jobs[jid].to_summary() for jid in reversed(_job_order) if jid in _jobs]
    return JSONResponse(content={"jobs": items})


@app.get("/jobs/{job_id}/result")
def get_job_result(job_id: str):
    with _jobs_lock:
        job = _jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.status != "completed" or job.result is None:
        raise HTTPException(status_code=409, detail=f"status={job.status}")
    return JSONResponse(content=job.result)


if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PORT", "8001"))
    logger.info("AutoQA inference server starting on 0.0.0.0:%d", port)
    uvicorn.run(app, host="0.0.0.0", port=port, log_level="info", access_log=False)
