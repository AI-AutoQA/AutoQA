package com.autoqa.backend.domain.qa.service;

import java.util.Map;
import java.util.concurrent.CompletableFuture;

import org.springframework.stereotype.Service;

import com.autoqa.backend.common.config.property.QaDemoProperties;
import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.infrastructure.redis.QaPipelineDetailStage;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 페이지 분석 단계를 fixture 결과로 대체 (배포 환경 CPU/네트워크 영향 차단).
 * SQS publish 안 하고 단계별 detailStage 만 업데이트하면서 sleep,
 * 종료 후 미리 만들어둔 분석 결과 S3 URL 로 onPageAnalysisDone 호출.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaDemoPageAnalysisFixtureService {

    private final QaDemoProperties properties;
    private final QaRedisStateService redisStateService;
    private final QaRedisPublisher redisPublisher;

    public boolean isEnabled() {
        if (!properties.isEnabled()) {
            return false;
        }
        return !isBlank(properties.getPageAnalysisBriefS3Url())
                && !isBlank(properties.getPageAnalysisSummaryS3Url())
                && !isBlank(properties.getPageAnalysisResultS3Url());
    }

    public String getBriefS3Url() {
        return properties.getPageAnalysisBriefS3Url();
    }

    public String getSummaryS3Url() {
        return properties.getPageAnalysisSummaryS3Url();
    }

    public String getResultS3Url() {
        return properties.getPageAnalysisResultS3Url();
    }

    public void scheduleAnalysis(String reportId, Runnable onAnalysisDone) {
        long startingMs = Math.max(0L, properties.getPageAnalysisStartingDelayMs());
        long analyzingMs = Math.max(0L, properties.getPageAnalysisSiteAnalyzingDelayMs());

        publishProgress(reportId, "PAGE_ANALYSIS_STARTED",
                "페이지 분석을 시작했습니다.",
                Map.of("startingDelayMs", startingMs, "analyzingDelayMs", analyzingMs));

        // 1단계: 분석 서버 실행 중
        redisStateService.updateDetailStage(
                reportId,
                QaPipelineDetailStage.ANALYSIS_SERVER_STARTING,
                "분석 서버 실행 중...",
                "page-discover");

        CompletableFuture.runAsync(() -> {
            try {
                sleepFor(startingMs);

                // 2단계: 사이트 분석 중
                redisStateService.updateDetailStage(
                        reportId,
                        QaPipelineDetailStage.SITE_ANALYZING,
                        "사이트 분석 중...",
                        "page-discover");
                sleepFor(analyzingMs);

                publishProgress(reportId, "PAGE_ANALYSIS_DONE",
                        "페이지 분석 결과를 수신했습니다.",
                        Map.of(
                                "briefS3Url", properties.getPageAnalysisBriefS3Url(),
                                "summaryS3Url", properties.getPageAnalysisSummaryS3Url(),
                                "analysisS3Url", properties.getPageAnalysisResultS3Url()));
                onAnalysisDone.run();
            } catch (Exception e) {
                log.error("Page analysis fixture failed: reportId={}, reason={}",
                        reportId, e.getMessage(), e);
                redisStateService.markFailed(reportId,
                        "PAGE_ANALYSIS_DEMO: " + e.getMessage());
                publishProgress(reportId, "PAGE_ANALYSIS_FAILED",
                        "페이지 분석에 실패했습니다: " + e.getMessage(),
                        Map.of("errorMessage", e.getMessage()));
            }
        });
    }

    private void sleepFor(long delayMs) {
        if (delayMs <= 0L) {
            return;
        }
        try {
            Thread.sleep(delayMs);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Page analysis demo delay interrupted", e);
        }
    }

    private void publishProgress(String reportId, String eventType, String message, Object data) {
        QaEvent event = QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .message(message)
                .data(data)
                .build();
        redisPublisher.publishReportPageDiscover(reportId, event);
    }

    private boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
