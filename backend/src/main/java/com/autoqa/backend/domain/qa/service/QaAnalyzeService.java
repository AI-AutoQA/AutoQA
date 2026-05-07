package com.autoqa.backend.domain.qa.service;

import java.time.Instant;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.AnalyzeMessage;
import com.autoqa.backend.domain.qa.dto.response.AnalyzeResponse;
import com.autoqa.backend.infrastructure.aws.QaSqsPublisher;
import com.autoqa.backend.infrastructure.redis.QaPipelineDetailStage;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 시나리오 생성 서비스.
 * 스펙: ai-scenario-server-spec.md v1.1 §4-2.
 *
 * Backend 가 다음 3개 S3 URL 을 메시지에 채워서 AI Worker 에 발행:
 *   - summary_s3_url      : 입력 파일 (요소 탐색 서버가 미리 업로드)
 *   - bref_s3_url         : 입력 파일 (요소 탐색 서버가 미리 업로드)
 *   - callback.result_s3_prefix : AI Worker 가 결과를 업로드할 prefix
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaAnalyzeService {

    private final QaSqsPublisher sqsPublisher;
    private final QaRedisPublisher redisPublisher;
    private final QaRedisStateService redisStateService;

    @Value("${aws.s3.artifacts-bucket:autoqa-artifacts-prod}")
    private String artifactsBucket;

    public AnalyzeResponse analyze(String reportId, String briefS3Url, String summaryS3Url) {
        redisStateService.updateDetailStage(
                reportId,
                QaPipelineDetailStage.AI_SERVER_REQUESTED,
                null,
                "backend");
        publishProgress(reportId, "SCENARIO_GENERATE_STARTED", "시나리오 생성 요청 시작",
                Map.of("briefS3Url", briefS3Url, "summaryS3Url", summaryS3Url));

        String resultS3Prefix = String.format("s3://%s/jobs/%s/result/", artifactsBucket, reportId);

        AnalyzeMessage msg = AnalyzeMessage.builder()
                .jobId(reportId)
                .requestedAt(Instant.now().toString())
                .summaryS3Url(summaryS3Url)
                .brefS3Url(briefS3Url)
                .callback(AnalyzeMessage.Callback.builder()
                        .resultS3Prefix(resultS3Prefix)
                        .build())
                .options(AnalyzeMessage.Options.defaults())
                .build();

        try {
            sqsPublisher.publishAnalyze(msg);
            log.info("SCENARIO_GENERATE published: reportId={}, resultS3Prefix={}",
                    reportId, resultS3Prefix);
        } catch (Exception e) {
            log.error("SCENARIO_GENERATE publish failed for reportId={}: {}",
                    reportId, e.getMessage(), e);
            publishProgress(reportId, "SCENARIO_GENERATE_FAILED",
                    "시나리오 생성 요청 실패: " + e.getMessage(),
                    Map.of("errorMessage", e.getMessage()));
            throw new RuntimeException(
                    "Failed to publish SCENARIO_GENERATE message: " + e.getMessage(), e);
        }

        return AnalyzeResponse.builder()
                .status("started")
                .reportId(reportId)
                .build();
    }

    private void publishProgress(String reportId, String eventType, String message, Object data) {
        QaEvent event = QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .message(message)
                .data(data)
                .build();
        redisPublisher.publishReportScenarioGenerate(reportId, event);
    }
}
