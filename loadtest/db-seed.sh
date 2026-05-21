#!/usr/bin/env bash
# qa_report / qa_page / qa_scenario / qa_step 에 가짜 데이터 INSERT.
# 인덱스/N+1 효과 측정용. usage: bash db-seed.sh [REPORTS] [PAGES_PER] [SCENARIOS_PER] [STEPS_PER]
set -eu

export MSYS_NO_PATHCONV=1

REPORTS=${1:-100}
PAGES_PER=${2:-3}
SCENARIOS_PER=${3:-5}
STEPS_PER=${4:-10}

USER_ID=${USER_ID:-1}

echo "==> Seeding DB"
echo "    reports=${REPORTS}, pages_per=${PAGES_PER}, scenarios_per=${SCENARIOS_PER}, steps_per=${STEPS_PER}"
echo "    total: $((REPORTS)) reports, $((REPORTS * PAGES_PER)) pages, $((REPORTS * PAGES_PER * SCENARIOS_PER)) scenarios, $((REPORTS * PAGES_PER * SCENARIOS_PER * STEPS_PER)) steps"

docker exec -i postgres psql -U autoqa -d autoqa <<SQL
-- 기존 시드 데이터 정리
DELETE FROM qa_step WHERE step_name LIKE 'seed-%';
DELETE FROM qa_scenario WHERE scenario_name LIKE 'seed-%';
DELETE FROM qa_page WHERE page_url LIKE 'https://seed-%';
DELETE FROM qa_report WHERE report_id LIKE 'seed-%';

-- 1) reports
INSERT INTO qa_report (report_id, user_id, summary, total_scenarios, success_count, fail_count, duration, test_browser, page_url, report_json, graph, created_at)
SELECT
  'seed-' || lpad(r::text, 6, '0'),
  ${USER_ID},
  'seed-summary-' || r,
  ${PAGES_PER} * ${SCENARIOS_PER},
  3, 2, 120, 'chromium',
  'https://seed-' || r || '.example.com',
  NULL, NULL,
  NOW() - (r || ' minutes')::interval
FROM generate_series(1, ${REPORTS}) r;

-- 2) pages
INSERT INTO qa_page (report_id, page_url, status, image_url, page_report)
SELECT
  r.report_id,
  'https://seed-' || r.report_id || '-page-' || p,
  'ANALYZED',
  'https://seed-img.example.com/' || p,
  NULL
FROM qa_report r
CROSS JOIN generate_series(1, ${PAGES_PER}) p
WHERE r.report_id LIKE 'seed-%';

-- 3) scenarios
INSERT INTO qa_scenario (page_id, scenario_name, scenario_index, video_url, summary, status, success_count, fail_count, created_at)
SELECT
  p.page_id,
  'seed-scenario-' || p.page_id || '-' || s,
  s - 1,
  'https://seed-video.example.com/' || s,
  'seed scenario ' || s,
  'COMPLETED',
  3, 1,
  NOW()
FROM qa_page p
CROSS JOIN generate_series(1, ${SCENARIOS_PER}) s
WHERE p.page_url LIKE 'https://seed-%';

-- 4) steps
INSERT INTO qa_step (scenario_id, step_name, step_order, action_type, target, expected_result, status, log, image_url, duration_ms, created_at)
SELECT
  sc.scenario_id,
  'seed-step-' || sc.scenario_id || '-' || st,
  st - 1,
  'click',
  '#button-' || st,
  'visible',
  'PASSED',
  'ok',
  'https://seed-img.example.com/step-' || st,
  100 + st * 10,
  NOW()
FROM qa_scenario sc
CROSS JOIN generate_series(1, ${STEPS_PER}) st
WHERE sc.scenario_name LIKE 'seed-%';

-- ANALYZE 통계 갱신 (옵티마이저가 정확한 plan 선택하도록)
ANALYZE qa_report;
ANALYZE qa_page;
ANALYZE qa_scenario;
ANALYZE qa_step;

-- 결과 카운트
SELECT 'qa_report' AS table_name, COUNT(*) FROM qa_report
UNION ALL SELECT 'qa_page',     COUNT(*) FROM qa_page
UNION ALL SELECT 'qa_scenario', COUNT(*) FROM qa_scenario
UNION ALL SELECT 'qa_step',     COUNT(*) FROM qa_step;
SQL

echo "==> Done."
