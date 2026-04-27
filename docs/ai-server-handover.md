# AI 서버 개발팀 전달사항

> 인프라 설계 완료 기준 — 2026-04-27  
> 대상: AI 서버 개발팀 (Python / ML 담당)

---

## 1. 전체 아키텍처 요약

```
[AI 개발팀]
    │  학습 완료 후
    │  docker build (LoRA 포함 ~200MB)
    └─► ECR push (autoqa/ai:latest)
              │
              │  인프라팀이 새 이미지 확인 후 update-ai-image.sh 실행
              ▼
[Backend EC2]
    │
    ├─ AI EC2 Running? ──YES──► HTTP POST http://{AI_EC2_IP}:8000/api/qa
    │
    └─ AI EC2 Stopped? ──YES──► SQS ai-queue에 job 투입
                                      │
                                      ▼
                              Lambda (ai-starter)
                                      │  EC2 Start
                                      ▼
                        [AI EC2 g5.xlarge Spot]
                                      │
                              startup.sh 자동 실행
                                      │
                        EBS /models/base 마운트 (base 모델 캐시)
                        ECR에서 최신 이미지 pull (LoRA 포함)
                        docker compose up
                                      │
                        ┌─────────────┴──────────────┐
                   ai-server                     ai-worker
                 (FastAPI :8000)               (SQS 폴링)
                                                    │ 결과
                                                    ▼
                                                 Redis
```

**비용:** g5.xlarge Spot ~$0.45/hr, idle 15분 후 자동 Stop

---

## 2. AI 개발팀 역할 — ECR 이미지 관리

### LoRA는 Docker 이미지에 포함

LoRA 어댑터를 Docker 이미지 안에 함께 빌드합니다. (~200MB 이미지)

```dockerfile
# Dockerfile 예시
COPY models/lora /app/models/lora   # LoRA 어댑터를 이미지에 포함
```

### ECR 푸시 방법

```bash
AWS_ACCOUNT=592931548131
AWS_REGION=ap-northeast-2
ECR_REPO=$AWS_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com/autoqa/ai

# ECR 로그인
aws ecr get-login-password --region $AWS_REGION \
  | docker login --username AWS --password-stdin $AWS_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com

# 빌드 및 푸시
docker build -t $ECR_REPO:latest -t $ECR_REPO:$(date +%Y%m%d-%H%M) .
docker push $ECR_REPO:latest
docker push $ECR_REPO:$(date +%Y%m%d-%H%M)   # 버전 태그도 함께 push 권장
```

> ECR 리포지토리는 이미 생성되어 있습니다. IAM 계정은 인프라팀에 요청하세요.

### 새 이미지 배포 흐름

1. AI팀이 ECR에 새 이미지 push
2. AI팀이 인프라팀에 알림 ("새 이미지 push 완료")
3. 인프라팀이 `update-ai-image.sh` 실행 → AI EC2에 새 이미지 적용

---

## 3. AI EC2 환경 정보

| 항목 | 값 |
|---|---|
| 인스턴스 | g5.xlarge (A10G GPU 24GB VRAM) |
| OS | Ubuntu 22.04 (Deep Learning AMI) |
| EBS 마운트 경로 | `/app/models/base` (100GB, EC2 Stop 후에도 유지) |
| base 모델 경로 | `/app/models/base/gemma4` — **EBS 고정, 1회 다운로드** |
| LoRA 경로 | Docker 이미지 내부 (ECR 이미지에 포함) |
| ECR 이미지 | `592931548131.dkr.ecr.ap-northeast-2.amazonaws.com/autoqa/ai:latest` |
| Redis 호스트 | 환경변수 `REDIS_HOST`로 주입 |

### EBS 동작 방식 (중요)

- EC2 **최초 시작** 시: HuggingFace에서 base 모델 다운로드 → EBS 저장 (~20분 소요)
- EC2 **재시작** 시: EBS에 이미 저장된 base 모델 그대로 사용 (다운로드 생략)
- EC2 **Stop → Start** 시: EBS 데이터 유지 (Spot 강제 종료 포함)

---

## 4. Docker 컨테이너 실행 구조

AI EC2 시작 시 자동으로 두 컨테이너가 실행됩니다.

```yaml
services:
  ai-server:                    # FastAPI HTTP 서버 (포트 8000)
    image: {ECR_AI_IMAGE}:latest
    environment:
      BASE_MODEL_PATH: /app/models/base/gemma4   # EBS에서 로드
      REDIS_HOST: {ext_ec2_ip}
      SQS_AI_URL: {ai_queue_url}
      DEVICE_MAP: auto
      MAX_NEW_TOKENS: 2048
    volumes:
      - /app/models/base:/app/models/base:ro     # base 모델만 마운트 (EBS)
    ports:
      - "8000:8000"

  ai-worker:                    # SQS ai-queue 폴링 워커
    image: {ECR_AI_IMAGE}:latest
    command: python -m app.worker
    environment: (ai-server와 동일)
    volumes: (ai-server와 동일)
```

---

## 5. AI 개발팀이 구현해야 할 사항

### 5-1. `ai/Dockerfile` — GPU 베이스 이미지 + LoRA 포함

