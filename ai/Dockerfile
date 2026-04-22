FROM python:3.12-slim
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .

# GPU 환경이면 아래 --index-url 을 제거하거나 cu121 버전으로 변경하세요.
RUN pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app

# /ai/models 는 볼륨으로 마운트하므로 이미지에 포함하지 않는다.
RUN mkdir -p /app/models

RUN useradd -m autoqa && chown -R autoqa:autoqa /app
USER autoqa

EXPOSE 8000

ENV PORT=8000 \
    BASE_MODEL_ID=google/gemma-3-4b-it \
    MAX_NEW_TOKENS=2048 \
    DEVICE_MAP=auto \
    REDIS_HOST=redis \
    REDIS_PORT=6379 \
    REDIS_DB=0 \
    REDIS_TTL_SECONDS=86400

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--log-level", "info"]
