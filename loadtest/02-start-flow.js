// /api/qa/start 부하 — Secrets Manager + Redis + SQS 발행이 무거운 endpoint.
// 5 → 15 VU 로 ramp-up, 1.5분 sustained. (Windows 포트 고갈 회피)
import http from 'k6/http';
import { check, sleep } from 'k6';
import { login, authHeaders } from './lib/auth.js';

export const options = {
  stages: [
    { duration: '20s',  target: 5 },
    { duration: '1m30s', target: 15 },
    { duration: '20s',  target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'],
    'http_req_duration{endpoint:start}': ['p(95)<2000'],   // /start 는 무거우므로 2s
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
// Windows 가 USERNAME 환경변수를 시스템 사용자명으로 자동 세팅하므로 K6_USERNAME 사용
const USERNAME = __ENV.K6_USERNAME || 'testuser';
const PASSWORD = __ENV.K6_PASSWORD || 'Testpass1234';

export function setup() {
  return { token: login(BASE_URL, USERNAME, PASSWORD) };
}

export default function (data) {
  const headers = authHeaders(data.token);

  const payload = JSON.stringify({
    page_url: 'https://example.com',
    user_prompt: 'load test scenario',
  });

  const res = http.post(`${BASE_URL}/api/qa/start`, payload, {
    headers,
    tags: { endpoint: 'start' },
  });

  check(res, {
    'start 200': (r) => r.status === 200,
    'has reportId': (r) => {
      try {
        // 백엔드 응답이 snake_case (@JsonProperty("report_id")) — camelCase fallback 도 허용
        const data = JSON.parse(r.body).data || {};
        return (data.report_id ?? data.reportId) !== undefined;
      } catch (_e) {
        return false;
      }
    },
  });

  sleep(0.3);   // Windows 포트 고갈 회피용 페이싱
}
