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
REDIS_PASSWORD="${redis_password}"
SQS_AI_URL="${sqs_ai_url}"
SQS_RESULT_URL="${sqs_result_url}"
AI_IMAGE_URL="${ai_image_url}"
MODELS_VOLUME_ID="${ai_models_volume_id}"
MODELS_VOLUME_ID_NO_DASH="${ai_models_volume_id_no_dash}"

MODELS_DIR="/app/models"
BASE_MODEL_DIR="$MODELS_DIR/base/gemma4"
APP_DIR="/home/ubuntu/autoqa-ai"

# HuggingFace 토큰 — Secrets Manager에서 자동 주입
HF_TOKEN=$(aws secretsmanager get-secret-value \
  --secret-id "autoqa/hf-token" \
  --region "$AWS_REGION" \
  --query SecretString \
  --output text 2>/dev/null || echo "")

echo "[startup] === AI EC2 시작 ==="
date

for required_cmd in aws docker nvidia-smi python3; do
  if ! command -v "$required_cmd" >/dev/null 2>&1; then
    echo "[startup] ERROR: required command not found: $required_cmd"
    exit 1
  fi
done

if command -v systemctl >/dev/null 2>&1; then
  systemctl enable --now docker
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "[startup] ERROR: docker compose plugin not found"
  exit 1
fi

nvidia-smi

# ── Step 1: EBS 볼륨 마운트 (/dev/sdf or Nitro NVMe → /app/models) ─────
mkdir -p "$MODELS_DIR"
if ! mountpoint -q "$MODELS_DIR"; then
  resolve_ebs_device() {
    local nvme_by_id="/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_$MODELS_VOLUME_ID_NO_DASH"

    if [ -e "$nvme_by_id" ]; then
      readlink -f "$nvme_by_id"
      return 0
    fi

    for dev in /dev/nvme1n1 /dev/nvme2n1 /dev/nvme3n1 /dev/xvdf /dev/sdf; do
      if [ -b "$dev" ]; then
        echo "$dev"
        return 0
      fi
    done

    return 1
  }

  EBS_DEVICE=""
  for attempt in $(seq 1 60); do
    if EBS_DEVICE=$(resolve_ebs_device); then
      break
    fi

    echo "[startup] EBS 디바이스 대기 중... ($attempt/60, volume: $MODELS_VOLUME_ID)"
    sleep 5
  done

  if [ -z "$EBS_DEVICE" ]; then
    echo "[startup] ERROR: EBS 디바이스를 찾을 수 없음 (volume: $MODELS_VOLUME_ID)"
    lsblk || true
    exit 1
  fi

  echo "[startup] EBS 디바이스: $EBS_DEVICE"

  FS_TYPE=$(blkid -o value -s TYPE "$EBS_DEVICE" 2>/dev/null || true)
  if [ -z "$FS_TYPE" ]; then
    echo "[startup] EBS 포맷 중 (최초 1회)..."
    mkfs -t ext4 "$EBS_DEVICE"
  elif [ "$FS_TYPE" != "ext4" ]; then
    echo "[startup] ERROR: EBS 파일시스템이 ext4가 아님: $FS_TYPE"
    exit 1
  fi

  if findmnt -nr --target "$MODELS_DIR" >/dev/null 2>&1; then
    MOUNTED_SOURCE=$(findmnt -nr --target "$MODELS_DIR" -o SOURCE)
    MOUNTED_SOURCE_REAL=$(readlink -f "$MOUNTED_SOURCE" 2>/dev/null || echo "$MOUNTED_SOURCE")
    EBS_DEVICE_REAL=$(readlink -f "$EBS_DEVICE" 2>/dev/null || echo "$EBS_DEVICE")
    if [ "$MOUNTED_SOURCE_REAL" != "$EBS_DEVICE_REAL" ]; then
      echo "[startup] ERROR: $MODELS_DIR already mounted from $MOUNTED_SOURCE, expected $EBS_DEVICE"
      exit 1
    fi
    echo "[startup] EBS already mounted: $EBS_DEVICE -> $MODELS_DIR"
  else
    mount "$EBS_DEVICE" "$MODELS_DIR"
    echo "[startup] EBS 마운트 완료: $EBS_DEVICE -> $MODELS_DIR"
  fi

  EBS_UUID=$(blkid -o value -s UUID "$EBS_DEVICE")
  sed -i.bak "\| $MODELS_DIR ext4 |d" /etc/fstab
  echo "UUID=$EBS_UUID $MODELS_DIR ext4 defaults,nofail 0 2" >> /etc/fstab
