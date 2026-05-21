// Smoke test — 5 VU × 30s. 기본 동작 확인용.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { login, authHeaders } from './lib/auth.js';

export const options = {
  vus: 5,
  duration: '30s',
  thresholds: {
    http_req_failed: ['rate<0.01'],          // 실패율 1% 미만
    http_req_duration: ['p(95)<500'],        // 전체 p95 500ms 미만
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
// Windows 가 USERNAME 환경변수를 시스템 사용자명으로 자동 세팅하므로 K6_USERNAME 사용
const USERNAME = __ENV.K6_USERNAME || 'testuser';
const PASSWORD = __ENV.K6_PASSWORD || 'Testpass1234';

export function setup() {
  const token = login(BASE_URL, USERNAME, PASSWORD);
  return { token };
}

export default function (data) {
  const headers = authHeaders(data.token);

  const res = http.get(`${BASE_URL}/api/qa/reports`, {
    headers,
    tags: { endpoint: 'reports-list' },
  });

  check(res, { 'reports-list 200': (r) => r.status === 200 });

  sleep(1);
}
