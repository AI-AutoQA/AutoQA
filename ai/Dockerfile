# Qwen3-8B 추론용 GPU 이미지 (vLLM 0.10.2 + transformers 4.57+).
# - vLLM 0.10.2 는 torch==2.8.0 정확 핀 / CUDA 12.8+ driver 요구 (Blackwell sm_120 지원).
# - L4/L40S/A100/RTX PRO 6000 Blackwell 모두 동일 이미지로 동작.
# - devel 베이스 사용 이유: vLLM Triton 백엔드가 일부 커널을 런타임 JIT 컴파일.
#   runtime 베이스는 nvcc/CUDA dev header 없어서 컴파일 실패 → devel 필수.
#   (Blackwell 에서는 flash-attn/flashinfer 가 불가하여 Triton 경로가 주력)
# - Base 모델 가중치는 이미지에 미포함 — 호스트 /mnt/nvme/models → /models read-only mount.
#   AMI 의 /models/qwen3-8b-bf16 경로에 bf16 base (LoRA 학습 시 사용한 dtype 과 일치) 가 있음.
# - LoRA 어댑터(stage-c-dpo, ~350MB)는 이미지에 포함 — 학습 토크나이저/chat_template 정합성 보장.
# - 아래 ENV 는 default 값. 운영은 ECS task definition 의 environment 가 override.
FROM pytorch/pytorch:2.8.0-cuda12.8-cudnn9-devel

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc git \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
# uv: vLLM 공식 권장 패키지 매니저 — pip resolution-too-deep 회피.
#     --torch-backend=cu128: Docker build 시 GPU 드라이버 미감지로 auto fallback 위험 → 명시.
#     vLLM 0.10.2 가 torch==2.8.0 핀하므로 base 의 동일 버전과 매칭됨.
# flashinfer 는 미설치 — Blackwell 에서 flashinfer 0.6.x 가 CUDA 12.9+ 강제 (우리는 12.8).
#   vLLM 의 topk_topp_sampler 가 ImportError 를 잡아 PyTorch-native sampling 으로 fallback.
RUN pip install --no-cache-dir uv \
 && uv pip install --system --no-cache-dir --torch-backend=cu128 -r requirements.txt

COPY app ./app
# Stage C DPO LoRA 어댑터 (Qwen3-8B base + r=32 alpha=64; Stage A SFT + Stage C DPO 흡수).
# model_service.load_model 이 adapter_config.json 존재로 자동 감지 → vLLM enable_lora=True 로 동적 로드.
COPY qwen3-stage-c-final ./lora

# Base 모델은 EBS NVMe 볼륨이 /models 로 read-only 마운트.
# 컨테이너 내부 /models 디렉터리를 미리 만들어 mount 실패 시 즉시 감지.
RUN mkdir -p /models

EXPOSE 8000

# 운영 환경 기본값. 실제 운영은 ECS task 의 environment 로 override.
# TORCH_CUDA_ARCH_LIST: PyTorch / Triton native extension JIT 컴파일 타깃 아키텍처 명시.
#   Blackwell sm_120 + PTX forward-compat. 미설정 시 일부 라이브러리가 arch detect 실패.
ENV PORT=8000 \
    AWS_REGION=ap-northeast-2 \
    TORCH_CUDA_ARCH_LIST=12.0+PTX \
    BASE_MODEL_PATH=/models/qwen3-8b-bf16 \
    LORA_PATH=/app/lora \
    LORA_NAME=qwen3-stage-c-final \
    MAX_NEW_TOKENS=60000 \
    GENERATION_SAFETY_MARGIN=256 \
    MIN_NEW_TOKENS_FLOOR=2048 \
    TARGET_SCENARIO_COUNT=24 \
    SCENARIO_OUTPUT_LIMIT=24 \
    VLLM_DTYPE=bfloat16 \
    VLLM_GPU_MEMORY_UTIL=0.93 \
    VLLM_MAX_MODEL_LEN=32768 \
    VLLM_MAX_LORA_RANK=32 \
    VLLM_ENFORCE_EAGER=0 \
    VLLM_ATTENTION_BACKEND=TRITON_ATTN_VLLM_V1 \
    USE_GUIDED_JSON=1 \
    INFER_TEMPERATURE=0.2 \
    INFER_TOP_P=0.9 \
    STRICT_ELIGIBLE_CHECK=0 \
    REDIS_HOST=redis \
    REDIS_PORT=6379 \
    REDIS_DB=0 \
    REDIS_TTL_SECONDS=86400 \
    IDLE_TIMEOUT_SEC=900 \
    SQS_WAIT_TIME_SECONDS=20 \
    SQS_VISIBILITY_TIMEOUT=3600

# 기본 CMD 는 FastAPI 서버. ECS task definition 이 worker 모드로 실행 시
# `python -m app.worker` 로 override (handover §4 참조).
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--log-level", "info"]