fi

# ── Step 2: Gemma4 base 모델 (EBS 캐시) ──────────────────────────────────
if [ ! -f "$BASE_MODEL_DIR/config.json" ]; then
  echo "[startup] Gemma4 base 없음 — HuggingFace에서 다운로드 시작 (~20분)..."
  if [ -z "$HF_TOKEN" ]; then
    echo "[startup] ERROR: Secrets Manager autoqa/hf-token 값이 비어 있음"
    exit 1
  fi
  mkdir -p "$BASE_MODEL_DIR"
  python3 -m pip install -q --upgrade huggingface_hub hf_transfer
  # huggingface-cli is deprecated — use `hf` (huggingface_hub >= 0.23)
  HF_HUB_ENABLE_HF_TRANSFER=1 hf download google/gemma-4-E4B-it \
    --local-dir "$BASE_MODEL_DIR" \
    --token "$HF_TOKEN"
  echo "[startup] Gemma4 base 다운로드 완료"
else
  echo "[startup] Gemma4 base 캐시 확인 — 재다운로드 생략"
fi

# ── Step 3: ECR에서 AI 서버 이미지 pull (LoRA 포함) ──────────────────────
echo "[startup] ECR 로그인 및 이미지 pull..."
aws ecr get-login-password --region "$AWS_REGION" \
  | docker login --username AWS --password-stdin "$ECR_REGISTRY"
if docker pull "$AI_IMAGE_URL"; then
  echo "[startup] 이미지 pull 완료"
else
  echo "[startup] WARNING: ECR 이미지 없음 ($AI_IMAGE_URL)"
  echo "[startup]   AI팀이 이미지 push 후 update-ai-image.sh 를 실행하세요."
fi

# ── Step 4: Docker Compose로 서버 시작 ───────────────────────────────────
mkdir -p "$APP_DIR"
cat > "$APP_DIR/.env" <<EOF
AWS_REGION=$AWS_REGION
BASE_MODEL_PATH=/models/base/gemma4
LORA_PATH=/app/models/lora
REDIS_HOST=$REDIS_HOST
REDIS_PORT=6379
REDIS_PASSWORD=$REDIS_PASSWORD
SQS_AI_URL=$SQS_AI_URL
SQS_RESULT_URL=$SQS_RESULT_URL
SQS_WORK_QUEUE_URL=$SQS_AI_URL
SQS_RESULT_QUEUE_URL=$SQS_RESULT_URL
AI_IMAGE_URL=$AI_IMAGE_URL
DEVICE_MAP=auto
MAX_NEW_TOKENS=2048
SQS_VISIBILITY_TIMEOUT=2400
EOF

cat > "$APP_DIR/docker-compose.yml" <<EOF
services:
  ai-server:
    image: $AI_IMAGE_URL
    profiles: ["api"]
    restart: unless-stopped
    runtime: nvidia
    environment:
      - AWS_REGION=$AWS_REGION
      - BASE_MODEL_PATH=/models/base/gemma4
      - LORA_PATH=/app/models/lora
      - REDIS_HOST=$REDIS_HOST
      - REDIS_PORT=6379
      - REDIS_PASSWORD=$REDIS_PASSWORD
      - SQS_AI_URL=$SQS_AI_URL
      - SQS_RESULT_URL=$SQS_RESULT_URL
      - SQS_WORK_QUEUE_URL=$SQS_AI_URL
      - SQS_RESULT_QUEUE_URL=$SQS_RESULT_URL
      - DEVICE_MAP=auto
      - MAX_NEW_TOKENS=2048
      - SQS_VISIBILITY_TIMEOUT=2400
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
    restart: on-failure
    runtime: nvidia
    command: ["python", "-m", "app.worker"]
    environment:
      - AWS_REGION=$AWS_REGION
      - BASE_MODEL_PATH=/models/base/gemma4
      - LORA_PATH=/app/models/lora
      - REDIS_HOST=$REDIS_HOST
      - REDIS_PORT=6379
      - REDIS_PASSWORD=$REDIS_PASSWORD
      - SQS_AI_URL=$SQS_AI_URL
      - SQS_RESULT_URL=$SQS_RESULT_URL
      - SQS_WORK_QUEUE_URL=$SQS_AI_URL
      - SQS_RESULT_QUEUE_URL=$SQS_RESULT_URL
      - DEVICE_MAP=auto
      - MAX_NEW_TOKENS=2048
      - SQS_VISIBILITY_TIMEOUT=2400
    volumes:
      - /app/models/base:/models/base:ro
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]
EOF

