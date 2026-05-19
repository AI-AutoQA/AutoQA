#!/usr/bin/env bash
# test-jira-bulk.sh — 보고서의 실패 시나리오 일괄 Jira 발급 (비동기 + 폴링)
#
# 사용:
#   ./test-jira-bulk.sh             # reportId 자동 픽 (실패 시나리오 있는 가장 최근 보고서)
#   ./test-jira-bulk.sh <reportId>  # 명시
#
# 동작:
#   - reportId 미명시: GET /api/qa/reports → fail_count+partial_count>0 인 가장 최근 보고서 자동 선택
#   - 첫 실행: prompt 로 base_url/project_key/issue_type 받아 ~/.autoqa-test-creds 저장
#   - 다음 실행: 저장된 값 자동 사용
#
# 환경변수 (옵션):
#   BACKEND_URL=http://localhost:8080
#   AUTOQA_TOKEN=xxx (이미 발급된 JWT — login 스킵)
#   AUTOQA_USERNAME / AUTOQA_PASSWORD (default: testuser / Testpass1234)

set -e

REPORT_ID="$1"

BACKEND_URL="${BACKEND_URL:-http://localhost:8080}"
CREDS_FILE="$HOME/.autoqa-test-creds"

: "${AUTOQA_USERNAME:=testuser}"
: "${AUTOQA_PASSWORD:=Testpass1234}"

# 캐시 로드 (있으면)
if [ -f "$CREDS_FILE" ]; then
  # shellcheck disable=SC1090
  source "$CREDS_FILE"
fi

# health
if ! curl -s -o /dev/null -w "%{http_code}" "$BACKEND_URL" | grep -qE "^[2-4][0-9][0-9]$"; then
  echo "❌ Backend 응답 없음: $BACKEND_URL"
  exit 1
fi

# 1. JWT 발급
if [ -z "$AUTOQA_TOKEN" ]; then
  echo "[login] username=$AUTOQA_USERNAME"
  LOGIN_RESPONSE=$(curl -s -X POST "$BACKEND_URL/api/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"username\":\"$AUTOQA_USERNAME\",\"password\":\"$AUTOQA_PASSWORD\"}")
  AUTOQA_TOKEN=$(echo "$LOGIN_RESPONSE" | grep -o '"accessToken":"[^"]*"' | head -1 | cut -d'"' -f4)
  if [ -z "$AUTOQA_TOKEN" ]; then
    echo "❌ Login 실패: $LOGIN_RESPONSE"
    exit 1
  fi
  echo "  ✓ token=${AUTOQA_TOKEN:0:30}..."
fi

# reportId 자동 픽 (미명시 시) — 미발급 FAILED/PARTIAL 시나리오가 있는 가장 최근 보고서
if [ -z "$REPORT_ID" ]; then
  echo "[pick] reportId 자동 선택 (미발급 실패 시나리오 있는 보고서)"
  export BACKEND_URL AUTOQA_TOKEN
  PICK_OUTPUT=$(PYTHONIOENCODING=utf-8 python -c "
import json, os, sys, urllib.request, urllib.error

BASE = os.environ['BACKEND_URL']
TOKEN = os.environ['AUTOQA_TOKEN']

def get(path):
    req = urllib.request.Request(BASE + path, headers={'Authorization': f'Bearer {TOKEN}'})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())

reports = (get('/api/qa/reports').get('data') or [])
print(f'DEBUG total_reports={len(reports)}', file=sys.stderr)

candidates = [r for r in reports if (r.get('fail_count') or 0) + (r.get('partial_count') or 0) > 0]
candidates.sort(key=lambda r: r.get('created_at') or '', reverse=True)
print(f'DEBUG fail_partial_reports={len(candidates)}', file=sys.stderr)

for r in candidates:
    rid = r['report_id']
    fail = r.get('fail_count') or 0
    partial = r.get('partial_count') or 0
    try:
        scenarios = get(f'/api/qa/reports/{rid}/scenarios').get('data') or []
    except urllib.error.HTTPError as e:
        print(f'DEBUG report={rid} scenarios fetch failed: {e}', file=sys.stderr)
        continue
    def has_failure(s):
        status = (s.get('status') or '').upper()
        if status in ('PASSED', 'SKIPPED'):
            return False
        fc = s.get('fail_count') or 0
        pc = s.get('partial_count') or 0
        return fc + pc > 0
    eligible = [s for s in scenarios if has_failure(s) and not (s.get('jira_issue_key') or '').strip()]
    issued = [s for s in scenarios if has_failure(s) and (s.get('jira_issue_key') or '').strip()]
    print(f'DEBUG report={rid} fail+partial={fail+partial} 미발급={len(eligible)} 이미발급={len(issued)}', file=sys.stderr)
    if eligible:
        sys.stdout.write(rid)
        sys.exit(0)
