// WebSocket 동시 연결 부하 — 데모 시 다수 사용자 동시 시청 시나리오 검증용.
// SockJS WebSocket 경로 직접 hit (/ws/{server}/{session}/websocket). STOMP 프레임은 보내지 않고
// 연결 수용 능력만 측정. 각 가상 사용자 = 한 사람 = 한 WebSocket 연결.
import ws from 'k6/ws';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '30s', target: 50 },     // 50 동시 연결
    { duration: '1m',  target: 200 },    // 200 동시 연결
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    ws_connecting: ['p(95)<2000'],       // upgrade 응답 2초 이내
    checks: ['rate>0.95'],               // 95% 이상 연결 성공
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
const WS_BASE = BASE_URL.replace(/^http(s?):/, 'ws$1:');

export default function () {
  const serverId = Math.floor(Math.random() * 1000);
  const sessionId = Math.random().toString(36).substring(2, 10);
  const url = `${WS_BASE}/ws/${serverId}/${sessionId}/websocket`;

  const res = ws.connect(url, {}, function (socket) {
    socket.on('open', () => {
      // 10초 동안 연결 유지 (실제 사용자가 화면 보고 있는 상황 모사)
      socket.setTimeout(() => socket.close(), 10000);
    });
    socket.on('error', (e) => {
      // 의도된 close 는 무시
      if (!e || !e.error) return;
      console.error(`ws error: ${e.error()}`);
    });
  });

  check(res, {
    'ws upgrade 101': (r) => r && r.status === 101,
  });

  // 다음 iteration 까지 약간 대기 (포트 회수)
  sleep(1);
}
