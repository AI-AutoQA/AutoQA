package com.autoqa.backend.domain.qa.service;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.Map;
import java.util.UUID;

import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.credential.CredentialPayload;
import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.PageAnalysisMessage;
import com.autoqa.backend.domain.qa.dto.response.PageDiscoverResponse;
import com.autoqa.backend.infrastructure.aws.CredentialVaultService;
import com.autoqa.backend.infrastructure.aws.QaSqsPublisher;
import com.autoqa.backend.infrastructure.redis.QaPipelineDetailStage;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.autoqa.backend.infrastructure.redis.QaUserPromptStore;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 페이지 분석 서비스 (페이지 탐색 + 요소 분석 통합).
 * Playwright Worker 가 한 번에 처리한다.
 *
 * - reportId 발급 → Redis pipeline state 생성
 * - SQS 작업 큐(qa-page-analysis-queue) 에 메시지 1회 발행
 * - 결과는 qa-page-analysis-result-queue 로 수신 (Backend Consumer 가 자동 다음 단계 트리거)
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaPageAnalysisService {

    private final QaRedisStateService redisStateService;
    private final QaSqsPublisher sqsPublisher;
    private final QaRedisPublisher redisPublisher;
    private final CredentialVaultService credentialVaultService;
    private final QaUserPromptStore userPromptStore;
    private final QaDemoPageAnalysisFixtureService demoPageAnalysisFixtureService;
    private final QaPipelineOrchestrator pipelineOrchestrator;

    public PageDiscoverResponse start(String pageUrl, Long userId,
                                       CredentialPayload credentials,
                                       String userPrompt) {
        String reportId = UUID.randomUUID().toString();
        LocalDateTime now = LocalDateTime.now();

        String credentialSecretRef = null;
        if (credentials != null) {
            credentialSecretRef = credentialVaultService.store(reportId, credentials);
        }

        userPromptStore.save(reportId, userPrompt);

        QaPipelineState state = QaPipelineState.builder()
                .reportId(reportId)
                .userId(userId)
                .pageUrl(pageUrl)
                .credentialSecretRef(credentialSecretRef)
                .status("PAGE_ANALYZING")
                .createdAt(now)
                .build();
        boolean detailChanged = redisStateService.applyDetailStage(
                state,
                QaPipelineDetailStage.PAGE_ANALYSIS_REQUESTED,
                null,
                "backend");
        redisStateService.saveAndPublishDetailStage(state, detailChanged);

        publishProgress(reportId, "PAGE_ANALYSIS_STARTED", "페이지 분석 요청 시작",
                Map.of("pageUrl", pageUrl));

        if (demoPageAnalysisFixtureService.isEnabled()) {
            log.info("Page analysis shortcut enabled: schedule fixture analysis, reportId={}", reportId);
            demoPageAnalysisFixtureService.scheduleAnalysis(reportId, () ->
                    pipelineOrchestrator.onPageAnalysisDone(
                            reportId,
                            demoPageAnalysisFixtureService.getBriefS3Url(),
                            demoPageAnalysisFixtureService.getSummaryS3Url(),
                            demoPageAnalysisFixtureService.getResultS3Url()));
        } else {
            PageAnalysisMessage msg = PageAnalysisMessage.builder()
                    .jobId(reportId)
                    .pageUrl(pageUrl)
                    .crawlOptions(PageAnalysisMessage.CrawlOptions.defaults())
                    .credentialSecretRef(credentialSecretRef)
                    .requestedAt(Instant.now().toString())
                    .traceId(reportId)
                    .build();
            sqsPublisher.publishPageAnalysis(msg);
            log.info("PAGE_ANALYSIS published: reportId={}, pageUrl={}, hasCredentials={}, hasUserPrompt={}",
                    reportId, pageUrl, credentialSecretRef != null,
                    userPrompt != null && !userPrompt.isBlank());
        }

        return PageDiscoverResponse.builder()
                .reportId(reportId)
                .pageUrl(pageUrl)
                .status("RUNNING")
                .createdAt(now)
                .build();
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
}
