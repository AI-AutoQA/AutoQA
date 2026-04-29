# AI 서버 개발팀 전달사항

> 기준일: 2026-04-28  
> 대상: AI 서버 개발팀 / Python, ML, Docker 담당  
> 목적: 인프라에서 제공하는 실행 환경과 AI 이미지가 맞물리도록 필요한 AI 서버 코드 수정 사항 정리

---

## 1. 현재 인프라 실행 계약

AI 서버는 별도 GPU EC2에서 Docker Compose로 실행됩니다.

| 항목 | 값 |
|---|---|
| 인스턴스 타입 | `g6.xlarge` On-Demand, NVIDIA L4 24GB VRAM |
| AMI | Deep Learning Base OSS Nvidia Driver GPU AMI Ubuntu 22.04 |
| 리전 | `ap-northeast-2` |
| ECR 이미지 | `592931548131.dkr.ecr.ap-northeast-2.amazonaws.com/autoqa/ai:latest` |
| 모델 EBS | 100GB gp3, host `/app/models` |
| base 모델 host 경로 | `/app/models/base/gemma4` |
| base 모델 container 경로 | `/models/base/gemma4` |
| LoRA 경로 | Docker 이미지 내부 `/app/models/lora` |
| FastAPI 포트 | `8000` |
| SQS 큐 | 환경변수 `SQS_AI_URL` |
| Redis | 환경변수 `REDIS_HOST`, `REDIS_PORT=6379` |

인프라 user-data는 다음 순서로 동작합니다.

1. EBS 볼륨을 `/app/models`에 마운트합니다.
2. `/app/models/base/gemma4/config.json`이 없으면 HuggingFace에서 `google/gemma-4-E4B-it`을 다운로드합니다.
3. ECR에서 `autoqa/ai:latest` 이미지를 pull합니다.
4. `ai-server`, `ai-worker` 두 컨테이너를 Docker Compose로 실행합니다.
5. idle 15분 후 EC2를 자동 Stop합니다.

---

## 2. 컨테이너에 주입되는 환경변수

AI 서버 코드는 아래 환경변수를 기준으로 동작해야 합니다.

```env
AWS_REGION=ap-northeast-2
BASE_MODEL_PATH=/models/base/gemma4
LORA_PATH=/app/models/lora
REDIS_HOST={external_backend_ec2_public_ip}
REDIS_PORT=6379
SQS_AI_URL={autoqa-ai-queue-url}
DEVICE_MAP=auto
MAX_NEW_TOKENS=2048
```

중요한 경로 차이:

- base 모델은 EBS에서 읽기 전용으로 마운트됩니다: `/models/base/gemma4`
- LoRA adapter는 Docker 이미지 안에 포함됩니다: `/app/models/lora`
- 따라서 AI 코드에서 base와 LoRA를 같은 디렉터리로 가정하면 운영 환경에서 모델을 찾지 못합니다.

---

## 3. AI팀 필수 수정 사항

### 3-1. Dockerfile을 GPU 런타임용으로 변경

현재 CPU PyTorch 이미지를 사용하면 `g6.xlarge` GPU를 활용할 수 없습니다. CUDA 포함 PyTorch 베이스 이미지를 사용해주세요.

예시 방향:

```dockerfile
FROM pytorch/pytorch:2.4.1-cuda12.1-cudnn9-runtime

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc git \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
# torch는 베이스 이미지에 포함되어 있으므로 requirements.txt 중복 설치를 제거하는 것을 권장합니다.
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY models/lora /app/models/lora

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
```

### 3-2. 모델 로딩 경로를 환경변수 기반으로 분리

운영 환경에서는 base 모델과 LoRA adapter 위치가 다릅니다.

> **현재 코드 상태**: `model_service.py`가 `BASE_MODEL_ID` (HuggingFace 모델 ID 문자열) 환경변수를 읽습니다.
> 그러나 Compose는 `BASE_MODEL_PATH` (EBS 로컬 경로)를 주입하며 `BASE_MODEL_ID`를 주입하지 않습니다.
> 결과적으로 현재 코드는 EBS에 캐시된 모델을 무시하고 HuggingFace에서 다시 다운로드를 시도합니다.
> **아래 필수 동작대로 코드를 수정해야 합니다.**

필수 동작:

- `BASE_MODEL_PATH`가 있으면 HuggingFace ID 대신 해당 로컬 경로에서 base 모델을 로드합니다.
- `LORA_PATH`가 있고 해당 경로에 `adapter_config.json`이 있으면 PEFT adapter로 로드합니다.
- `LORA_PATH`가 없으면 기존 로컬 개발 기본 경로를 사용해도 됩니다.
- 모델 로드 실패 시 fallback으로 조용히 넘어가기보다 로그에 실패 원인을 명확히 남겨주세요.

