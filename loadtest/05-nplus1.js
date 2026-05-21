// N+1 검증용 — 시드된 reportId 들 대상으로 scenarios 목록 + steps 목록 호출.
// listScenariosByReport: toScenarioResponse 가 s.getPage().getId() 호출 → LAZY trigger N+1
// listStepsByScenario:   toStepResponse  가 s.getScenario().getId() 호출 → LAZY trigger N+1
import http from 'k6/http';
import { check, sleep } from 'k6';
import { login, authHeaders } from './lib/auth.js';

export const options = {
  stages: [
    { duration: '20s',  target: 10 },
    { duration: '1m30s', target: 25 },
    { duration: '20s',  target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'],
    'http_req_duration{endpoint:report-scenarios}': ['p(95)<1000'],
    'http_req_duration{endpoint:scenario-steps}':   ['p(95)<1000'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
const USERNAME = __ENV.K6_USERNAME || 'testuser';
const PASSWORD = __ENV.K6_PASSWORD || 'Testpass1234';

// 시드된 reportId 범위: seed-000001 ~ seed-000100
function randomSeedReportId() {
  const n = Math.floor(Math.random() * 100) + 1;
  return `seed-${String(n).padStart(6, '0')}`;
}

export function setup() {
  return { token: login(BASE_URL, USERNAME, PASSWORD) };
}

export default function (data) {
  const headers = authHeaders(data.token);
  const reportId = randomSeedReportId();

  // 1) /reports/{id}/scenarios — N+1 발생 endpoint
  //    각 시나리오마다 LAZY page 로딩 (1차 캐시 덕에 page 수만큼)
  const scRes = http.get(`${BASE_URL}/api/qa/reports/${reportId}/scenarios`, {
    headers,
    tags: { endpoint: 'report-scenarios' },
  });
  check(scRes, { 'scenarios 200': (r) => r.status === 200 });

  // 응답에서 첫 시나리오 ID 뽑아 steps 도 조회 (또 다른 N+1)
  let scenarioId = null;
  try {
    const arr = JSON.parse(scRes.body).data;
    if (Array.isArray(arr) && arr.length > 0) {
      scenarioId = arr[0].scenarioId ?? arr[0].scenario_id;
    }
  } catch (_e) { /* skip */ }

  if (scenarioId) {
    const stRes = http.get(`${BASE_URL}/api/qa/scenarios/${scenarioId}/steps`, {
      headers,
      tags: { endpoint: 'scenario-steps' },
    });
    check(stRes, { 'steps 200': (r) => r.status === 200 });
  }

  sleep(0.5);
}
