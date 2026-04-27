package com.autoqa.backend.infrastructure.redis;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.concurrent.TimeUnit;

@Slf4j
@Service
@RequiredArgsConstructor
public class QaRedisStateService {

    private static final String KEY_PREFIX = "qa:pipeline:";
    private static final long TTL_HOURS = 24;

    private final StringRedisTemplate stringRedisTemplate;
    private final ObjectMapper objectMapper;

    public void save(QaPipelineState state) {
        String key = KEY_PREFIX + state.getReportId();
        try {
            String json = objectMapper.writeValueAsString(state);
            stringRedisTemplate.opsForValue().set(key, json, TTL_HOURS, TimeUnit.HOURS);
            log.debug("Pipeline state saved: reportId={}", state.getReportId());
        } catch (Exception e) {
            throw new RuntimeException("Failed to save pipeline state: " + e.getMessage(), e);
        }
    }

    public QaPipelineState get(String reportId) {
        String key = KEY_PREFIX + reportId;
        String json = stringRedisTemplate.opsForValue().get(key);
        if (json == null) return null;
        try {
            return objectMapper.readValue(json, QaPipelineState.class);
        } catch (Exception e) {
            throw new RuntimeException("Failed to read pipeline state: " + e.getMessage(), e);
        }
    }

    public QaPipelineState getOrThrow(String reportId) {
        QaPipelineState state = get(reportId);
        if (state == null) {
            throw new EntityNotFoundException(
                    "Pipeline state not found for reportId=" + reportId + ". Pipeline may have expired or not started.");
        }
        return state;
    }

    public void updatePages(String reportId, List<QaPipelineState.PageInfo> pages) {
        QaPipelineState state = getOrThrow(reportId);
        state.setPages(pages);
        save(state);
    }

    public void updateS3Url(String reportId, String s3Url) {
        QaPipelineState state = getOrThrow(reportId);
        state.setS3Url(s3Url);
        save(state);
    }

    public void updateStatus(String reportId, String status) {
        QaPipelineState state = getOrThrow(reportId);
        state.setStatus(status);
        save(state);
    }

    public void markFailed(String reportId, String failureReason) {
        QaPipelineState state = getOrThrow(reportId);
        state.setStatus("FAILED");
        state.setFailureReason(failureReason);
        save(state);
    }

    public void delete(String reportId) {
        stringRedisTemplate.delete(KEY_PREFIX + reportId);
        log.debug("Pipeline state deleted: reportId={}", reportId);
    }
}
