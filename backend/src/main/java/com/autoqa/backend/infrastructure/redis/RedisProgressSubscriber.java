package com.autoqa.backend.infrastructure.redis;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;

@Slf4j
@Component
@RequiredArgsConstructor
public class RedisProgressSubscriber implements MessageListener {

    private final SimpMessagingTemplate messagingTemplate;

    @Override
    public void onMessage(Message message, byte[] pattern) {
        String channel = new String(message.getChannel());
        String body = new String(message.getBody());
        // channel 형태: autoqa:progress:{jobId}
        String jobId = channel.replace(RedisConfig.PROGRESS_CHANNEL_PREFIX, "");
        log.debug("Redis Pub/Sub relay - job={}", jobId);
        // STOMP 구독 경로: /topic/jobs/{jobId}/logs
        messagingTemplate.convertAndSend("/topic/jobs/" + jobId + "/logs", body);
    }
}
