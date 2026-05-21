package com.autoqa.backend.infrastructure.redis;

import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@Component
@RequiredArgsConstructor
public class RedisProgressSubscriber implements MessageListener {

    private final SimpMessagingTemplate messagingTemplate;
    private final QaRedisStateService redisStateService;
    private final ObjectMapper objectMapper;

    @Override
    public void onMessage(Message message, byte[] pattern) {
        String channel = new String(message.getChannel(), StandardCharsets.UTF_8);
        String body = new String(message.getBody(), StandardCharsets.UTF_8);
        // jobId == reportId (QaPageAnalysisService/QaAnalyzeService/QaExecuteService 모두 .jobId(reportId) 로 발행)
        String jobId = channel.replace(RedisConfig.PROGRESS_CHANNEL_PREFIX, "");

        log.debug("Redis Pub/Sub relay - job={}", jobId);
        updateDetailStageFromPlaywrightEvent(jobId, body);
        persistAnalysisGraphIfPresent(jobId, body);
        appendAnalysisPageIfPresent(jobId, body);
        messagingTemplate.convertAndSend("/topic/jobs/" + jobId + "/logs", body);

        publishLogLine(jobId, body);
    }

    /**
     * Worker 의 ANALYSIS_ARTIFACTS_READY 이벤트에서 analysis 정보를 추출해
     * Redis pipeline state 의 analysisGraph 필드에 저장. /analysis 페이지 재진입 시
     * GET /pipeline-state 응답으로 복원하기 위함.
     */
    private void persistAnalysisGraphIfPresent(String jobId, String body) {
        try {
            JsonNode root = objectMapper.readTree(body);
            if (!"ANALYSIS_ARTIFACTS_READY".equals(text(root, "eventType"))) {
                return;
            }
            JsonNode analysis = root.path("analysis");
            if (analysis.isMissingNode() || analysis.isNull()) {
                return;
            }
            String analysisJson = objectMapper.writeValueAsString(analysis);
            // atomic load-modify-save 로 Orchestrator 등 다른 변경 스레드와의 race 차단
            redisStateService.modify(jobId, state -> state.setAnalysisGraph(analysisJson));
            log.debug("Analysis graph persisted to pipeline state: jobId={}", jobId);
        } catch (Exception e) {
            log.debug("Skip analysis graph persist: jobId={}, reason={}", jobId, e.getMessage());
        }
    }

    /**
     * Worker 의 ANALYSIS_PAGE_COMPLETED 이벤트마다 analysis.page 를 누적해
     * Redis pipeline state 의 analysisPages 리스트에 저장. /analysis 페이지 재진입 시
     * GET /pipeline-state 응답으로 그래프 시각화를 복원하기 위함.
     * <p>
     * load-modify-save 가 redisStateService.modify 안에서 reportId 별 락으로 직렬화되므로
     * lost update 도 자동 차단된다 (이전엔 메서드 synchronized 로만 보호했음).
     */
    @SuppressWarnings("unchecked")
    private void appendAnalysisPageIfPresent(String jobId, String body) {
        try {
            JsonNode root = objectMapper.readTree(body);
            if (!"ANALYSIS_PAGE_COMPLETED".equals(text(root, "eventType"))) {
                return;
            }
            JsonNode page = root.path("analysis").path("page");
            if (page.isMissingNode() || page.isNull()) {
                return;
            }
            Map<String, Object> pageMap = objectMapper.convertValue(page, Map.class);
            redisStateService.modify(jobId, state -> {
                List<Map<String, Object>> pages = state.getAnalysisPages();
                if (pages == null) {
                    pages = new ArrayList<>();
                }
                pages.add(pageMap);
                state.setAnalysisPages(pages);
            });
            log.debug("Analysis page appended to pipeline state: jobId={}", jobId);
        } catch (Exception e) {
            log.debug("Skip analysis page append: jobId={}, reason={}", jobId, e.getMessage());
        }
    }

    private void updateDetailStageFromPlaywrightEvent(String jobId, String body) {
        try {
            JsonNode root = objectMapper.readTree(body);
            String eventType = text(root, "eventType");
            String stage = text(root, "stage");
            String detailStage = QaPipelineDetailStage.fromPlaywrightEvent(eventType, stage);
            if (detailStage == null) {
                return;
            }
            redisStateService.updateDetailStage(
                    jobId,
                    detailStage,
                    QaPipelineDetailStage.defaultMessage(detailStage),
                    "playwright");
        } catch (Exception e) {
            log.debug("Skip Playwright detail stage mapping: jobId={}, reason={}", jobId, e.getMessage());
        }
    }

    private void publishLogLine(String reportId, String body) {
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("ts", LocalDateTime.now().toString());
        entry.put("source", "playwright");
        try {
            JsonNode root = objectMapper.readTree(body);
            String eventType = text(root, "eventType");
            String message = text(root, "message");
            String stage = text(root, "stage");
            String kind = text(root, "kind");
            if (eventType != null) entry.put("eventType", eventType);
            if (message != null)   entry.put("message", message);
            if (stage != null)     entry.put("stage", stage);
            if (kind != null)      entry.put("kind", kind);
        } catch (Exception ignore) {
            // 비-JSON body 는 raw 만 전달
        }
        entry.put("raw", body);

        messagingTemplate.convertAndSend("/topic/qa/report/" + reportId + "/logs", (Object) entry);
    }

    private String text(JsonNode root, String field) {
        if (root == null) return null;
        JsonNode node = root.get(field);
        return node == null || node.isNull() ? null : node.asText();
    }
}
