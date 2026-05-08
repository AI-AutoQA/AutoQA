package com.autoqa.backend.infrastructure.redis;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;

@Slf4j
@Service
@RequiredArgsConstructor
public class QaRedisStateService {

    private static final String KEY_PREFIX = "qa:pipeline:";
    private static final long TTL_HOURS = 24;

    private final StringRedisTemplate stringRedisTemplate;
    private final ObjectMapper objectMapper;
    private final SimpMessagingTemplate messagingTemplate;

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
                    "Pipeline state not found for reportId=" + reportId
                            + ". Pipeline may have expired or not started.");
        }
        return state;
    }

    public void updateAnalysisUrls(String reportId, String briefS3Url, String summaryS3Url, String analysisS3Url) {
        QaPipelineState state = getOrThrow(reportId);
        state.setBriefS3Url(briefS3Url);
        state.setSummaryS3Url(summaryS3Url);
        state.setAnalysisS3Url(analysisS3Url);
        save(state);
    }

    public void updateSuiteUrl(String reportId, String suiteS3Url) {
        QaPipelineState state = getOrThrow(reportId);
        state.setSuiteS3Url(suiteS3Url);
        save(state);
    }

    public void updateResultUrl(String reportId, String resultS3Url) {
        QaPipelineState state = getOrThrow(reportId);
        state.setResultS3Url(resultS3Url);
        save(state);
    }

    public void updateStatus(String reportId, String status) {
        QaPipelineState state = getOrThrow(reportId);
        state.setStatus(status);
        save(state);
    }

    public void updateDetailStage(String reportId, String detailStage, String detailMessage, String detailSource) {
        QaPipelineState state = get(reportId);
        if (state == null) {
            log.debug("Skip detail stage update because pipeline state is missing: reportId={}", reportId);
            return;
        }
        boolean changed = applyDetailStage(state, detailStage, detailMessage, detailSource);
        save(state);
        if (changed) {
            publishDetailStageChanged(state);
        }
    }

    public void saveAndPublishDetailStage(QaPipelineState state, boolean stageChanged) {
        save(state);
        if (stageChanged) {
            publishDetailStageChanged(state);
        }
    }

    /**
     * @return true 면 detailStage 가 실제로 바뀌어 publish 가 필요. false 면 동일 단계 또는 역행이라 무시.
     */
    public boolean applyDetailStage(QaPipelineState state, String detailStage, String detailMessage, String detailSource) {
        if (state == null || detailStage == null || detailStage.isBlank()) {
            return false;
        }
        if (detailStage.equals(state.getDetailStage())) {
            return false;
        }
        boolean isFailure = QaPipelineDetailStage.FAILED.equals(detailStage);
        int newOrder = QaPipelineDetailStage.order(detailStage);
        Integer currentOrder = state.getDetailOrder();
        if (!isFailure && currentOrder != null && newOrder < currentOrder) {
            return false;
        }
        state.setDetailStage(detailStage);
        state.setDetailMessage(
                detailMessage == null || detailMessage.isBlank()
                        ? QaPipelineDetailStage.defaultMessage(detailStage)
                        : detailMessage);
        state.setDetailSource(detailSource);
        // FAILED 일 때는 직전 단계의 detailOrder 를 보존해야 publishDetailStageChanged 가
        // 올바른 토픽(실패 발생 시점의 stage suffix)으로 발행할 수 있다.
        if (!isFailure) {
            state.setDetailOrder(newOrder);
        }
        state.setDetailUpdatedAt(LocalDateTime.now());
        return true;
    }

    public void markFailed(String reportId, String failureReason) {
        QaPipelineState state = getOrThrow(reportId);
        state.setStatus("FAILED");
        state.setFailureReason(failureReason);
        boolean changed = applyDetailStage(state, QaPipelineDetailStage.FAILED, failureReason, "backend");
        save(state);
        if (changed) {
            publishDetailStageChanged(state);
        }
    }

    public void delete(String reportId) {
        stringRedisTemplate.delete(KEY_PREFIX + reportId);
        log.debug("Pipeline state deleted: reportId={}", reportId);
    }

    private void publishDetailStageChanged(QaPipelineState state) {
        if (state == null || state.getDetailStage() == null || state.getDetailStage().isBlank()) {
            return;
        }
        String suffix;
        if (QaPipelineDetailStage.FAILED.equals(state.getDetailStage())) {
            // FAILED 는 직전 단계가 어디였느냐(detailOrder)에 따라 page-discover/scenario-generate/execute 중 결정.
            suffix = QaPipelineDetailStage.suffixFromOrder(state.getDetailOrder());
        } else {
            suffix = QaPipelineDetailStage.topicSuffix(state.getDetailStage());
        }
        if (suffix == null) {
            return;
        }

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("status", state.getStatus());
        data.put("detailStage", state.getDetailStage());
        data.put("detailMessage", state.getDetailMessage());
        data.put("detailSource", state.getDetailSource());
        data.put("detailOrder", state.getDetailOrder());
        data.put("detailUpdatedAt", state.getDetailUpdatedAt());

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("eventType", "PIPELINE_DETAIL_STAGE_CHANGED");
        payload.put("reportId", state.getReportId());
        payload.put("timestamp", LocalDateTime.now());
        payload.put("message", state.getDetailMessage());
        payload.put("data", data);

        String destination = "/topic/qa/report/" + state.getReportId() + "/" + suffix;
        messagingTemplate.convertAndSend(destination, (Object) payload);
        log.debug("Pipeline detail stage sent: reportId={}, detailStage={}, destination={}",
                state.getReportId(), state.getDetailStage(), destination);
    }
}
