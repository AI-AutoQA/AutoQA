package com.autoqa.backend.infrastructure.websocket;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.context.ApplicationListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.messaging.SessionSubscribeEvent;

import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * /topic/jobs/{reportId}/logs 구독 직후, Redis 의 누적 analysisPages 를
 * ANALYSIS_PAGE_COMPLETED 이벤트 형식으로 replay.
 *
 * WS 는 과거 이벤트를 replay 하지 않으므로 /analysis 재진입(새 탭/창/세션)
 * 시 그래프가 비어 보임 → 백엔드에서 페이지 단위로 다시 push 해 프론트의
 * 기존 누적 로직(AnalysisPage.tsx:handlePlaywrightEvent)을 그대로 활용한다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AnalysisGraphReplayListener implements ApplicationListener<SessionSubscribeEvent> {

    private static final Pattern JOB_LOGS_TOPIC = Pattern.compile("^/topic/jobs/([^/]+)/logs$");

    private final QaRedisStateService redisStateService;
    private final SimpMessagingTemplate messagingTemplate;
    private final ObjectMapper objectMapper;

    @Override
    public void onApplicationEvent(SessionSubscribeEvent event) {
        StompHeaderAccessor accessor = StompHeaderAccessor.wrap(event.getMessage());
        String destination = accessor.getDestination();
        if (destination == null) return;
        Matcher m = JOB_LOGS_TOPIC.matcher(destination);
        if (!m.matches()) return;
        replayAnalysisPages(m.group(1));
    }

    private void replayAnalysisPages(String reportId) {
        QaPipelineState state;
        try {
            state = redisStateService.get(reportId);
        } catch (Exception e) {
            log.debug("Skip analysis replay (state read failed): reportId={}, reason={}", reportId, e.getMessage());
            return;
        }
        if (state == null) return;
        List<Map<String, Object>> pages = state.getAnalysisPages();
        if (pages == null || pages.isEmpty()) return;

        String topic = "/topic/jobs/" + reportId + "/logs";
        int sent = 0;
        for (Map<String, Object> page : pages) {
            Map<String, Object> analysis = new LinkedHashMap<>();
            analysis.put("page", page);

            Map<String, Object> envelope = new LinkedHashMap<>();
            envelope.put("eventType", "ANALYSIS_PAGE_COMPLETED");
            envelope.put("kind", "realtime-event");
            envelope.put("producer", "backend-replay");
            envelope.put("analysis", analysis);

            try {
                messagingTemplate.convertAndSend(topic, objectMapper.writeValueAsString(envelope));
                sent++;
            } catch (Exception e) {
                log.debug("Skip replay frame: reportId={}, reason={}", reportId, e.getMessage());
            }
        }
        log.debug("Analysis graph replayed on subscribe: reportId={}, sent={}", reportId, sent);
    }
}
