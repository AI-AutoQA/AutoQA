package com.autoqa.backend.infrastructure.redis;

import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * qa:* 채널 구독 → STOMP /topic/qa/... 로 릴레이.
 *
 * terminal event(*_DONE / *_FAILED) 는 SQS 결과 큐가 source of truth 이므로
 * 이 Subscriber 는 진행률/상태 전파만 담당한다.
 *
 * 채널 → STOMP 매핑:
 *   qa:report:{reportId}:page-discover         → /topic/qa/report/{reportId}/page-discover
 *   qa:report:{reportId}:scenario-generate     → /topic/qa/report/{reportId}/scenario-generate
 *   qa:report:{reportId}:execute               → /topic/qa/report/{reportId}/execute
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class QaRedisSubscriber implements MessageListener {

    private final SimpMessagingTemplate messagingTemplate;

    @Override
    public void onMessage(Message message, byte[] pattern) {
        String channel = new String(message.getChannel());
        String body = new String(message.getBody());

        log.debug("QA Redis received channel={}", channel);

        String stompDest = resolveStompDestination(channel);
        if (stompDest != null) {
            messagingTemplate.convertAndSend(stompDest, body);
            log.debug("QA Redis relay: {} → {}", channel, stompDest);
        }
    }

    /**
     * Redis 채널명 → STOMP destination 변환.
     */
    private String resolveStompDestination(String channel) {
        if (!channel.startsWith("qa:")) {
            return null;
        }
        String rest = channel.substring("qa:".length());

        if (rest.startsWith("report:")) {
            String inner = rest.substring("report:".length());
            int colon = inner.indexOf(':');
            if (colon > 0) {
                String reportId = inner.substring(0, colon);
                String suffix = inner.substring(colon + 1);
                return "/topic/qa/report/" + reportId + "/" + suffix;
            }
            return "/topic/qa/" + rest.replace(":", "/");
        }

        int lastColon = rest.lastIndexOf(':');
        if (lastColon > 0) {
            String jobId = rest.substring(0, lastColon);
            String suffix = rest.substring(lastColon + 1);
            return "/topic/qa/" + jobId + "/" + suffix;
        }
        return "/topic/qa/" + rest;
    }
}
