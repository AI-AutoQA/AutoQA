package com.autoqa.backend.domain.qa.service;

import java.time.Instant;
import java.util.Map;

import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.QaExecuteMessage;
import com.autoqa.backend.domain.qa.dto.response.ExecuteResponse;
import com.autoqa.backend.infrastructure.aws.QaSqsPublisher;
import com.autoqa.backend.infrastructure.redis.QaPipelineDetailStage;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * QA 실행 서비스.
 * Redis pipeline state 에 누적된 analysisS3Url + suiteS3Url 을 Playwright Worker 에 전달.
 * 결과는 qa-execute-result-queue 로 수신.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaExecuteService {

    private final QaRedisStateService redisStateService;
    private final QaSqsPublisher sqsPublisher;
    private final QaRedisPublisher redisPublisher;
    private final GmsScenarioBufferService gmsScenarioBufferService;

    public ExecuteResponse execute(String reportId, String testBrowser) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);

        String analysisS3Url = state.getAnalysisS3Url();
        String suiteS3Url    = state.getSuiteS3Url();

        if (analysisS3Url == null || analysisS3Url.isBlank()
                || suiteS3Url == null || suiteS3Url.isBlank()) {
            throw new IllegalStateException(
                    "Pipeline not ready for execution: analysisS3Url or suiteS3Url missing for reportId=" + reportId);
        }

        // 사용자가 GMS 로 추가해둔 시나리오들을 S3 suite 에 일괄 반영
        gmsScenarioBufferService.flushToS3(reportId, suiteS3Url);

        state.setStatus("EXECUTING");
        boolean detailChanged = redisStateService.applyDetailStage(
                state,
                QaPipelineDetailStage.EXECUTE_REQUESTED,
                null,
                "backend");
        redisStateService.saveAndPublishDetailStage(state, detailChanged);

        publishProgress(reportId, "EXECUTE_STARTED", "QA 실행 시작",
                Map.of("testBrowser", testBrowser));

        QaExecuteMessage msg = QaExecuteMessage.builder()
                .jobId(reportId)
                .pageUrl(state.getPageUrl())
                .analysisS3Url(analysisS3Url)
                .suiteS3Url(suiteS3Url)
                .testBrowser(testBrowser)
                .executionOptions(QaExecuteMessage.ExecutionOptions.defaults())
                .credentialSecretRef(state.getCredentialSecretRef())
                .requestedAt(Instant.now().toString())
                .traceId(reportId)
                .build();

        try {
            sqsPublisher.publishExecute(msg);
            log.info("QA_EXECUTE published: reportId={}, browser={}", reportId, testBrowser);
        } catch (Exception e) {
            log.error("QA_EXECUTE publish failed for reportId={}: {}", reportId, e.getMessage(), e);
            redisStateService.markFailed(reportId, "EXECUTE_PUBLISH: " + e.getMessage());
            throw new RuntimeException("Failed to publish QA_EXECUTE message: " + e.getMessage(), e);
        }

        return ExecuteResponse.builder()
                .status("started")
                .reportId(reportId)
                .testBrowser(testBrowser)
                .build();
    }

    private void publishProgress(String reportId, String eventType, String message, Object data) {
        QaEvent event = QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .message(message)
                .data(data)
                .build();
        redisPublisher.publishReportExecute(reportId, event);
    }
}