cd "$APP_DIR"
cat > /usr/local/bin/autoqa-ai-compose-up.sh <<'COMPOSE_UP'
#!/bin/bash
set -euo pipefail
cd /home/ubuntu/autoqa-ai
if docker ps -aq --filter "name=^/autoqa-ai-ai-worker-1$" --filter "status=created" | grep -q .; then
  docker rm -f autoqa-ai-ai-worker-1 >/dev/null
fi
docker compose up -d --remove-orphans ai-worker
COMPOSE_UP

chmod +x /usr/local/bin/autoqa-ai-compose-up.sh

cat > /etc/systemd/system/autoqa-ai-worker.service <<'WORKER_SERVICE'
[Unit]
Description=AutoQA AI SQS worker
Wants=network-online.target
Requires=docker.service
After=network-online.target docker.service
ConditionPathExists=/home/ubuntu/autoqa-ai/docker-compose.yml

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=/home/ubuntu/autoqa-ai
ExecStart=/usr/local/bin/autoqa-ai-compose-up.sh
TimeoutStartSec=0

[Install]
WantedBy=multi-user.target
WORKER_SERVICE

systemctl daemon-reload
systemctl enable autoqa-ai-worker.service

if systemctl restart autoqa-ai-worker.service 2>&1; then
  echo "[startup] AI worker 시작 완료"
else
  echo "[startup] WARNING: AI worker 시작 실패 - 이미지 push 후 update-ai-image.sh 실행 필요"
fi

# ── Step 5: autostop.sh 백그라운드 실행 ──────────────────────────────────
cat > /usr/local/bin/autostop.sh <<'AUTOSTOP'
#!/bin/bash
# idle 감지 후 EC2 자동 Stop
IDLE_THRESHOLD=300   # 5분 (초)
IMDS_TOKEN=$(curl -s -X PUT "http://169.254.169.254/latest/api/token" \
  -H "X-aws-ec2-metadata-token-ttl-seconds: 21600")
INSTANCE_ID=$(curl -s -H "X-aws-ec2-metadata-token: $IMDS_TOKEN" \
  http://169.254.169.254/latest/meta-data/instance-id)
AWS_REGION=$(curl -s -H "X-aws-ec2-metadata-token: $IMDS_TOKEN" \
  http://169.254.169.254/latest/meta-data/placement/region)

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
    idle_time=$(( $(date +%s) - last_active ))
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

cat > /etc/systemd/system/autoqa-ai-autostop.service <<'AUTOSTOP_SERVICE'
[Unit]
Description=AutoQA AI EC2 idle stop monitor
Wants=network-online.target
Requires=docker.service
After=network-online.target docker.service autoqa-ai-worker.service

[Service]
Type=simple
ExecStart=/usr/local/bin/autostop.sh
Restart=on-failure
RestartSec=10
StandardOutput=append:/var/log/autostop.log
StandardError=append:/var/log/autostop.log

[Install]
WantedBy=multi-user.target
AUTOSTOP_SERVICE

systemctl daemon-reload
systemctl enable autoqa-ai-autostop.service
systemctl restart autoqa-ai-autostop.service

echo "[startup] === 시작 완료 ==="
date