운영 기준 경로:

```text
BASE_MODEL_PATH=/models/base/gemma4
LORA_PATH=/app/models/lora
```

### 3-3. `app.worker` SQS 워커 구현

인프라 Compose는 아래 명령으로 worker 컨테이너를 실행합니다.

```bash
python -m app.worker
```

> **현재 상태**: `ai/app/worker.py` 파일이 존재하지 않습니다. 신규 구현이 필요합니다.

따라서 `ai/app/worker.py`가 필요합니다.

worker 처리 흐름:

1. `SQS_AI_URL`에서 long polling으로 메시지를 받습니다.
2. 메시지 body에서 `job_id`, `s3_url`을 읽습니다.
3. `s3_service.fetch_json_from_s3(s3_url)`로 분석 JSON을 가져옵니다.
4. `model_service.generate_qa_from_analysis(analysis)`를 실행합니다.
5. `redis_service.save_qa_result(job_id, qa_result)`로 Redis에 저장합니다.
6. 성공한 경우에만 `delete_message`로 SQS 메시지를 삭제합니다.

예상 메시지 형식:

```json
{
  "job_id": "uuid-string",
  "s3_url": "s3://autoqa-artifacts-prod/analysis/{job_id}.json"
}
```

실패 처리 기준:

- 처리 실패 시 메시지를 삭제하지 마세요.
- SQS가 visibility timeout 이후 재시도합니다.
- 반복 실패 시 DLQ로 이동합니다.
- 종료 신호를 받으면 현재 처리 중인 작업을 마무리하고 종료하는 것이 좋습니다.

### 3-4. `/health`에서 운영 상태를 확인 가능해야 함

인프라 검증은 아래 엔드포인트로 진행합니다.

```bash
curl http://localhost:8000/health
```

권장 응답 필드:

```json
{
  "status": "ok",
  "model_loaded": true,
  "model_used": "gemma-peft-adapter",
  "redis_connected": true
}
```

`model_loaded=false`이면 인프라에서는 컨테이너가 떠도 AI 기능 정상으로 보지 않습니다.

---

## 4. ECR 이미지 push 절차

현재 `autoqa/ai` ECR 저장소는 생성되어 있지만 이미지가 비어 있습니다. 첫 검증 전에 반드시 이미지를 push해야 합니다.

```bash
AWS_ACCOUNT=592931548131
AWS_REGION=ap-northeast-2
ECR_REGISTRY=$AWS_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com
ECR_REPO=$ECR_REGISTRY/autoqa/ai

aws ecr get-login-password --region $AWS_REGION \
  | docker login --username AWS --password-stdin $ECR_REGISTRY

docker build -t $ECR_REPO:latest -t $ECR_REPO:$(date +%Y%m%d-%H%M) ./ai
docker push $ECR_REPO:latest
docker push $ECR_REPO:$(date +%Y%m%d-%H%M)
```

버전 태그도 함께 push하면 장애 시 특정 이미지로 롤백하기 쉽습니다.

---

## 5. AI팀 완료 기준

AI팀 작업 완료 후 아래 항목이 모두 만족되어야 합니다.

| 확인 항목 | 기준 |
|---|---|
| ECR 이미지 | `autoqa/ai:latest` pull 가능 |
| GPU 사용 | 컨테이너 안에서 `torch.cuda.is_available() == True` |
| base 모델 | `BASE_MODEL_PATH=/models/base/gemma4`에서 로드 |
| LoRA | `LORA_PATH=/app/models/lora`에서 로드 |
| HTTP 서버 | `GET /health` 응답 |
| Worker | `python -m app.worker` 실행 가능 |
| SQS 처리 | 성공 시에만 메시지 삭제 |
| Redis 저장 | `job_id` 기준 결과 조회 가능 |

---

## 6. 현재 알려진 차단 요소

아래 항목은 AI 서버 코드/이미지 쪽에서 해결되어야 합니다.

1. `autoqa/ai` ECR 저장소에 아직 push된 이미지가 없습니다.
2. 현재 Dockerfile은 CPU PyTorch를 설치하고 있어 GPU 추론에 맞지 않습니다.
3. 현재 모델 로딩 코드는 운영 환경의 `BASE_MODEL_PATH`, `LORA_PATH` 분리를 반영해야 합니다.
4. 현재 앱 패키지에 `app.worker`가 없으면 worker 컨테이너가 재시작 루프에 들어갑니다.

인프라팀은 EBS 마운트, HuggingFace 토큰 주입, ECR pull, Docker Compose 실행, SQS 기반 Start 트리거까지 담당합니다.