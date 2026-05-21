package com.autoqa.backend.infrastructure.redis;

import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/**
 * QA 파이프라인 이벤트 발행.
 *
 * 채널 규약: qa:report:{reportId}:{stage}
 *   stage: page-discover, page-element-discover, scenario-generate, execute
 *
 * QaRedisSubscriber가 해당 채널을 구독하여 STOMP /topic/qa/report/{reportId}/{stage} 로 릴레이.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class QaRedisPublisher {

    private final StringRedisTemplate stringRedisTemplate;
    private final ObjectMapper objectMapper;

    public void publishReportPageDiscover(String reportId, Object event) {
        publish("qa:report:" + reportId + ":page-discover", event);
    }

    public void publishReportElementDiscover(String reportId, Object event) {
        publish("qa:report:" + reportId + ":page-element-discover", event);
    }

    public void publishReportScenarioGenerate(String reportId, Object event) {
        publish("qa:report:" + reportId + ":scenario-generate", event);
    }

    public void publishReportExecute(String reportId, Object event) {
        publish("qa:report:" + reportId + ":execute", event);
    }

    private void publish(String channel, Object event) {
        try {
            String payload = objectMapper.writeValueAsString(event);
            stringRedisTemplate.convertAndSend(channel, payload);
            log.debug("QA Redis published to {}", channel);
        } catch (Exception e) {
            log.error("QA Redis publish failed on channel {}: {}", channel, e.getMessage(), e);
        }
    }
}