")
  REPORT_ID="$PICK_OUTPUT"

  if [ -z "$REPORT_ID" ]; then
    echo ""
    echo "❌ 미발급 실패 시나리오를 가진 보고서를 찾지 못함."
    echo "   위 DEBUG 로그 확인:"
    echo "   - total_reports=0 → testuser 가 소유한 보고서 자체가 없음. QA 실행 먼저 필요"
    echo "   - fail_partial_reports=0 → 모든 보고서가 다 통과만 함"
    echo "   - 모든 report 의 미발급=0 → 이미 다 Jira 발급됨"
    echo ""
    echo "재테스트 하려면:"
    echo "   1. 기존 시나리오의 jira_issue_key 를 DB 에서 NULL 로 리셋"
    echo "      psql -d autoqa -c \"UPDATE qa_scenario SET jira_issue_key=NULL WHERE jira_issue_key IS NOT NULL LIMIT 5;\""
    echo "   2. 또는 새 QA 실행"
    exit 1
  fi
  echo "  ✓ 선택됨: reportId=$REPORT_ID"
fi

# 헬퍼
call_bulk() {
  curl -s -X POST "$BACKEND_URL/api/qa/reports/$REPORT_ID/jira-issues-bulk" \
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

call_status() {
  curl -s -X GET "$BACKEND_URL/api/qa/jira-bulk-jobs/$1" \
    -H "Authorization: Bearer $AUTOQA_TOKEN"
}

# 캐시된 3개 필드 body 생성
build_body_with_creds() {
  export JIRA_BASE_URL JIRA_PROJECT_KEY JIRA_ISSUE_TYPE
  PYTHONIOENCODING=utf-8 python -c "
import json, os, sys
sys.stdout.write(json.dumps({
    'base_url': os.environ['JIRA_BASE_URL'],
    'project_key': os.environ['JIRA_PROJECT_KEY'],
    'issue_type': os.environ['JIRA_ISSUE_TYPE']
}, ensure_ascii=False))
"
}

# 캐시 prompt + 저장
prompt_and_save_creds() {
  printf "  base_url (예: https://garoo112.atlassian.net): "
  read -r JIRA_BASE_URL
  printf "  project_key (예: AUTO): "
  read -r JIRA_PROJECT_KEY
  printf "  issue_type [Task]: "
  read -r JIRA_ISSUE_TYPE
  JIRA_ISSUE_TYPE="${JIRA_ISSUE_TYPE:-Task}"

  cat > "$CREDS_FILE" <<EOF
JIRA_BASE_URL="$JIRA_BASE_URL"
JIRA_PROJECT_KEY="$JIRA_PROJECT_KEY"
JIRA_ISSUE_TYPE="$JIRA_ISSUE_TYPE"
EOF
  chmod 600 "$CREDS_FILE"
  echo "  ✓ 저장됨: $CREDS_FILE"
}

# user 등록 prompt
prompt_user_creds() {
  echo ""
  echo "Atlassian 계정 등록 (최초 1회):"
  printf "  email: "
  read -r JIRA_EMAIL
  printf "  api_token: "
  read -r JIRA_API_TOKEN

  export JIRA_EMAIL JIRA_API_TOKEN
  REG_BODY=$(PYTHONIOENCODING=utf-8 python -c "
import json, os, sys
sys.stdout.write(json.dumps({'email': os.environ['JIRA_EMAIL'], 'api_token': os.environ['JIRA_API_TOKEN']}, ensure_ascii=False))
")
  REG_RESP=$(call_register "$REG_BODY")
  if ! echo "$REG_RESP" | grep -q '"success":true'; then
    echo "  ❌ 등록 실패: $REG_RESP"
    exit 1
  fi
  echo "  ✓ Atlassian 계정 등록 완료"
}

# 2. 트리거 — 빈 body 부터
echo "[bulk] POST /api/qa/reports/$REPORT_ID/jira-issues-bulk"
RESPONSE=$(call_bulk '{}')

# 에러 메시지 추출
ERR_MSG=$(echo "$RESPONSE" | grep -o '"message":"[^"]*"' | head -1 | cut -d'"' -f4)

# 케이스: Jira 연동 안 됨 → 등록 후 재시도
if echo "$ERR_MSG" | grep -q "Jira 연동 필요"; then
  echo "  ✗ $ERR_MSG"
  prompt_user_creds
  echo ""
  echo "[bulk] 재시도"
  RESPONSE=$(call_bulk '{}')
  ERR_MSG=$(echo "$RESPONSE" | grep -o '"message":"[^"]*"' | head -1 | cut -d'"' -f4)
fi

# 케이스: 보고서 첫 발급 — 3개 필드 필요
if echo "$ERR_MSG" | grep -q "base_url\|project_key"; then
  if [ -n "$JIRA_BASE_URL" ] && [ -n "$JIRA_PROJECT_KEY" ] && [ -n "$JIRA_ISSUE_TYPE" ]; then
    echo "  ✗ 보고서 첫 발급 — 캐시된 값 사용"
    BODY=$(build_body_with_creds)
  else
    echo "  ✗ $ERR_MSG"
    echo ""
    echo "보고서 발급 정보 입력 (캐시에 저장됨):"
    prompt_and_save_creds
    BODY=$(build_body_with_creds)
  fi
  echo "[bulk] 재시도 (base_url/project_key/issue_type)"
  RESPONSE=$(call_bulk "$BODY")
fi

# 케이스: 진행 중 (409)
if echo "$RESPONSE" | grep -q "이미 진행 중"; then
  echo "❌ 이미 진행 중인 일괄 발급이 있습니다. 잠시 후 다시 시도."
  exit 1
fi

# job_id 파싱
JOB_ID=$(echo "$RESPONSE" | grep -o '"job_id":"[^"]*"' | head -1 | cut -d'"' -f4)
TOTAL=$(echo "$RESPONSE" | grep -o '"total":[0-9]*' | head -1 | cut -d':' -f2)

if [ -z "$JOB_ID" ]; then
  echo "❌ 트리거 실패:"
  echo "$RESPONSE"
  exit 1
fi

echo "  ✓ job_id=$JOB_ID, total=$TOTAL"
echo ""

# 3. 폴링
echo "[poll] 2초마다 진행 상태 조회..."
while true; do
  STATUS_RESP=$(call_status "$JOB_ID")
  STATUS=$(echo "$STATUS_RESP" | grep -o '"status":"[^"]*"' | head -1 | cut -d'"' -f4)
  DONE=$(echo "$STATUS_RESP" | grep -o '"done":[0-9]*' | head -1 | cut -d':' -f2)

  printf "\r  진행: %s / %s [%s]   " "$DONE" "$TOTAL" "$STATUS"

  if [ "$STATUS" = "COMPLETED" ]; then
    echo ""
    break
  fi
  if [ -z "$STATUS" ]; then
    echo ""
    echo "❌ 상태 조회 실패: $STATUS_RESP"
    exit 1
  fi
  sleep 2
done

# 4. 결과 출력
echo ""
echo "=========== 결과 ==========="
echo "$STATUS_RESP" | PYTHONIOENCODING=utf-8 python -c "
import json, sys
try:
    payload = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.stdin.seek(0); print(sys.stdin.read()); sys.exit(1)
d = payload.get('data') or {}
print(f'job_id      : {d.get(\"job_id\")}')
print(f'status      : {d.get(\"status\")}')
print(f'total       : {d.get(\"total\")}')
print(f'success     : {d.get(\"success_count\")}')
print(f'skipped     : {d.get(\"skipped_count\")}')
print(f'failed      : {d.get(\"failed_count\")}')
print()
print('시나리오별 결과:')
for r in d.get('results') or []:
    sid = r.get('scenario_id')
    s = r.get('status')
    key = r.get('key') or '-'
    err = r.get('error') or ''
    if s == 'SUCCESS':
        print(f'  ✓ scenario {sid}: {key}  →  {r.get(\"url\")}')
    elif s == 'SKIPPED':
        print(f'  ↺ scenario {sid}: {key} (이미 발급됨)')
    else:
        print(f'  ✗ scenario {sid}: FAILED — {err[:100]}')
"
