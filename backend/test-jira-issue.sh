#!/usr/bin/env bash
# test-jira-issue.sh — 시나리오에 Jira 이슈 발급 (2단계 흐름)
#
# 사용:
#   ./test-jira-issue.sh <scenarioId>
#
# 흐름:
#   1. testuser 로그인
#   2. POST /api/qa/scenarios/{id}/jira-issue 빈 body 시도
#      - 200 → 발급 완료 (이미 연동/발급된 보고서)
#      - 400 "Jira 연동 필요" → PUT /api/users/me/jira-settings 로 email/api_token 등록 후 재시도
#      - 400 "첫 발급" → base_url/project_key/issue_type 입력해서 재시도
#
# 환경변수:
#   BACKEND_URL=http://localhost:8080 (default)
#   AUTOQA_TOKEN=xxx (이미 발급된 JWT)
#   AUTOQA_USERNAME / AUTOQA_PASSWORD (default: testuser / Testpass1234)

set -e

SCENARIO_ID="$1"
if [ -z "$SCENARIO_ID" ]; then
  echo "Usage: $0 <scenarioId>"
  exit 1
fi

BACKEND_URL="${BACKEND_URL:-http://localhost:8080}"
: "${AUTOQA_USERNAME:=testuser}"
: "${AUTOQA_PASSWORD:=Testpass1234}"

# health
if ! curl -s -o /dev/null -w "%{http_code}" "$BACKEND_URL" | grep -qE "^[2-4][0-9][0-9]$"; then
  echo "❌ Backend 응답 없음: $BACKEND_URL"
  exit 1
fi

# 1. JWT 발급 ─────────────────────────────────────────────────
if [ -z "$AUTOQA_TOKEN" ]; then
  echo "[login] $BACKEND_URL/api/auth/login (username=$AUTOQA_USERNAME)"
  LOGIN_RESPONSE=$(curl -s -X POST "$BACKEND_URL/api/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"username\":\"$AUTOQA_USERNAME\",\"password\":\"$AUTOQA_PASSWORD\"}")
  AUTOQA_TOKEN=$(echo "$LOGIN_RESPONSE" | grep -o '"accessToken":"[^"]*"' | head -1 | cut -d'"' -f4)
  if [ -z "$AUTOQA_TOKEN" ]; then
    echo "❌ Login 실패. 응답: $LOGIN_RESPONSE"
    exit 1
  fi
  echo "  ✓ token=${AUTOQA_TOKEN:0:30}..."
fi

# 헬퍼
call_issue() {
  curl -s -X POST "$BACKEND_URL/api/qa/scenarios/$SCENARIO_ID/jira-issue" \
    -H "Authorization: Bearer $AUTOQA_TOKEN" \
    -H "Content-Type: application/json" \
    -d "$1"
}

call_register() {
  curl -s -X PUT "$BACKEND_URL/api/users/me/jira-settings" \
    -H "Authorization: Bearer $AUTOQA_TOKEN" \
    -H "Content-Type: application/json" \
    -d "$1"
}

print_result() {
  echo ""
  echo "=========== 결과 ==========="
  echo "$1" | PYTHONIOENCODING=utf-8 python -c "
import json, sys
try:
    payload = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.stdin.seek(0); print(sys.stdin.read()); sys.exit(1)
if not payload.get('success'):
    print('❌ 발급 실패:'); print(json.dumps(payload, ensure_ascii=False, indent=2)); sys.exit(1)
d = payload.get('data') or {}
print(f'✓ Jira 이슈 발급 완료')
print(f'  key: {d.get(\"key\")}')
print(f'  id:  {d.get(\"id\") or \"(idempotent — 기존 발급된 key)\"}')
print(f'  url: {d.get(\"url\")}')
print(); print('Jira 웹에서 확인:'); print(f'  {d.get(\"url\")}')
"
}

# 2. 첫 시도 — 빈 body
echo "[1] POST jira-issue (빈 body)"
RESPONSE=$(call_issue '{}')
if echo "$RESPONSE" | grep -q '"success":true'; then
  print_result "$RESPONSE"; exit 0
fi
ERR_MSG=$(echo "$RESPONSE" | grep -o '"message":"[^"]*"' | head -1 | cut -d'"' -f4)
echo "  ✗ $ERR_MSG"

# 3. "Jira 연동 필요" → PUT /api/users/me/jira-settings
if echo "$ERR_MSG" | grep -q "Jira 연동 필요"; then
  echo ""
  echo "Atlassian 계정 등록:"
  printf "  email: "
  read -r EMAIL
  printf "  api_token: "
  read -r API_TOKEN

  export EMAIL API_TOKEN
  BODY=$(PYTHONIOENCODING=utf-8 python -c "
import json, os, sys
sys.stdout.write(json.dumps({'email': os.environ['EMAIL'], 'api_token': os.environ['API_TOKEN']}, ensure_ascii=False))
")

  echo ""
  echo "[2] PUT /api/users/me/jira-settings"
  REG=$(call_register "$BODY")
  if ! echo "$REG" | grep -q '"success":true'; then
    echo "  ❌ 등록 실패: $REG"; exit 1
  fi
  echo "  ✓ 등록 완료"

  echo ""
  echo "[3] POST jira-issue 재시도 (빈 body)"
  RESPONSE=$(call_issue '{}')
  if echo "$RESPONSE" | grep -q '"success":true'; then
    print_result "$RESPONSE"; exit 0
  fi
  ERR_MSG=$(echo "$RESPONSE" | grep -o '"message":"[^"]*"' | head -1 | cut -d'"' -f4)
  echo "  ✗ $ERR_MSG"
fi

# 4. "첫 발급 시 base_url..." → 3개 필드 입력
if echo "$ERR_MSG" | grep -q "base_url\|project_key"; then
  echo ""
  echo "보고서 발급 정보:"
  printf "  base_url (예: https://garoo112.atlassian.net): "
  read -r BASE_URL
  printf "  project_key (예: AUTO): "
  read -r PROJECT_KEY
  printf "  issue_type [Task]: "
  read -r ISSUE_TYPE
  ISSUE_TYPE="${ISSUE_TYPE:-Task}"

  export BASE_URL PROJECT_KEY ISSUE_TYPE
  BODY=$(PYTHONIOENCODING=utf-8 python -c "
import json, os, sys
sys.stdout.write(json.dumps({
    'base_url': os.environ['BASE_URL'],
    'project_key': os.environ['PROJECT_KEY'],
    'issue_type': os.environ['ISSUE_TYPE']
}, ensure_ascii=False))
")

  echo ""
  echo "[retry] POST jira-issue (3개 필드)"
  RESPONSE=$(call_issue "$BODY")
  print_result "$RESPONSE"
  exit 0
fi

echo "❌ 예상 못한 에러: $ERR_MSG"
exit 1
