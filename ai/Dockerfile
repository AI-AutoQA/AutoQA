# Qwen3-8B 추론용 GPU 이미지 (vLLM 0.8+ + transformers 4.57+).
# - vLLM 0.8+ 는 PyTorch 2.5+ / CUDA 12.4+ driver 요구 (handover §5 권장).
# - L4/L40S/A100 모두 동일 이미지로 동작.
# - Base 모델 가중치는 이미지에 미포함 — 호스트 /mnt/nvme/models → /models read-only mount.
#   AMI 의 /models/qwen3-8b-fp8 경로에 bf16 base (LoRA 학습 시 사용한 dtype 과 일치) 가 있음.
# - LoRA 어댑터(stage-a, ~350MB)는 이미지에 포함 — 학습 토크나이저/chat_template 정합성 보장.
FROM pytorch/pytorch:2.5.1-cuda12.4-cudnn9-runtime

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc git \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
# torch 는 베이스 이미지에 포함되어 있으므로 requirements.txt 에서 중복 설치 안 함.
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
# Stage A LoRA 어댑터 (Qwen3-8B base + r=32 alpha=64). model_service.load_model 이
# adapter_config.json 존재로 자동 감지 → vLLM enable_lora=True 로 동적 로드.
COPY qwen3-stage-a-v1-adapter ./lora

# Base 모델은 EBS NVMe 볼륨이 /models 로 read-only 마운트.
# 컨테이너 내부 /models 디렉터리를 미리 만들어 mount 실패 시 즉시 감지.
RUN mkdir -p /models

EXPOSE 8000

# 운영 환경 기본값. 실제 운영은 ECS task 의 environment 로 override.
ENV PORT=8000 \
    AWS_REGION=ap-northeast-2 \
    BASE_MODEL_PATH=/models/qwen3-8b-fp8 \
    BASE_MODEL_ID=Qwen/Qwen3-8B \
    LORA_PATH=/app/lora \
    MAX_NEW_TOKENS=6144 \
    MAX_INPUT_CHARS=20000 \
    USE_VLLM_LORA=1 \
    VLLM_DTYPE=bfloat16 \
    VLLM_GPU_MEMORY_UTIL=0.85 \
    VLLM_MAX_MODEL_LEN=16384 \
    VLLM_MAX_LORA_RANK=32 \
    REDIS_HOST=redis \
    REDIS_PORT=6379 \
    REDIS_DB=0 \
    REDIS_TTL_SECONDS=86400 \
    IDLE_TIMEOUT_SEC=900 \
    SQS_WAIT_TIME_SECONDS=20 \
    SQS_VISIBILITY_TIMEOUT=600

# 기본 CMD 는 FastAPI 서버. ECS task definition 이 worker 모드로 실행 시
# `python -m app.worker` 로 override (handover §4 참조).
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--log-level", "info"]
