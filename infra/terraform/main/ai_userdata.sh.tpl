#!/bin/bash
# ──────────────────────────────────────────────────────────────────────────
# AI EC2 부팅 시 자동 실행 (user-data)
#
# 동작:
#   1. EBS 볼륨 마운트 (/app/models) — base 모델 영구 저장
#   2. Gemma4 base 모델 캐시 확인 (없으면 HuggingFace 1회 다운로드)
#   3. ECR에서 AI 서버 이미지 pull (LoRA 포함, ~200MB)
#   4. Docker Compose로 서버 + SQS Worker 시작
#   5. autostop.sh 백그라운드 실행
#
# LoRA 어댑터는 Docker 이미지에 포함됩니다.
# 새 LoRA 적용 = AI팀이 ECR에 새 이미지 push → 인프라팀이 update-ai-image.sh 실행
# ──────────────────────────────────────────────────────────────────────────

set -e
exec > /var/log/ai-startup.log 2>&1

AWS_REGION="${aws_region}"
ECR_REGISTRY="${ecr_registry}"
REDIS_HOST="${redis_host}"
SQS_AI_URL="${sqs_ai_url}"
AI_IMAGE_URL="${ai_image_url}"

MODELS_DIR="/app/models"
BASE_MODEL_DIR="$MODELS_DIR/base/gemma4"
APP_DIR="/home/ubuntu/autoqa-ai"

echo "[startup] === AI EC2 시작 ==="
date

# ── Step 1: EBS 볼륨 마운트 (/dev/sdf → /app/models) ────────────────────
mkdir -p "$MODELS_DIR"
if ! mountpoint -q "$MODELS_DIR"; then
  # 최초 마운트 시 ext4 포맷
  if ! blkid /dev/sdf | grep -q ext4; then
    echo "[startup] EBS 포맷 중 (최초 1회)..."
    mkfs -t ext4 /dev/sdf
  fi
  mount /dev/sdf "$MODELS_DIR"
  echo "[startup] EBS 마운트 완료: /dev/sdf → $MODELS_DIR"

  # 재부팅 시에도 자동 마운트
  if ! grep -q '/dev/sdf' /etc/fstab; then
    echo '/dev/sdf /app/models ext4 defaults,nofail 0 2' >> /etc/fstab
  fi
fi

# ── Step 2: Gemma4 base 모델 (EBS 캐시) ──────────────────────────────────
if [ ! -f "$BASE_MODEL_DIR/config.json" ]; then
  echo "[startup] Gemma4 base 없음 — HuggingFace에서 다운로드 시작 (~20분)..."
  mkdir -p "$BASE_MODEL_DIR"
  pip install -q huggingface_hub
  huggingface-cli download google/gemma-3-27b-it \
    --local-dir "$BASE_MODEL_DIR" \
    --token "$HF_TOKEN" \
    --quiet
  echo "[startup] Gemma4 base 다운로드 완료"
else
  echo "[startup] Gemma4 base 캐시 확인 — 재다운로드 생략"
fi

# ── Step 3: ECR에서 AI 서버 이미지 pull (LoRA 포함) ──────────────────────
echo "[startup] ECR 로그인 및 이미지 pull..."
aws ecr get-login-password --region "$AWS_REGION" \
  | docker login --username AWS --password-stdin "$ECR_REGISTRY"
docker pull "$AI_IMAGE_URL"
echo "[startup] 이미지 pull 완료"

# ── Step 4: Docker Compose로 서버 시작 ───────────────────────────────────
mkdir -p "$APP_DIR"
cat > "$APP_DIR/.env" <<EOF
AWS_REGION=$AWS_REGION
BASE_MODEL_PATH=/models/base/gemma4
REDIS_HOST=$REDIS_HOST
REDIS_PORT=6379
SQS_AI_URL=$SQS_AI_URL
AI_IMAGE_URL=$AI_IMAGE_URL
DEVICE_MAP=auto
MAX_NEW_TOKENS=2048
EOF

cat > "$APP_DIR/docker-compose.yml" <<EOF
services:
  ai-server:
    image: $AI_IMAGE_URL
    restart: unless-stopped
    runtime: nvidia
    environment:
      - AWS_REGION=$AWS_REGION
      - BASE_MODEL_PATH=/models/base/gemma4
      - REDIS_HOST=$REDIS_HOST
      - REDIS_PORT=6379
      - SQS_AI_URL=$SQS_AI_URL
      - DEVICE_MAP=auto
      - MAX_NEW_TOKENS=2048
    volumes:
      - /app/models/base:/models/base:ro
    ports:
      - "8000:8000"
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]

  ai-worker:
    image: $AI_IMAGE_URL
    restart: unless-stopped
    runtime: nvidia
    command: ["python", "-m", "app.worker"]
    environment:
      - AWS_REGION=$AWS_REGION
      - BASE_MODEL_PATH=/models/base/gemma4
      - REDIS_HOST=$REDIS_HOST
      - REDIS_PORT=6379
      - SQS_AI_URL=$SQS_AI_URL
      - DEVICE_MAP=auto
      - MAX_NEW_TOKENS=2048
    volumes:
      - /app/models/base:/models/base:ro
    depends_on:
      - ai-server
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]
EOF

cd "$APP_DIR"
docker compose up -d
echo "[startup] AI 서버 시작 완료"

# ── Step 5: autostop.sh 백그라운드 실행 ──────────────────────────────────
cat > /usr/local/bin/autostop.sh <<'AUTOSTOP'
#!/bin/bash
# idle 감지 후 EC2 자동 Stop
IDLE_THRESHOLD=900   # 15분 (초)
INSTANCE_ID=$(curl -s http://169.254.169.254/latest/meta-data/instance-id)
AWS_REGION=$(curl -s http://169.254.169.254/latest/meta-data/placement/region)

last_active=$(date +%s)

while true; do
  sleep 60

  # SQS Worker가 처리 중인지 확인 (docker stats로 CPU 사용률 확인)
  cpu=$(docker stats --no-stream --format "{{.CPUPerc}}" autoqa-ai-ai-worker-1 2>/dev/null | tr -d '%' || echo "0")
  cpu_int=$${cpu%.*}

  if [ "$cpu_int" -gt 5 ]; then
    last_active=$(date +%s)
    echo "[autostop] 활성 상태 (CPU: $cpu%) — 타이머 리셋"
  else
    idle_time=$(( $$(date +%s) - last_active ))
    echo "[autostop] idle $idle_time 초 (임계값: $IDLE_THRESHOLD 초)"

    if [ "$idle_time" -ge "$IDLE_THRESHOLD" ]; then
      echo "[autostop] idle $IDLE_THRESHOLD 초 초과 — EC2 Stop"
      aws ec2 stop-instances \
        --instance-ids "$INSTANCE_ID" \
        --region "$AWS_REGION"
      exit 0
    fi
  fi
done
AUTOSTOP

chmod +x /usr/local/bin/autostop.sh
nohup /usr/local/bin/autostop.sh >> /var/log/autostop.log 2>&1 &

echo "[startup] === 시작 완료 ==="
date
