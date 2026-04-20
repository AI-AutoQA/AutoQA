#!/usr/bin/env bash
# AutoQA AI 서버 시작 스크립트
# 사용법: bash scripts/serve.sh
#
# 환경변수:
#   PORT          서버 포트 (기본값: 8000)
#   BASE_MODEL_ID 베이스 모델 식별자 (기본값: google/gemma-2b-it)
#   DEVICE_MAP    장치 설정 — auto | cpu | cuda (기본값: auto)
#   MAX_NEW_TOKENS 최대 생성 토큰 수 (기본값: 512)

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

# .env 파일이 있으면 로드
if [ -f "$ROOT_DIR/.env" ]; then
  echo "[AutoQA AI] .env 파일 로드 중..."
  set -a
  source "$ROOT_DIR/.env"
  set +a
fi

PORT="${PORT:-8000}"

echo "[AutoQA AI] 서버 시작 — http://0.0.0.0:${PORT}"
echo "[AutoQA AI] 모델 디렉터리: $ROOT_DIR/models"
echo "[AutoQA AI] 베이스 모델: ${BASE_MODEL_ID:-google/gemma-2b-it}"

cd "$ROOT_DIR"
exec uvicorn app.main:app \
  --host 0.0.0.0 \
  --port "$PORT" \
  --log-level info
