package com.autoqa.backend.domain.qa.service;

import java.util.Map;
import java.util.UUID;

import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.AnalyzeMessage;
import com.autoqa.backend.domain.qa.dto.response.AnalyzeResponse;
import com.autoqa.backend.infrastructure.aws.QaSqsPublisher;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 시나리오 생성 서비스.
 * SQS qa-analysis-queue 에 SCENARIO_GENERATE 메시지 발행.
 * AI 시나리오 생성 서버(자체 모델 운영)가 SQS Consumer로 컨슘 후 처리.
 *
 * 처리 흐름 (외부 서버):
 *   1. SQS 메시지 수신 → s3Url에서 요소 탐색 결과 로드
 *   2. 자체 모델로 시나리오 생성
 *   3. Redis qa:{jobId} 에 시나리오 저장
 *   4. Redis qa:report:{reportId}:scenario-generate 채널에 SCENARIO_GENERATE_DONE 이벤트 발행
 *
 * Spring은 SQS 발행 후 즉시 반환. 완료는 QaRedisSubscriber → 오케스트레이터가 처리.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaAnalyzeService {

    private final QaRedisStateService redisStateService;
    private final QaSqsPublisher sqsPublisher;
    private final QaRedisPublisher redisPublisher;

    public AnalyzeResponse analyze(String reportId, String s3Url, String jobId) {
        final String resolvedJobId = (jobId != null && !jobId.isBlank()) ? jobId : UUID.randomUUID().toString();

        QaPipelineState state = redisStateService.getOrThrow(reportId);
        int pageCount = state.getPages() != null ? state.getPages().size() : 0;

        publishEvent(reportId, resolvedJobId, "SCENARIO_GENERATE_STARTED", "시나리오 생성 시작",
                Map.of("pageCount", pageCount));

        state.setJobId(resolvedJobId);
        state.setS3Url(s3Url);
        redisStateService.save(state);

        AnalyzeMessage msg = AnalyzeMessage.builder()
                .reportId(reportId)
                .jobId(resolvedJobId)
                .s3Url(s3Url)
                .build();

        try {
            sqsPublisher.publishAnalyze(msg);
            log.info("SCENARIO_GENERATE published to SQS: reportId={}, jobId={}", reportId, resolvedJobId);
        } catch (Exception e) {
            log.error("SCENARIO_GENERATE publish failed for reportId={}, jobId={}: {}",
                    reportId, resolvedJobId, e.getMessage(), e);
            publishEvent(reportId, resolvedJobId, "SCENARIO_GENERATE_FAILED",
                    "시나리오 생성 요청 실패: " + e.getMessage(),
                    Map.of("errorMessage", e.getMessage()));
            throw new RuntimeException("Failed to publish SCENARIO_GENERATE message: " + e.getMessage(), e);
        }

        return AnalyzeResponse.builder()
                .status("started")
                .jobId(resolvedJobId)
                .redisKey("qa:" + resolvedJobId)
                .build();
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
