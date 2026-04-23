package com.autoqa.backend.domain.qa.service;

import java.util.Map;
import java.util.UUID;

import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.response.AnalyzeResponse;
import com.autoqa.backend.infrastructure.external.ScenarioGeneratorClient;
import com.autoqa.backend.infrastructure.external.dto.ScenarioGeneratorResponse;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 시나리오 생성 서비스.
 * Redis 파이프라인 상태에서 s3Url을 확인하고 시나리오 생성 서버를 호출.
 * 완료 시 Redis 상태에 jobId 저장. DB 조회/저장 없음.
 * 이벤트 채널: qa:report:{reportId}:scenario-generate
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaAnalyzeService {

    private final QaRedisStateService redisStateService;
    private final ScenarioGeneratorClient scenarioGeneratorClient;
    private final QaRedisPublisher redisPublisher;

    public AnalyzeResponse analyze(String reportId, String s3Url, String jobId) {
        final String resolvedJobId = (jobId != null && !jobId.isBlank()) ? jobId : UUID.randomUUID().toString();

        QaPipelineState state = redisStateService.getOrThrow(reportId);
        int pageCount = state.getPages() != null ? state.getPages().size() : 0;

        publishEvent(reportId, resolvedJobId, "SCENARIO_GENERATE_STARTED", "시나리오 생성 시작",
                Map.of("pageCount", pageCount));

        try {
            publishEvent(reportId, resolvedJobId, "SCENARIO_GENERATING", "시나리오 생성 진행 중",
                    Map.of("s3_url", s3Url));

            ScenarioGeneratorResponse resp = scenarioGeneratorClient.analyze(s3Url, resolvedJobId);

            if (resp == null || !"completed".equals(resp.getStatus())) {
                String errMsg = resp != null ? resp.getStatus() : "null response";
                publishEvent(reportId, resolvedJobId, "SCENARIO_GENERATE_FAILED",
                        "시나리오 생성 실패: " + errMsg,
                        Map.of("errorMessage", errMsg));
                throw new RuntimeException("Scenario generator returned status: " + errMsg);
            }

            state.setJobId(resolvedJobId);
            state.setS3Url(s3Url);
            redisStateService.save(state);
            log.info("Pipeline state updated: reportId={}, jobId={}", reportId, resolvedJobId);

            publishEvent(reportId, resolvedJobId, "SCENARIO_GENERATE_DONE", "시나리오 생성 완료",
                    Map.of("model_used", resp.getModelUsed() != null ? resp.getModelUsed() : "",
                            "fallback", resp.isFallback()));

            return AnalyzeResponse.builder()
                    .status(resp.getStatus())
                    .jobId(resolvedJobId)
                    .redisKey(resp.getRedisKey() != null ? resp.getRedisKey() : "qa:" + resolvedJobId)
                    .modelUsed(resp.getModelUsed())
                    .fallback(resp.isFallback())
                    .build();

        } catch (RuntimeException e) {
            log.error("Scenario generate failed for reportId={}, jobId={}: {}", reportId, resolvedJobId, e.getMessage(), e);
            publishEvent(reportId, resolvedJobId, "SCENARIO_GENERATE_FAILED",
                    "시나리오 생성 실패: " + e.getMessage(),
                    Map.of("errorMessage", e.getMessage()));
            throw e;
        }
    }

    private void publishEvent(String reportId, String jobId, String eventType,
                              String message, Object data) {
        QaEvent event = QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .jobId(jobId)
                .message(message)
                .data(data)
                .build();
        redisPublisher.publishReportScenarioGenerate(reportId, event);
    }
}
