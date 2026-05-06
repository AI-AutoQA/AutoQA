"""로컬 프록시 — 브라우저(또는 file://) ↔ Vertex Worker 사이의 어댑터.

브라우저는 이 프록시(localhost:8001)에 업로드.
프록시는:
  1) 입력 JSON을 GCS queue에 업로드
  2) GCS results 폴링하여 워커가 끝낸 작업 감지
  3) 브라우저에 진행 상황 노출 (/jobs, /jobs/{id}/result)

GPU 0, gcloud auth만 필요. Vertex worker는 별도로 start_worker.sh 로 띄워둘 것.
"""
import json, logging, os, shutil, subprocess, sys, threading, time, uuid
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path

# Windows: uvicorn 0.35 + ProactorEventLoop 조합이 WinError 10014 (잘못된 포인터)
# 를 던지며 startup 직후 죽는 문제 해결. SelectorEventLoop 로 강제.
if sys.platform == "win32":
    import asyncio
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S")
logger = logging.getLogger(__name__)

THIS_DIR = Path(__file__).parent

# ai/.env 를 자동 로드 (python-dotenv 가 있으면)
try:
    from dotenv import load_dotenv
    load_dotenv(THIS_DIR.parent / ".env")
except ImportError:
    pass

BUCKET = os.getenv("GCS_BUCKET") or os.getenv("BUCKET")
if not BUCKET:
    sys.exit("ERROR: GCS_BUCKET 환경변수가 필요합니다. ai/.env 파일을 확인하세요 (.env.example 참고).")
QUEUE_PREFIX = f"gs://{BUCKET}/inference/queue/"
RESULT_PREFIX = f"gs://{BUCKET}/inference/results/"
WORKER_STATUS = f"gs://{BUCKET}/inference/worker_status.json"
POLL_SEC = float(os.getenv("PROXY_POLL_SEC", "3"))


# Windows에선 gcloud가 .cmd 라 PATHEXT 해석을 위해 shutil.which 로 절대경로를 잡는다.
_GCLOUD = shutil.which("gcloud") or shutil.which("gcloud.cmd") or "gcloud"


def gcs(*args, capture=False, timeout=15):
    """gcloud storage 호출. timeout 으로 좀비 방지."""
    try:
        return subprocess.run([_GCLOUD, "storage", *args],
                              capture_output=capture, text=True, check=False,
                              timeout=timeout)
    except subprocess.TimeoutExpired:
        # timeout 시 returncode != 0 인 가짜 결과 반환 (호출자가 None/빈셋 처리)
        class _Timeout:
            returncode = 124
            stdout = ""
            stderr = f"gcloud timed out after {timeout}s"
        return _Timeout()


def gcs_upload_str(data: str, gcs_uri: str) -> bool:
    import tempfile
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
        f.write(data); path = f.name
    res = gcs("cp", path, gcs_uri)
    os.unlink(path)
    return res.returncode == 0


def gcs_download_str(gcs_uri: str) -> str | None:
    """Silent download — 정기 폴링용이라 파일 부재(워커 미동작)는 정상이므로 stderr 묻음.
    Windows에서 gcloud가 dest 파일을 임의로 삭제/이동할 수 있어 unlink 는 best-effort."""
    import tempfile
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".json")
    tmp.close()
    try:
        res = gcs("cp", gcs_uri, tmp.name, capture=True)
        if res.returncode != 0 or not Path(tmp.name).exists():
            return None
        return Path(tmp.name).read_text(encoding="utf-8")
    except Exception:
        return None
    finally:
        try: os.unlink(tmp.name)
        except (FileNotFoundError, PermissionError): pass


def list_results():
    res = gcs("ls", RESULT_PREFIX, capture=True)
    if res.returncode != 0: return set()
    return {Path(l.strip()).stem for l in res.stdout.splitlines() if l.strip().endswith(".json")}


def list_queue():
    res = gcs("ls", QUEUE_PREFIX, capture=True)
    if res.returncode != 0: return set()
    return {Path(l.strip()).stem for l in res.stdout.splitlines() if l.strip().endswith(".json")}


def get_worker_status() -> dict:
    data = gcs_download_str(WORKER_STATUS)
    if data is None:
        return {"state": "unknown"}
    try:
        return json.loads(data)
    except Exception:
        return {"state": "unknown"}


# ── 로컬 작업 상태 ─────────────────────────────────────────────────────

