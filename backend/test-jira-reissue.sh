#!/usr/bin/env bash
# test-jira-reissue.sh — 시나리오 단위 Jira 이슈 재발급 테스트 (자동 픽)
#
# 사용:
#   ./test-jira-reissue.sh             # 자동: 이미 발급된 시나리오 1개 찾아서 reissue
#   ./test-jira-reissue.sh <scenarioId>
#
# 환경변수 (옵션):
#   BACKEND_URL=http://localhost:8080
#   AUTOQA_TOKEN=xxx
#   AUTOQA_USERNAME / AUTOQA_PASSWORD (default: testuser / Testpass1234)

set -e

SCENARIO_ID="$1"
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

# 자동 픽 — 이미 발급된 시나리오 (jira_issue_key 있음, reissue_count < 3)
if [ -z "$SCENARIO_ID" ]; then
  echo "[pick] 이미 발급된 시나리오 자동 선택"
  export BACKEND_URL AUTOQA_TOKEN
  SCENARIO_ID=$(PYTHONIOENCODING=utf-8 python -c "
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
    for s in scenarios:
        key = (s.get('jira_issue_key') or '').strip()
        rc = s.get('jira_reissue_count') or 0
        if key and rc < 3:
            sys.stdout.write(str(s['scenario_id']))
            sys.exit(0)
")
  if [ -z "$SCENARIO_ID" ]; then
    echo "❌ 발급된 시나리오 (reissue 가능한 것) 를 찾지 못함."
    echo "   먼저 ./test-jira-issue.sh 또는 ./test-jira-bulk.sh 로 발급 후 재시도."
    exit 1
  fi
  echo "  ✓ 선택됨: scenarioId=$SCENARIO_ID"
fi

# reissue
echo "[reissue] POST /api/qa/scenarios/$SCENARIO_ID/jira-issue/reissue"
RESPONSE=$(curl -s -X POST "$BACKEND_URL/api/qa/scenarios/$SCENARIO_ID/jira-issue/reissue" \
  -H "Authorization: Bearer $AUTOQA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}')

echo ""
echo "=========== 결과 ==========="
echo "$RESPONSE" | PYTHONIOENCODING=utf-8 python -c "
import json, sys
try:
    payload = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.stdin.seek(0); print(sys.stdin.read()); sys.exit(1)
if not payload.get('success'):
    print('❌ 재발급 실패:'); print(json.dumps(payload, ensure_ascii=False, indent=2)); sys.exit(1)
d = payload.get('data') or {}
print(f'✓ 재발급 완료')
print(f'  이전 키 (Jira 에 그대로 남음): {d.get(\"previousKey\")}')
print(f'  새 키                        : {d.get(\"key\")}')
print(f'  URL                          : {d.get(\"url\")}')
print(f'  reissueCount                 : {d.get(\"reissueCount\")} / 3')
print()
print(f'⚠ Jira 에 이전 이슈 ({d.get(\"previousKey\")}) 가 살아있다면 직접 close 권장')
"
