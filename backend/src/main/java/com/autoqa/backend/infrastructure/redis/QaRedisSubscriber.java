package com.autoqa.backend.infrastructure.redis;

import java.util.ArrayList;
import java.util.List;

import org.springframework.context.ApplicationContext;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;

import com.autoqa.backend.domain.qa.service.QaPipelineOrchestrator;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * qa:* 채널 구독 후 STOMP /topic/qa/... 로 릴레이 + 오케스트레이션 트리거.
 *
 * 채널 → STOMP 매핑:
 *   qa:report:{reportId}:page-discover          → /topic/qa/report/{reportId}/page-discover
 *   qa:report:{reportId}:page-element-discover  → /topic/qa/report/{reportId}/page-element-discover
 *   qa:report:{reportId}:scenario-generate      → /topic/qa/report/{reportId}/scenario-generate
 *   qa:report:{reportId}:execute                → /topic/qa/report/{reportId}/execute
 *
 * Redis 상태 갱신:
 *   PAGE_DISCOVER_DONE          → qa:pipeline:{reportId}.pages 갱신
 *   PAGE_ELEMENT_DISCOVER_DONE  → qa:pipeline:{reportId}.s3Url 갱신
 *
 * 오케스트레이션 (자동 다음 단계 진행):
 *   PAGE_DISCOVER_DONE          → 요소 탐색 자동 트리거
 *   PAGE_ELEMENT_DISCOVER_DONE  → 시나리오 생성 자동 트리거
 *   SCENARIO_GENERATE_DONE      → READY_TO_EXECUTE 상태로 전이 (사용자 액션 대기)
 *   *_FAILED                    → FAILED 상태로 전이
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class QaRedisSubscriber implements MessageListener {

    private final SimpMessagingTemplate messagingTemplate;
    private final QaRedisStateService redisStateService;
    private final ObjectMapper objectMapper;
    // 순환 의존 방지: ApplicationContext에서 lazy 조회
    private final ApplicationContext applicationContext;

    @Override
    public void onMessage(Message message, byte[] pattern) {
        String channel = new String(message.getChannel());
        String body = new String(message.getBody());

        log.debug("QA Redis received channel={}", channel);

        handleStateUpdate(channel, body);

        String stompDest = resolveStompDestination(channel);
        if (stompDest != null) {
            messagingTemplate.convertAndSend(stompDest, body);
            log.debug("QA Redis relay: {} → {}", channel, stompDest);
        }
    }

    private void handleStateUpdate(String channel, String body) {
        try {
            JsonNode node = objectMapper.readTree(body);
            String eventType = node.path("eventType").asText("");
            String reportId = node.path("reportId").asText(null);

            switch (eventType) {
                case "PAGE_DISCOVER_DONE" -> handlePageDiscoverDone(node, reportId);
                case "PAGE_ELEMENT_DISCOVER_DONE" -> handleElementDiscoverDone(node, reportId);
                case "SCENARIO_GENERATE_DONE" -> handleScenarioGenerateDone(reportId);
                case "PAGE_DISCOVER_FAILED",
                     "PAGE_ELEMENT_DISCOVER_FAILED",
                     "SCENARIO_GENERATE_FAILED" -> handleFailed(node, reportId, eventType);
            }
        } catch (Exception e) {
            log.warn("QA event parse error on channel {}: {}", channel, e.getMessage());
        }
    }

    private void handlePageDiscoverDone(JsonNode node, String reportId) {
        if (reportId == null || reportId.isBlank()) return;

        JsonNode pagesNode = node.path("data").path("pages");
        List<QaPipelineState.PageInfo> pages = new ArrayList<>();
        if (pagesNode.isArray()) {
            for (JsonNode pageNode : pagesNode) {
                String pageUrl = pageNode.path("pageUrl").asText(null);
                if (pageUrl != null && !pageUrl.isBlank()) {
                    pages.add(QaPipelineState.PageInfo.builder().pageUrl(pageUrl).build());
                }
            }
        }

        try {
            redisStateService.updatePages(reportId, pages);
            log.info("Pipeline state updated: {} pages saved for reportId={}", pages.size(), reportId);
        } catch (Exception e) {
            log.warn("Failed to update pipeline pages for reportId={}: {}", reportId, e.getMessage());
        }

        getOrchestrator().onPageDiscoverDone(reportId, pages);
    }

    private void handleElementDiscoverDone(JsonNode node, String reportId) {
        String s3Url = node.path("data").path("s3_url").asText(null);
        if (reportId == null || s3Url == null) return;

        try {
            redisStateService.updateS3Url(reportId, s3Url);
            log.info("Pipeline state updated: s3Url saved for reportId={}", reportId);
        } catch (Exception e) {
            log.warn("Failed to update pipeline s3Url for reportId={}: {}", reportId, e.getMessage());
        }

        getOrchestrator().onElementDiscoverDone(reportId, s3Url);
    }

    private void handleScenarioGenerateDone(String reportId) {
        if (reportId == null || reportId.isBlank()) return;
        getOrchestrator().onScenarioGenerateDone(reportId);
    }

    private void handleFailed(JsonNode node, String reportId, String eventType) {
        if (reportId == null || reportId.isBlank()) return;
        String reason = node.path("data").path("errorMessage").asText("");
        getOrchestrator().onPipelineFailed(reportId, eventType, reason);
    }

    private QaPipelineOrchestrator getOrchestrator() {
        return applicationContext.getBean(QaPipelineOrchestrator.class);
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
