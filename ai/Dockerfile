FROM pytorch/pytorch:2.4.1-cuda12.1-cudnn9-runtime

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc git \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY gemma4-stage3-v1-adapter /app/models/lora

# base 모델은 EBS 볼륨으로 /models/base/gemma4 에 마운트되므로 이미지에 포함하지 않는다.
RUN mkdir -p /models/base

EXPOSE 8000

ENV PORT=8000 \
    AWS_REGION=ap-northeast-2 \
    BASE_MODEL_PATH=/models/base/gemma4 \
    LORA_PATH=/app/models/lora \
    MAX_NEW_TOKENS=4096 \
    MAX_INPUT_CHARS=20000 \
    DEVICE_MAP=auto \
    REDIS_HOST=redis \
    REDIS_PORT=6379 \
    REDIS_DB=0 \
    REDIS_TTL_SECONDS=86400 \
    IDLE_TIMEOUT_SEC=900 \
    SQS_WAIT_TIME_SECONDS=20 \
    SQS_VISIBILITY_TIMEOUT=600

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--log-level", "info"]
