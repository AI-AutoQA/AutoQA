#!/usr/bin/env bash
# GCE VM startup script. 부팅 시 1회 실행 (이미 셋업되어 있으면 빠르게 통과).
# Deep Learning VM (Debian 12 + CUDA 12.x + Python 3.11) 베이스 가정.

set -e
exec > /var/log/startup-script.log 2>&1
echo "=== AutoQA inference VM startup $(date -u) ==="

INFER_DIR=/opt/inference
MODEL_DIR=$INFER_DIR/model

# GCE 인스턴스 메타데이터에서 GCS_BUCKET / GCS_MODEL_URI 읽기.
# 인스턴스 생성 시 --metadata GCS_BUCKET=...,GCS_MODEL_URI=... 로 전달.
META_HDR='Metadata-Flavor: Google'
META_URL='http://metadata.google.internal/computeMetadata/v1/instance/attributes'
GCS_BUCKET="${GCS_BUCKET:-$(curl -s -H "$META_HDR" "$META_URL/GCS_BUCKET" || true)}"
GCS_MODEL_URI="${GCS_MODEL_URI:-$(curl -s -H "$META_HDR" "$META_URL/GCS_MODEL_URI" || true)}"
if [ -z "$GCS_BUCKET" ] || [ -z "$GCS_MODEL_URI" ]; then
  echo "ERROR: GCS_BUCKET/GCS_MODEL_URI 가 인스턴스 메타데이터에 없습니다." >&2
  exit 1
fi
SERVICE_USER=$(getent passwd 1000 | cut -d: -f1 || echo root)

mkdir -p "$INFER_DIR" "$MODEL_DIR"
cd "$INFER_DIR"

# ── 1. server.py + requirements.txt 다운로드 (GCS에 미리 업로드해둠) ──
GCS_CODE_PREFIX="gs://${GCS_BUCKET}/inference"
echo "[setup] 코드 다운로드: $GCS_CODE_PREFIX"
gcloud storage cp "$GCS_CODE_PREFIX/server.py" "$INFER_DIR/server.py"
gcloud storage cp "$GCS_CODE_PREFIX/requirements.txt" "$INFER_DIR/requirements.txt"

# ── 2. Python venv + deps ──
if [ ! -d "$INFER_DIR/venv" ]; then
  echo "[setup] venv 생성"
  python3 -m venv "$INFER_DIR/venv"
fi
source "$INFER_DIR/venv/bin/activate"
if [ ! -f "$INFER_DIR/.deps-installed" ]; then
  echo "[setup] pip 패키지 설치"
  pip install --upgrade pip
  if [ -f "$INFER_DIR/requirements.txt" ]; then
    pip install -r "$INFER_DIR/requirements.txt"
  else
    pip install torch transformers accelerate bitsandbytes sentencepiece fastapi uvicorn python-multipart psutil
  fi
  touch "$INFER_DIR/.deps-installed"
fi

# ── 3. 모델 다운로드 (15GB, 1회만) ──
if [ -z "$(ls -A $MODEL_DIR 2>/dev/null)" ]; then
  echo "[setup] 모델 다운로드: $GCS_MODEL_URI → $MODEL_DIR"
  gcloud storage cp -r "$GCS_MODEL_URI/*" "$MODEL_DIR/"
  echo "[setup] 모델 다운로드 완료"
else
  echo "[setup] 모델 이미 존재"
fi

# ── 4. systemd 서비스 등록 ──
cat > /etc/systemd/system/qa-inference.service <<'EOF'
[Unit]
Description=AutoQA Inference Server
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/inference
Environment=MODEL_DIR=/opt/inference/model
Environment=PORT=8001
Environment=MAX_NEW_TOKENS=4096
Environment=PYTHONUNBUFFERED=1
ExecStart=/opt/inference/venv/bin/python /opt/inference/server.py
Restart=on-failure
RestartSec=10
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable qa-inference.service
systemctl restart qa-inference.service
echo "[setup] qa-inference.service started"
echo "=== startup script done $(date -u) ==="