```dockerfile
# 변경 후 (CUDA 12.1 + LoRA 포함)
FROM pytorch/pytorch:2.2.0-cuda12.1-cudnn8-runtime

WORKDIR /app
RUN apt-get update && apt-get install -y gcc git && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
# torch는 베이스 이미지에 포함 → requirements.txt에서 torch 줄 제거
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY models/lora /app/models/lora   # LoRA 어댑터 이미지에 포함

RUN useradd -m autoqa && chown -R autoqa:autoqa /app
USER autoqa

EXPOSE 8000
ENV BASE_MODEL_PATH=/app/models/base/gemma4 \
    LORA_PATH=/app/models/lora \
    DEVICE_MAP=auto \
    MAX_NEW_TOKENS=2048

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
```

### 5-2. `ai/app/model_service.py` — BASE/LoRA 경로 분리

운영 환경에서는 base 모델(EBS)과 LoRA(이미지 내부)가 **서로 다른 경로**에 있습니다.

```python
# 환경변수로 경로 분리
BASE_MODEL_PATH = os.getenv("BASE_MODEL_PATH")  # EC2: /app/models/base/gemma4 (EBS)
LORA_PATH       = os.getenv("LORA_PATH")        # EC2: /app/models/lora (이미지 내부)

def load_model():
    # base 로드: 환경변수 있으면 로컬 경로, 없으면 HuggingFace ID (로컬 개발용)
    base_source = BASE_MODEL_PATH or os.getenv("BASE_MODEL_ID", "google/gemma-3-4b-it")

    # LoRA 로드: 환경변수 있으면 해당 경로, 없으면 기존 MODELS_DIR
    lora_path = LORA_PATH or str(MODELS_DIR)
    has_adapter = Path(lora_path, "adapter_config.json").exists()

    if has_adapter:
        base = AutoModelForCausalLM.from_pretrained(base_source, ...)
        model = PeftModel.from_pretrained(base, lora_path)
```

### 5-3. `ai/app/worker.py` — SQS 폴링 워커 신규 작성

`python -m app.worker`로 실행되는 SQS 폴링 루프입니다.

**메시지 형식** (Backend가 `ai-queue`에 투입):
```json
{
    "job_id": "uuid-string",
    "s3_url": "s3://autoqa-artifacts-prod/analysis/{job_id}.json"
}
```

**처리 흐름:**
```
1. sqs.receive_message(WaitTimeSeconds=20)   # Long polling
2. body 파싱 → job_id, s3_url 추출
3. s3_service.fetch_json_from_s3(s3_url) → analysis dict
4. model_service.generate_qa_from_analysis(analysis) → qa_result
5. redis_service.save_qa_result(job_id, qa_result)
6. sqs.delete_message(receipt_handle)        # 처리 완료 후 삭제
```

**주의:**
- `s3_service`, `redis_service`는 `ai/app/services/`에 이미 구현되어 있습니다
- 처리 실패 시 메시지를 삭제하지 말 것 → SQS 자동 재큐잉 (최대 3회 후 DLQ)
- `SIGTERM` 수신 시 현재 처리 완료 후 정상 종료

**필요한 환경변수:**
```
SQS_AI_URL   # ai-queue URL
AWS_REGION   # ap-northeast-2
REDIS_HOST   # 외부 EC2 IP
```

---

## 6. HuggingFace 토큰 설정 (1회)

Gemma4 base 모델(`google/gemma-3-27b-it`)은 HuggingFace 접근 권한이 필요합니다.  
EC2 **최초 시작 1회**만 필요합니다. 이후 EBS에 저장되므로 불필요합니다.

인프라팀에 `HF_TOKEN` 환경변수 설정을 요청하거나, 직접 접속 시:
```bash
# AI EC2에 SSM으로 접속
aws ssm start-session --target {AI_INSTANCE_ID} --region ap-northeast-2

# 토큰 설정
export HF_TOKEN=hf_xxxxxxxxxxxxxx
```

---

## 7. 로컬/Colab 개발 환경 (변경 없음)

기존 방식 그대로 사용 가능합니다.

```bash
# BASE_MODEL_PATH 미설정 시 → BASE_MODEL_ID(HuggingFace Hub)로 직접 로드
BASE_MODEL_ID=google/gemma-3-4b-it   # 작은 모델로 테스트

# LORA_PATH 미설정 시 → 기존 MODELS_DIR(./models/) 탐색
```

---

## 8. 작업 우선순위

| 우선순위 | 작업 | 담당 |
|---|---|---|
| 🔴 필수 | `Dockerfile` GPU 베이스 이미지 변경 + LoRA COPY | AI 개발팀 |
| 🔴 필수 | `model_service.py` BASE/LORA 경로 분리 | AI 개발팀 |
| 🔴 필수 | `worker.py` SQS 폴링 워커 작성 | AI 개발팀 |
| 🟡 필요 | ECR 첫 이미지 push | AI 개발팀 |
| 🟢 완료 | HuggingFace 토큰 설정 요청 | 인프라팀 |

---

## 9. 인프라팀 완료 사항

- ✅ g5.xlarge Spot EC2 (`ai_ec2.tf`)
- ✅ EBS 100GB — base 모델 전용, Stop 후에도 영구 유지
- ✅ SQS `ai-queue` + Lambda `ai-starter` (자동 Start 트리거)
- ✅ ECR `autoqa/ai` 리포지토리 (AI팀이 push)
- ✅ IAM Role (SQS 소비 + S3 아티팩트 읽기 + ECR pull + EC2 자기 Stop + SSM)
- ✅ idle 15분 후 자동 Stop
- ✅ 부팅 시 자동 설정 스크립트 (EBS 마운트 + base 모델 캐시 + ECR pull + docker compose up)

