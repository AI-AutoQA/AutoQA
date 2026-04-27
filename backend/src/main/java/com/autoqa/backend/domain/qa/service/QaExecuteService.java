package com.autoqa.backend.domain.qa.service;

import java.util.List;
import java.util.Map;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.QaExecuteMessage;
import com.autoqa.backend.domain.qa.dto.response.ExecuteResponse;
import com.autoqa.backend.infrastructure.aws.QaSqsPublisher;
import com.autoqa.backend.infrastructure.external.dto.QaRedisScenarioData;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * QA 실행 서비스.
 * Redis 파이프라인 상태에서 jobId 조회 → qa:{jobId}에서 시나리오 목록 읽기 →
 * 시나리오 단위로 QA_EXECUTE SQS 메시지 발행 (pageIndex + scenarioIndex 포함).
 * Node 실행 서버가 컨슘 후 실행, 결과는 /api/qa/execute/callback으로 전달.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaExecuteService {

    private final QaRedisStateService redisStateService;
    private final StringRedisTemplate stringRedisTemplate;
    private final ObjectMapper objectMapper;
    private final QaSqsPublisher sqsPublisher;
    private final QaRedisPublisher redisPublisher;

    public ExecuteResponse execute(String reportId, String testBrowser) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);
        String jobId = state.getJobId();

        if (jobId == null || jobId.isBlank()) {
            throw new IllegalStateException(
                    "No jobId found for reportId=" + reportId + ". Run analyze first.");
        }

        state.setStatus("EXECUTING");
        redisStateService.save(state);

        String redisKey = "qa:" + jobId;
        String redisData = stringRedisTemplate.opsForValue().get(redisKey);

        if (redisData == null) {
            throw new EntityNotFoundException(
                    "No scenario data in Redis for key=" + redisKey + ". Run analyze first.");
        }

        QaRedisScenarioData scenarioData;
        try {
            scenarioData = objectMapper.readValue(redisData, QaRedisScenarioData.class);
        } catch (Exception e) {
            log.error("Failed to parse Redis scenario data for key={}: {}", redisKey, e.getMessage(), e);
            throw new RuntimeException("Failed to parse scenario data: " + e.getMessage(), e);
        }

        int scenarioCount = scenarioData.getScenarioCount();
        List<QaRedisScenarioData.ScenarioItem> scenarioItems = scenarioData.getScenarios();

        publishEvent(reportId, jobId, "EXECUTE_STARTED", "QA 실행 시작",
                Map.of("testBrowser", testBrowser, "scenarioCount", scenarioCount));

        int queued = 0;
        if (scenarioItems != null && !scenarioItems.isEmpty()) {
            for (QaRedisScenarioData.ScenarioItem item : scenarioItems) {
                QaExecuteMessage msg = QaExecuteMessage.builder()
                        .jobId(jobId)
                        .reportId(reportId)
                        .pageIndex(item.getPageIndex())
                        .scenarioIndex(item.getScenarioIndex())
                        .testBrowser(testBrowser)
                        .build();
                try {
                    sqsPublisher.publishExecute(msg);
                    queued++;
                } catch (Exception e) {
                    log.error("Failed to publish QA_EXECUTE for pageIndex={}, scenarioIndex={}: {}",
                            item.getPageIndex(), item.getScenarioIndex(), e.getMessage());
                }
            }
        }

        log.info("QA execute started: reportId={}, jobId={}, queued={}/{}", reportId, jobId, queued, scenarioCount);

        return ExecuteResponse.builder()
                .status("started")
                .jobId(jobId)
                .requestedScenarioCount(scenarioCount)
                .queuedScenarioCount(queued)
                .testBrowser(testBrowser)
                .build();
    }

    private void publishEvent(String reportId, String jobId, String eventType, String message, Object data) {
        QaEvent event = QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .jobId(jobId)
                .message(message)
                .data(data)
                .build();
        redisPublisher.publishReportExecute(reportId, event);
    }
}