class Job:
    __slots__ = ("id", "filename", "status", "created_at", "queued_at",
                 "started_at", "finished_at", "result", "error",
                 "inference_started_at", "inference_finished_at", "inference_duration_sec")
    def __init__(self, jid, fname):
        self.id = jid; self.filename = fname
        self.status = "queued"
        self.created_at = datetime.now().isoformat(timespec="seconds")
        self.queued_at = self.created_at
        self.started_at = None; self.finished_at = None
        self.result = None; self.error = None
        # 워커가 보내주는 실제 generate 시작/종료/소요시간 (큐 대기 / 모델 로드 제외)
        self.inference_started_at = None
        self.inference_finished_at = None
        self.inference_duration_sec = None

    def to_summary(self):
        return {
            "id": self.id, "filename": self.filename, "status": self.status,
            "createdAt": self.created_at, "queuedAt": self.queued_at,
            "startedAt": self.started_at, "finishedAt": self.finished_at,
            "inferenceStartedAt": self.inference_started_at,
            "inferenceFinishedAt": self.inference_finished_at,
            "inferenceDurationSec": self.inference_duration_sec,
            "hasResult": self.result is not None, "error": self.error,
            "progress": {"chunks": 0, "chars": 0, "elapsed": 0},
        }


_jobs: dict[str, Job] = {}
_job_order: list[str] = []
_jobs_lock = threading.Lock()
_stop_event = threading.Event()  # poller 종료 신호

# ── 워커 자동 부팅 ──────────────────────────────────────────────────────
# 워커가 stopped/unknown 일 때 /jobs 호출이 들어오면 start_worker.sh 를 자동 트리거.
# 중복 제출 방지를 위해:
#   1) Vertex API 로 active worker job 직접 조회 — proxy 재시작/status 파일 stale 에 견고
#   2) 추가로 메모리 cool-down (동시 요청 처리 시 race 방지)
_worker_start_lock = threading.Lock()
_worker_last_triggered_at: float = 0.0  # epoch sec
WORKER_TRIGGER_COOLDOWN_SEC = float(os.getenv("WORKER_TRIGGER_COOLDOWN_SEC", "60"))
WORKER_AUTO_START = os.getenv("WORKER_AUTO_START", "1") not in ("0", "false", "False", "")
_START_WORKER_SH = THIS_DIR / "start_worker.sh"
_GCP_REGION = os.getenv("GCP_REGION", "")
_VERTEX_JOB_DISPLAY_PREFIX = "qa-inference-worker-"  # start_worker.sh 가 사용하는 display-name 접두사


def _count_active_worker_jobs() -> int | None:
    """
    Vertex API 로 active 한 worker custom job 개수를 반환.

    살아있다고 보는 상태: JOB_STATE_PENDING, JOB_STATE_QUEUED, JOB_STATE_RUNNING.
    None 반환 시 조회 실패 — 호출자는 안전하게 status 파일만 신뢰.
    """
    if not _GCP_REGION:
        return None
    try:
        res = subprocess.run(
            [_GCLOUD, "ai", "custom-jobs", "list",
             f"--region={_GCP_REGION}",
             "--filter=(state=JOB_STATE_PENDING OR state=JOB_STATE_QUEUED OR state=JOB_STATE_RUNNING)"
             f" AND displayName:{_VERTEX_JOB_DISPLAY_PREFIX}*",
             "--format=value(name)"],
            capture_output=True, text=True, timeout=30,
            encoding="utf-8", errors="replace",
        )
        if res.returncode != 0:
            logger.warning("Vertex jobs 조회 실패 (rc=%d): %s", res.returncode, (res.stderr or "")[-200:])
            return None
        names = [l for l in res.stdout.splitlines() if l.strip()]
        return len(names)
    except subprocess.TimeoutExpired:
        logger.warning("Vertex jobs 조회 타임아웃")
        return None
    except Exception as e:
        logger.warning("Vertex jobs 조회 예외: %s", e)
        return None


def _spawn_worker_async() -> None:
    """별도 스레드에서 start_worker.sh 를 실행한다 (HTTP 응답을 막지 않도록)."""
    def _run():
        bash = shutil.which("bash") or "bash"
        try:
            logger.info("start_worker.sh 실행 — Vertex Custom Job 제출 중...")
            res = subprocess.run(
                [bash, str(_START_WORKER_SH)],
                cwd=str(_START_WORKER_SH.parent),
                capture_output=True, text=True, timeout=180,
                encoding="utf-8", errors="replace",
            )
            if res.returncode == 0:
                logger.info("워커 제출 성공:\n%s", res.stdout.strip().splitlines()[-1] if res.stdout else "")
            else:
                logger.error("워커 제출 실패 (rc=%d): %s", res.returncode, (res.stderr or res.stdout)[-400:])
        except Exception as e:
            logger.exception("워커 제출 예외: %s", e)
    threading.Thread(target=_run, daemon=True, name="worker-starter").start()


