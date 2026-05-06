# AutoQA 추론 (브라우저 ↔ 로컬 프록시 ↔ Vertex 워커)

> **모델:** `qwen3-stage-a-v1` (Qwen3-8B base + LoRA r=32 a=64 stage A merged)
> - `outputs/qwen3-stage-a-v1/merged_model/` (16GB) 로 GCS 업로드 후 워커가 그대로 사용
> - ChatML(`<|im_start|>...`) 포맷 + `enable_thinking=False` + 출력 `<think>...</think>` strip
> - bf16 풀 로드 (≥20GB VRAM) / 4-bit NF4 fallback. vLLM 미사용 (HF Transformers 경로).

## 아키텍처

```
[브라우저: index.html]
   ↓ HTTP multipart upload (localhost:8001)
[로컬 Python 프록시 (proxy.py)]   ← gcloud auth만 필요, GPU 불필요
   ↓ GCS 업로드 (jobs/{id}/input.json)
[GCS queue: gs://...inference/queue/]
   ↑ 5초마다 폴링
[Vertex Custom Job 워커 (worker.py)]   ← A100 FLEX_START, 무료 tier 통과
   ↓ 추론 결과 GCS 업로드
[GCS results: gs://...inference/results/]
   ↑ 3초마다 폴링
[로컬 프록시 → 브라우저로 전달]
```

**핵심:** 워커는 Vertex Custom Job (FLEX_START) 한 번 띄우면 **메모리에 모델 유지**한 채 큐를 폴링.
요청당 ~30초 추론. **30분 동안 새 요청 없으면 자동 종료**해서 비용 0.

---

## 실행 절차

### 1) 워커 시작 (Vertex 쪽)

```bash
bash inference/start_worker.sh
```

- worker.py를 GCS에 업로드 + Vertex Custom Job 제출
- 큐 대기: 0~30분 (FLEX_START)
- 큐 통과 후 모델 다운로드+로드: 5~10분
- 이후 추론 요청 처리 가능 (요청당 ~30초)

상태 확인 (start_worker.sh가 출력해주는 명령):
```bash
gcloud ai custom-jobs describe <JOB> --region=us-central1 --format='value(state)'
```

### 2) 로컬 프록시 시작 (브라우저 쪽)

```bash
pip install fastapi uvicorn python-multipart
python inference/proxy.py
```

→ `http://localhost:8001` 에서 동작.

### 3) 브라우저에서 사용

`inference/index.html` 을 브라우저에서 열기 (file:// 직접 열어도 됨).

서버 URL 칸에 `http://localhost:8001` 입력 → site-summary.json 1개 + scenario-brief.json 여러 개 업로드 → 각 brief가 별도 작업으로 큐에 들어가서 처리됨. 진행 상황은 자동으로 갱신됨 (2초마다).

상태 표시:
- `대기 중` (queued) → GCS 큐에 업로드됨, 워커 처리 대기
- `진행 중` (running) → 워커가 가져가서 추론 중
- `완료` (completed) → 결과 다운로드 가능
- `실패` (failed) → 에러 메시지 표시

서버 URL 옆 점 색상:
- 🟢 녹색: 워커 idle 또는 running (즉시 처리 가능)
- 🔴 빨강: 워커 미동작 또는 모델 미로드

### 4) 작업 완료 후

워커는 30분 idle 자동 종료. 즉시 종료하려면:
```bash
bash inference/stop_worker.sh
```

---

## 시간 예상

| 시점 | 소요 |
|---|---|
| 워커 첫 시작 (콜드스타트) | 5~40분 (큐 대기 0-30분 + 모델 로드 5-10분) |
| 워커 동작 중인 상태에서 추론 1건 | **~30초** (입력 GCS 업로드 + 워커 폴링 5초 + 추론 25초 + 결과 다운로드) |
| 추론 N건 동시 등록 | 워커가 1건씩 순차 처리, 즉 N × 30초 |
| 30분 idle 후 새 요청 | 다시 5~40분 콜드스타트 |

---

## 비용

- 워커 동작 중 A100 FLEX_START: ~$1.83/시간
- 30분 idle 자동 종료 → 새 요청 없으면 추가 비용 0
- GCS 저장: queue/results 작아서 무시 가능
- 로컬 프록시: $0

평균 사용 패턴 (하루 30분 워커 켜고 5건 추론): **~$0.92/일**

---

## 파일

| 파일 | 위치 | 역할 |
|---|---|---|
| `worker.py` | GCS + 로컬 | Vertex 워커 본체. 모델 로드 + 큐 폴링 + 추론 |
| `proxy.py` | 로컬 | FastAPI 프록시 (브라우저 ↔ GCS) |
| `index.html` | 로컬 | 브라우저 UI (서버 URL = http://localhost:8001) |
| `vertex_worker_job.yaml` | 로컬 | Vertex Custom Job 명세 |
| `start_worker.sh` / `stop_worker.sh` | 로컬 | 워커 제어 |

GCS 경로:
- `gs://$GCS_BUCKET/outputs/qwen3-stage-a-v1/merged_model/` — 모델 가중치 (16GB, 사전 업로드 필요)
- `gs://$GCS_BUCKET/inference/worker.py` — 워커 코드 (start_worker.sh 가 자동 업로드)
- `gs://$GCS_BUCKET/inference/queue/{jobId}.json` — 추론 입력 큐
- `gs://$GCS_BUCKET/inference/results/{jobId}.json` — 추론 결과
- `gs://$GCS_BUCKET/inference/worker_status.json` — 워커 상태 (idle/running/stopped)

`MODEL_PFX` 환경변수로 다른 경로의 모델 사용 가능 (vertex_worker_job.yaml.tpl 의 env 에 추가).
모델 가중치 업로드 (1회만):
```bash
gcloud storage cp -r ai/qwen3-stage-a-v1/merged_model gs://$GCS_BUCKET/outputs/qwen3-stage-a-v1/
```

---

## 트러블슈팅

**프록시 띄웠는데 health 점이 빨강:**
- 워커가 아직 안 뜸. start_worker.sh 실행 후 5-40분 대기.

**브라우저에서 작업 등록은 됐는데 영원히 "대기 중":**
- 워커가 죽었거나 idle timeout. start_worker.sh 다시 실행.

**작업이 "실패"로 표시됨:**
- 결과 JSON 보기 클릭 → error 메시지 확인.
- 로그 직접 보기:
  ```bash
  gcloud logging read 'resource.labels.job_id="<WORKER_JOB_ID>"' --limit=30 --order=desc
  ```

**"GCS 업로드 실패":**
- `gcloud auth login` 후 프록시 재시작.
