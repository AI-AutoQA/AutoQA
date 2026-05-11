// 공통 — 로그인 → accessToken 반환
import http from 'k6/http';
import { check, fail } from 'k6';

export function login(baseUrl, username, password) {
  const res = http.post(
    `${baseUrl}/api/auth/login`,
    JSON.stringify({ username, password }),
    {
      headers: { 'Content-Type': 'application/json' },
      tags: { endpoint: 'auth-login' },
    }
  );
  const ok = check(res, { 'login 200': (r) => r.status === 200 });
  if (!ok) {
    fail(`login failed status=${res.status} body=${res.body}`);
  }
  return JSON.parse(res.body).data.accessToken;
}

export function authHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}
