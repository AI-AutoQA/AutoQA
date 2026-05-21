#!/usr/bin/env bash
# 시드된 qa_report 들의 report_json 컬럼을 큰 JSON 으로 UPDATE.
# Projection 효과 측정용 — Projection 안 쓰면 응답 크기 폭증, 쓰면 그대로.
# usage: bash db-seed-reportjson.sh [SIZE_KB]
set -eu
export MSYS_NO_PATHCONV=1

SIZE_KB=${1:-50}
SIZE_BYTES=$((SIZE_KB * 1024))

echo "==> Updating report_json on seed rows (size=${SIZE_KB}KB each)"

docker exec -i postgres psql -U autoqa -d autoqa <<SQL
UPDATE qa_report
SET report_json = ('{"data":"' || repeat('x', ${SIZE_BYTES}) || '"}')::json
WHERE report_id LIKE 'seed-%';

ANALYZE qa_report;

SELECT
  COUNT(*) AS rows,
  ROUND(AVG(length(report_json::text))::numeric, 0) AS avg_json_bytes,
  ROUND(SUM(length(report_json::text))::numeric / 1024 / 1024, 2) AS total_json_mb
FROM qa_report
WHERE report_id LIKE 'seed-%';
SQL

echo "==> Done. (NULL 로 되돌리려면: UPDATE qa_report SET report_json = NULL WHERE report_id LIKE 'seed-%';)"
