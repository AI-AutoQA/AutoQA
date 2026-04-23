package com.autoqa.backend.infrastructure.redis;

import java.util.ArrayList;
import java.util.List;

import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * qa:* 채널 구독 후 STOMP /topic/qa/... 로 릴레이.
 *
 * 채널 → STOMP 매핑:
 *   qa:report:{reportId}:page-discover          → /topic/qa/report/{reportId}/page-discover
 *   qa:report:{reportId}:page-element-discover  → /topic/qa/report/{reportId}/page-element-discover
 *   qa:{jobId}:analyze                          → /topic/qa/{jobId}/analyze
 *   qa:{jobId}:execute                          → /topic/qa/{jobId}/execute
 *
 * Redis 상태 갱신:
 *   PAGE_DISCOVER_DONE          → qa:pipeline:{reportId}.pages 갱신
 *   PAGE_ELEMENT_DISCOVER_DONE  → qa:pipeline:{reportId}.s3Url 갱신
 *
 * DB 저장은 Node 실행 서버의 /api/qa/execute/callback 호출 시 수행.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class QaRedisSubscriber implements MessageListener {

    private final SimpMessagingTemplate messagingTemplate;
    private final QaRedisStateService redisStateService;
    private final ObjectMapper objectMapper;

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

            switch (eventType) {
                case "PAGE_DISCOVER_DONE" -> handlePageDiscoverDone(node);
                case "PAGE_ELEMENT_DISCOVER_DONE" -> handleElementDiscoverDone(node);
            }
        } catch (Exception e) {
            log.warn("QA event parse error on channel {}: {}", channel, e.getMessage());
        }
    }

    private void handlePageDiscoverDone(JsonNode node) {
        String reportId = node.path("reportId").asText(null);
        if (reportId == null || reportId.isBlank()) return;

        JsonNode pagesNode = node.path("data").path("pages");
        if (!pagesNode.isArray()) return;

        List<QaPipelineState.PageInfo> pages = new ArrayList<>();
        for (JsonNode pageNode : pagesNode) {
            String pageUrl = pageNode.path("pageUrl").asText(null);
            if (pageUrl != null && !pageUrl.isBlank()) {
                pages.add(QaPipelineState.PageInfo.builder().pageUrl(pageUrl).build());
            }
        }

        try {
            redisStateService.updatePages(reportId, pages);
            log.info("Pipeline state updated: {} pages saved for reportId={}", pages.size(), reportId);
        } catch (Exception e) {
            log.warn("Failed to update pipeline pages for reportId={}: {}", reportId, e.getMessage());
        }
    }

    private void handleElementDiscoverDone(JsonNode node) {
        String reportId = node.path("reportId").asText(null);
        String s3Url = node.path("data").path("s3_url").asText(null);
        if (reportId == null || s3Url == null) return;

        try {
            redisStateService.updateS3Url(reportId, s3Url);
            log.info("Pipeline state updated: s3Url saved for reportId={}", reportId);
        } catch (Exception e) {
            log.warn("Failed to update pipeline s3Url for reportId={}: {}", reportId, e.getMessage());
        }
    }

    /**
     * Redis 채널명 → STOMP destination 변환.
     * qa:report:{reportId}:{suffix}  →  /topic/qa/report/{reportId}/{suffix}
     * qa:{jobId}:{suffix}            →  /topic/qa/{jobId}/{suffix}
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
