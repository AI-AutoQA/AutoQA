#!/usr/bin/env bash
# ============================================================
# AutoQA — Dozzle(Container Logs UI) 로그인 계정 생성
#
# 실행 위치:
#   cd ~/ec2-setup && bash init-log-viewer-users.sh
#
# LOG_VIEWER_USERNAME/PASSWORD가 비어 있으면
# JENKINS_ADMIN_ID/PASSWORD를 fallback으로 사용합니다.
# ============================================================
set -euo pipefail

ENV_FILE="${ENV_FILE:-$HOME/ec2-setup/.env}"
DOZZLE_DATA_DIR="${DOZZLE_DATA_DIR:-$HOME/ec2-setup/dozzle}"

load_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "[FAIL] .env 파일이 없습니다: $ENV_FILE" >&2
    exit 1
  fi

  if grep -q $'\r' "$ENV_FILE"; then
    sed -i 's/\r$//' "$ENV_FILE"
  fi

  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "${line:0:1}" == "#" || "$line" != *=* ]] && continue
    local key="${line%%=*}"
    local value="${line#*=}"
    if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      export "$key=$value"
    fi
  done < "$ENV_FILE"
}

load_env

username="${LOG_VIEWER_USERNAME:-${JENKINS_ADMIN_ID:-}}"
password="${LOG_VIEWER_PASSWORD:-${JENKINS_ADMIN_PASSWORD:-}}"
email="${LOG_VIEWER_EMAIL:-}"
display_name="${LOG_VIEWER_DISPLAY_NAME:-$username}"
roles="${LOG_VIEWER_USER_ROLES:-none}"

if [[ -z "$username" ]]; then
  echo "[FAIL] LOG_VIEWER_USERNAME 또는 JENKINS_ADMIN_ID를 설정하세요." >&2
  exit 1
fi

if [[ -z "$password" ]]; then
  echo "[FAIL] LOG_VIEWER_PASSWORD 또는 JENKINS_ADMIN_PASSWORD를 설정하세요." >&2
  exit 1
fi

if [[ "$password" =~ \<[A-Za-z0-9_./:-]+\> ]]; then
  echo "[FAIL] 로그 뷰어 비밀번호가 placeholder 상태입니다." >&2
  exit 1
fi

mkdir -p "$DOZZLE_DATA_DIR"
tmp_file="$(mktemp)"
cleanup() {
  rm -f "$tmp_file"
}
trap cleanup EXIT

args=(generate "$username" --password "$password" --name "$display_name" --user-roles "$roles")
if [[ -n "$email" ]]; then
  args+=(--email "$email")
fi

docker run --rm amir20/dozzle:latest "${args[@]}" > "$tmp_file"
install -m 600 "$tmp_file" "$DOZZLE_DATA_DIR/users.yml"

echo "[OK] Dozzle users.yml 생성 완료: $DOZZLE_DATA_DIR/users.yml"
echo "[OK] 로그인 ID: $username"
echo "[INFO] 실행: cd ~/ec2-setup && docker compose up -d log-viewer"
