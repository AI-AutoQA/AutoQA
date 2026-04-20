import { Client } from '@stomp/stompjs'
import SockJS from 'sockjs-client'

/**
 * STOMP 클라이언트를 생성한다.
 * Spring Boot의 SockJS 엔드포인트(/ws)에 연결하며,
 * 구독 경로 형식: /topic/jobs/{jobId}/logs
 */
export function createStompClient(): Client {
  return new Client({
    // SockJS를 WebSocket 팩토리로 사용 (Spring SockJS 엔드포인트 호환)
    webSocketFactory: () => new SockJS('/ws') as unknown as WebSocket,
    reconnectDelay: 5000,
  })
}
