// 조회 부하 — DB 인덱스/N+1 + Redis 응답 성능 검증용.
// 20 → 50 VU 로 ramp-up, 3분 sustained.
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
    'http_req_duration{endpoint:reports-list}': ['p(95)<1000'],
    'http_req_duration{endpoint:scenarios}':    ['p(95)<300'],
  },
};

const BASE_URL  = __ENV.BASE_URL  || 'http://localhost:8080';
// Windows 가 USERNAME 환경변수를 시스템 사용자명으로 자동 세팅하므로 K6_USERNAME 사용
const USERNAME  = __ENV.K6_USERNAME || 'testuser';
const PASSWORD  = __ENV.K6_PASSWORD || 'Testpass1234';
const REPORT_ID = __ENV.REPORT_ID   || 'test-scenarios-001';   // 사전에 Redis 에 데이터 넣어둘 것

export function setup() {
  return { token: login(BASE_URL, USERNAME, PASSWORD) };
}

export default function (data) {
  const headers = authHeaders(data.token);

  // 1) 보고서 리스트 (DB)
  http.get(`${BASE_URL}/api/qa/reports`, {
    headers,
    tags: { endpoint: 'reports-list' },
  });

  // 2) 시나리오 조회 (Redis)
  const res = http.get(
    `${BASE_URL}/api/qa/reports/${REPORT_ID}/scenarios-preview`,
    { headers, tags: { endpoint: 'scenarios' } }
  );

  check(res, {
    'scenarios 200': (r) => r.status === 200,
  });

  sleep(0.5);
}