_WORKER_STATUS_FRESH_SEC = float(os.getenv("WORKER_STATUS_FRESH_SEC", "180"))  # 3분 이상 갱신 없으면 stale


def ensure_worker_running() -> str:
    """
    워커 상태 확인 후 필요 시 start_worker.sh 트리거.

    체크 순서:
      1) status 파일이 살아있는 상태 + ts 신선함 → already_up (빠른 경로)
      2) Vertex API 로 active worker job 조회 — 1개 이상이면 already_up_vertex
         (status가 stale 한 idle 이어도 Vertex가 진실. cancel/crash 후 status 파일이 남아있는 문제 해결)
      3) 메모리 cool-down 검사
      4) start_worker.sh 트리거

    Returns:
        "already_up" | "already_up_vertex" | "triggered" | "cooldown" |
        "disabled" | "missing_script"
    """
    if not WORKER_AUTO_START:
        return "disabled"

    ws = get_worker_status()
    state = ws.get("state", "unknown")
    ts = ws.get("ts")
    fresh = isinstance(ts, (int, float)) and (time.time() - ts) < _WORKER_STATUS_FRESH_SEC
    alive_states = ("idle", "running", "loading_model", "starting", "downloading_model")

    # 빠른 경로: 상태가 살아있고 ts 도 신선해야만 신뢰
    if state in alive_states and fresh:
        return "already_up"

    if state in alive_states and not fresh:
        age = int(time.time() - ts) if isinstance(ts, (int, float)) else -1
        logger.info("worker_status 가 stale (state=%s, age=%ds) — Vertex API로 재확인", state, age)

    # Vertex API 로 active job 직접 확인
    active = _count_active_worker_jobs()
    if active is not None and active > 0:
        logger.info("Vertex 에 active worker job %d 개 존재 — 트리거 스킵", active)
        return "already_up_vertex"

    with _worker_start_lock:
        global _worker_last_triggered_at
        now = time.time()
        if now - _worker_last_triggered_at < WORKER_TRIGGER_COOLDOWN_SEC:
            remaining = int(WORKER_TRIGGER_COOLDOWN_SEC - (now - _worker_last_triggered_at))
            logger.info("워커 트리거 cool-down 중 (남은 %ds) — 스킵", remaining)
            return "cooldown"
        _worker_last_triggered_at = now

    if not _START_WORKER_SH.exists():
        logger.error("start_worker.sh 가 없음: %s", _START_WORKER_SH)
        return "missing_script"

    _spawn_worker_async()
    return "triggered"


# ── 백그라운드 폴러: 결과/큐 상태 동기화 ──

def _poll_loop():
    """GCS의 큐+결과 상태로 _jobs 의 status 업데이트."""
    logger.info("poller started, interval=%.1fs", POLL_SEC)
    last_worker_state = None
    while not _stop_event.is_set():
        try:
            queued = list_queue()
            done = list_results()
            with _jobs_lock:
                for jid, job in _jobs.items():
                    if job.status in ("completed", "failed"): continue
                    if jid in done:
                        # 결과 받아옴
                        data = gcs_download_str(RESULT_PREFIX + f"{jid}.json")
                        if data:
                            try:
                                obj = json.loads(data)
                                if obj.get("status") == "failed":
                                    job.status = "failed"
                                    job.error = obj.get("error")
                                else:
                                    job.status = "completed"
                                    job.result = obj.get("result")
                                job.finished_at = datetime.now().isoformat(timespec="seconds")
                                if job.started_at is None:
                                    job.started_at = job.finished_at
                                # 워커가 기록한 실제 추론 timestamp / 소요시간 추출
                                ist = obj.get("inferenceStartedAt")
                                ifn = obj.get("inferenceFinishedAt")
                                idur = obj.get("inferenceDurationSec")
                                if isinstance(ist, (int, float)):
                                    job.inference_started_at = datetime.fromtimestamp(ist).isoformat(timespec="seconds")
                                if isinstance(ifn, (int, float)):
                                    job.inference_finished_at = datetime.fromtimestamp(ifn).isoformat(timespec="seconds")
                                if isinstance(idur, (int, float)):
                                    job.inference_duration_sec = idur
                            except Exception as e:
                                logger.warning("result parse failed for %s: %s", jid, e)
                    elif jid not in queued:
                        # 큐에서 사라졌는데 결과도 없으면 워커가 처리 중
                        if job.status == "queued":
                            job.status = "running"
                            job.started_at = datetime.now().isoformat(timespec="seconds")
            ws = get_worker_status()
            if ws.get("state") != last_worker_state:
                logger.info("worker_status: %s", ws)
                last_worker_state = ws.get("state")
        except Exception as e:
            logger.exception("poll error: %s", e)
        # sleep 도 stop_event 로 깨울 수 있게 wait 사용 (Ctrl+C 즉시 반응)
        if _stop_event.wait(POLL_SEC):
            break
    logger.info("poller stopped")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # gcloud 사용 가능한지 확인
    res = gcs("ls", f"gs://{BUCKET}/", capture=True)
    if res.returncode != 0:
        logger.error("gcloud storage 인증 실패. `gcloud auth login` 후 재시작.\n%s", res.stderr[-500:])
    threading.Thread(target=_poll_loop, daemon=True, name="proxy-poller").start()
    yield
    # shutdown: poller 즉시 종료
    _stop_event.set()


