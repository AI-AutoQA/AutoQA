package com.autoqa.backend.infrastructure.redis;

import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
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
public class QaRedisSubscriber implements MessageListener {

    private final SimpMessagingTemplate messagingTemplate;
    private final QaRedisStateService redisStateService;
    private final ObjectMapper objectMapper;

    @Override
    public void onMessage(Message message, byte[] pattern) {
        String channel = new String(message.getChannel(), StandardCharsets.UTF_8);
        String body = new String(message.getBody(), StandardCharsets.UTF_8);

        log.debug("QA Redis received channel={}", channel);

        ReportChannel reportChannel = parseReportChannel(channel);

        updateDetailStageFromQaEvent(reportChannel, body);

        String stompDest = resolveStompDestination(channel);
        if (stompDest != null) {
            messagingTemplate.convertAndSend(stompDest, body);
            log.debug("QA Redis relay: {} -> {}", channel, stompDest);
        }

        if (reportChannel != null) {
            publishLogLine(reportChannel.reportId(),
                    QaPipelineDetailStage.detailSourceForChannelSuffix(reportChannel.suffix()),
                    reportChannel.suffix(),
                    body);
        }
    }

    private void updateDetailStageFromQaEvent(ReportChannel reportChannel, String body) {
        if (reportChannel == null) {
            return;
        }
        try {
            JsonNode root = objectMapper.readTree(body);
            String eventType = text(root, "eventType");
            String aiStage = text(root.path("data"), "stage");
            String detailStage = QaPipelineDetailStage.fromAiEvent(reportChannel.suffix(), eventType, aiStage);
            if (detailStage == null) {
                return;
            }
            redisStateService.updateDetailStage(
                    reportChannel.reportId(),
                    detailStage,
                    QaPipelineDetailStage.defaultMessage(detailStage),
                    QaPipelineDetailStage.detailSourceForChannelSuffix(reportChannel.suffix()));
        } catch (Exception e) {
            log.debug("Skip QA detail stage mapping: channel={}, reason={}",
                    reportChannel != null ? reportChannel.suffix() : "?", e.getMessage());
        }
    }

    private void publishLogLine(String reportId, String source, String stage, String body) {
        Map<String, Object> log = new LinkedHashMap<>();
        log.put("ts", LocalDateTime.now().toString());
        log.put("source", source);
        log.put("stage", stage);
        try {
            JsonNode root = objectMapper.readTree(body);
            String eventType = text(root, "eventType");
            String message = text(root, "message");
            if (eventType != null) log.put("eventType", eventType);
            if (message != null)   log.put("message", message);
        } catch (Exception ignore) {
            // 비-JSON body 는 raw 만 전달
        }
        log.put("raw", body);

        messagingTemplate.convertAndSend("/topic/qa/report/" + reportId + "/logs", (Object) log);
    }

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

    private ReportChannel parseReportChannel(String channel) {
        String prefix = "qa:report:";
        if (!channel.startsWith(prefix)) {
            return null;
        }
        String inner = channel.substring(prefix.length());
        int colon = inner.indexOf(':');
        if (colon <= 0 || colon == inner.length() - 1) {
            return null;
        }
        return new ReportChannel(inner.substring(0, colon), inner.substring(colon + 1));
    }

    private String text(JsonNode root, String field) {
        if (root == null || root.isMissingNode()) {
            return null;
        }
        JsonNode node = root.get(field);
        return node == null || node.isNull() ? null : node.asText();
    }

    private record ReportChannel(String reportId, String suffix) {
    }
}
