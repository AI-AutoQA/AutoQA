package com.autoqa.backend.infrastructure.websocket;

import lombok.RequiredArgsConstructor;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;

/**
 * Redis Pub/Sub 메시지를 STOMP 토픽으로 relay한다.
 * 구독 경로: /topic/jobs/{jobId}/logs
 */
@Service
@RequiredArgsConstructor
public class ProgressWebSocketHandler {

    private final SimpMessagingTemplate messagingTemplate;

    public void sendToJob(String jobId, String payload) {
        messagingTemplate.convertAndSend("/topic/jobs/" + jobId + "/logs", payload);
    }
}
