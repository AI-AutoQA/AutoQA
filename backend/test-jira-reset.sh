#!/usr/bin/env bash
# test-jira-reset.sh — 보고서 단위 Jira 발급 초기화 테스트 (자동 픽)
#
# 사용:
#   ./test-jira-reset.sh              # 자동: 발급된 시나리오 있는 보고서 1개 찾아서 reset
#   ./test-jira-reset.sh <reportId>
#
# 환경변수 (옵션):
#   BACKEND_URL=http://localhost:8080
#   AUTOQA_TOKEN=xxx
#   AUTOQA_USERNAME / AUTOQA_PASSWORD (default: testuser / Testpass1234)

set -e

REPORT_ID="$1"
BACKEND_URL="${BACKEND_URL:-http://localhost:8080}"
: "${AUTOQA_USERNAME:=testuser}"
: "${AUTOQA_PASSWORD:=Testpass1234}"

# health
if ! curl -s -o /dev/null -w "%{http_code}" "$BACKEND_URL" | grep -qE "^[2-4][0-9][0-9]$"; then
  echo "❌ Backend 응답 없음: $BACKEND_URL"
  exit 1
fi

# login
if [ -z "$AUTOQA_TOKEN" ]; then
  echo "[login] username=$AUTOQA_USERNAME"
  LOGIN_RESPONSE=$(curl -s -X POST "$BACKEND_URL/api/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"username\":\"$AUTOQA_USERNAME\",\"password\":\"$AUTOQA_PASSWORD\"}")
  AUTOQA_TOKEN=$(echo "$LOGIN_RESPONSE" | grep -o '"accessToken":"[^"]*"' | head -1 | cut -d'"' -f4)
  if [ -z "$AUTOQA_TOKEN" ]; then
    echo "❌ Login 실패: $LOGIN_RESPONSE"; exit 1
  fi
  echo "  ✓ token=${AUTOQA_TOKEN:0:30}..."
fi

# 자동 픽 — 발급된 시나리오 있는 보고서 + reset_count < 2
if [ -z "$REPORT_ID" ]; then
  echo "[pick] 발급된 시나리오 있는 보고서 자동 선택"
  export BACKEND_URL AUTOQA_TOKEN
  REPORT_ID=$(PYTHONIOENCODING=utf-8 python -c "
import json, os, sys, urllib.request, urllib.error
BASE = os.environ['BACKEND_URL']
TOKEN = os.environ['AUTOQA_TOKEN']

def get(p):
    req = urllib.request.Request(BASE + p, headers={'Authorization': f'Bearer {TOKEN}'})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())

reports = (get('/api/qa/reports').get('data') or [])
for r in reports:
    rid = r['report_id']
    try:
        scenarios = get(f'/api/qa/reports/{rid}/scenarios').get('data') or []
    except urllib.error.HTTPError:
        continue
    issued = [s for s in scenarios if (s.get('jira_issue_key') or '').strip()]
    if issued:
        sys.stdout.write(rid)
        sys.exit(0)
")
  if [ -z "$REPORT_ID" ]; then
    echo "❌ 발급된 시나리오 있는 보고서를 찾지 못함. 먼저 ./test-jira-bulk.sh 로 발급 후 재시도."
    exit 1
  fi
  echo "  ✓ 선택됨: reportId=$REPORT_ID"
fi

# reset
echo "[reset] DELETE /api/qa/reports/$REPORT_ID/jira-issues"
RESPONSE=$(curl -s -X DELETE "$BACKEND_URL/api/qa/reports/$REPORT_ID/jira-issues" \
  -H "Authorization: Bearer $AUTOQA_TOKEN")

echo ""
echo "=========== 결과 ==========="
echo "$RESPONSE" | PYTHONIOENCODING=utf-8 python -c "
import json, sys
try:
    payload = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.stdin.seek(0); print(sys.stdin.read()); sys.exit(1)
if not payload.get('success'):
    print('❌ 초기화 실패:'); print(json.dumps(payload, ensure_ascii=False, indent=2)); sys.exit(1)
d = payload.get('data') or {}
print(f'✓ 발급 초기화 완료')
print(f'  reportId         : {d.get(\"reportId\")}')
print(f'  비워진 시나리오   : {d.get(\"clearedScenarioCount\")}건')
print(f'  resetCount       : {d.get(\"resetCount\")} / 2')
print()
prev = d.get('previousKeys') or []
if prev:
    print(f'⚠ Jira 에 살아있을 수 있는 이전 이슈들 ({len(prev)}건) — 직접 close 권장:')
    for k in prev:
        print(f'   - {k}')
"
