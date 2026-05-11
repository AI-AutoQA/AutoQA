#!/usr/bin/env bash
# 03-scenarios-read.js 를 돌리기 전, Redis 에 가짜 시나리오 데이터를 넣어두는 헬퍼.
# usage: bash setup-test-data.sh [REPORT_ID]
set -eu

REPORT_ID="${1:-test-scenarios-001}"
REDIS_PASSWORD="${REDIS_PASSWORD:-redis1234}"

echo "==> Seeding test data for reportId=${REPORT_ID}"

docker exec -i redis redis-cli -a "${REDIS_PASSWORD}" SET "qa:pipeline:${REPORT_ID}" \
  '{"reportId":"'"${REPORT_ID}"'","status":"READY_TO_EXECUTE","pageUrl":"https://www.naver.com"}' \
  EX 86400 >/dev/null

docker exec -i redis redis-cli -a "${REDIS_PASSWORD}" SET "qa:scenarios:${REPORT_ID}:meta" \
  '{"suiteId":"LOAD-TEST-SUITE","title":"load test","scenario_count":3}' \
  EX 86400 >/dev/null

docker exec -i redis redis-cli -a "${REDIS_PASSWORD}" SET "qa:scenarios:${REPORT_ID}:scenarios" \
  '[{"scenarioId":"loadtest-001","title":"로그인 검증","preconditions":[{"type":"goto","url":"https://www.naver.com"}],"steps":[{"type":"click"},{"type":"expect","assertion":{"matcher":"toContainURL","value":"/login"}}]},{"scenarioId":"loadtest-002","title":"검색 검증","preconditions":[{"type":"goto","url":"https://www.naver.com"}],"steps":[{"type":"fill","input":{"valueTemplate":"k6"}},{"type":"press","key":"Enter"},{"type":"expect","assertion":{"matcher":"toContainText","value":"k6"}}]},{"scenarioId":"loadtest-003","title":"회원가입 검증","preconditions":[{"type":"goto","url":"https://www.naver.com"}],"steps":[{"type":"click"},{"type":"expect","assertion":{"matcher":"toContainURL","value":"/register"}}]}]' \
  EX 86400 >/dev/null

echo "==> Done. Verify:"
docker exec -i redis redis-cli -a "${REDIS_PASSWORD}" EXISTS "qa:pipeline:${REPORT_ID}" "qa:scenarios:${REPORT_ID}:meta" "qa:scenarios:${REPORT_ID}:scenarios"
