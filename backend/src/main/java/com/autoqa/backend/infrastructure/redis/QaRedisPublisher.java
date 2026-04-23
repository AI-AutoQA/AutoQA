package com.autoqa.backend.infrastructure.redis;

import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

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

    public void publishAnalyze(String jobId, Object event) {
        publish("qa:" + jobId + ":analyze", event);
    }

    public void publishExecute(String jobId, Object event) {
        publish("qa:" + jobId + ":execute", event);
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