app = FastAPI(title="AutoQA Vertex Proxy", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"],
                   allow_headers=["*"], allow_credentials=False)


@app.get("/")
def index():
    p = THIS_DIR / "index.html"
    if p.exists(): return FileResponse(p)
    return PlainTextResponse("AutoQA proxy. POST /jobs.")


@app.get("/health")
def health():
    ws = get_worker_status()
    return {"status": "ok", "worker": ws,
            "model_loaded": ws.get("state") in ("idle", "running"),
            "bucket": BUCKET}


@app.post("/jobs")
async def create_jobs(
    site_summary: UploadFile = File(...),
    scenario_briefs: list[UploadFile] = File(...),
):
    sum_fname = site_summary.filename or "site-summary.json"
    if not sum_fname.endswith(".json"):
        raise HTTPException(400, "site-summary는 JSON 이어야 합니다.")
    try:
        summary_data = json.loads((await site_summary.read()).decode("utf-8"))
        if not isinstance(summary_data, dict): raise ValueError("객체여야 함")
    except Exception as e:
        raise HTTPException(400, f"site-summary 파싱 실패: {e}")

    created, errors = [], []
    for f in scenario_briefs:
        fname = f.filename or "unknown.json"
        if not fname.endswith(".json"):
            errors.append({"filename": fname, "error": "JSON 파일만 허용"}); continue
        try:
            brief_data = json.loads((await f.read()).decode("utf-8"))
            if not isinstance(brief_data, dict): raise ValueError("객체여야 함")
        except Exception as e:
            errors.append({"filename": fname, "error": str(e)}); continue

        jid = uuid.uuid4().hex[:8]
        payload = {"jobId": jid, "siteSummary": summary_data,
                   "scenarioBrief": brief_data, "filename": fname}
        if not gcs_upload_str(json.dumps(payload, ensure_ascii=False), QUEUE_PREFIX + f"{jid}.json"):
            errors.append({"filename": fname, "error": "GCS 업로드 실패"}); continue

        job = Job(jid, fname)
        with _jobs_lock:
            _jobs[jid] = job; _job_order.append(jid)
        logger.info("queued job %s file=%s", jid, fname)
        created.append(job.to_summary())

    # 큐에 작업이 1개라도 들어갔으면 워커 자동 부팅 시도
    worker_action = "skipped"
    if created:
        worker_action = ensure_worker_running()
        logger.info("worker auto-start: %s", worker_action)

    return JSONResponse(content={"created": created, "errors": errors,
                                 "worker": worker_action})


@app.get("/jobs")
def list_jobs():
    with _jobs_lock:
        items = [_jobs[jid].to_summary() for jid in reversed(_job_order) if jid in _jobs]
    return JSONResponse(content={"jobs": items})


@app.get("/jobs/{job_id}/result")
def get_result(job_id: str):
    with _jobs_lock:
        job = _jobs.get(job_id)
    if job is None: raise HTTPException(404, "Job not found")
    if job.status != "completed" or job.result is None:
        raise HTTPException(409, f"status={job.status}")
    return JSONResponse(content=job.result)


if __name__ == "__main__":
    import uvicorn
    # PROXY_PORT 우선 (없으면 8001 고정). .env 의 PORT 변수와 충돌 방지.
    port = int(os.getenv("PROXY_PORT", "8001"))
    logger.info("AutoQA proxy on http://localhost:%d  (bucket=%s)", port, BUCKET)
    uvicorn.run(
        app, host="127.0.0.1", port=port, log_level="info", access_log=False,
        # Ctrl+C 후 무한 대기 방지: 2초 안에 강제 종료
        timeout_graceful_shutdown=2,
    )
