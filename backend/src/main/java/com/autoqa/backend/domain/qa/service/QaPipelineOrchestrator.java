package com.autoqa.backend.domain.qa.service;

import java.util.Map;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.ExecuteResultMessage;
import com.autoqa.backend.infrastructure.aws.CredentialVaultService;
import com.autoqa.backend.infrastructure.aws.S3JsonClient;
import com.autoqa.backend.infrastructure.redis.QaCancelFlagStore;
import com.autoqa.backend.infrastructure.redis.QaPipelineDetailStage;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.autoqa.backend.infrastructure.redis.QaUserPromptStore;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * QA 파이프라인 오케스트레이터 (3단계 구조).
 *
 * 결과 큐 컨슈머가 호출:
 *   - onPageAnalysisDone   → 시나리오 생성 자동 트리거
 *   - onScenarioGenerateDone → READY_TO_EXECUTE 전이 (사용자 검토 대기)
 *   - onExecuteDone        → DB 저장 + COMPLETED 전이
 *   - onPipelineFailed     → FAILED 전이
 *
 * 상태 머신:
 *   PAGE_ANALYZING → SCENARIO_GENERATING → READY_TO_EXECUTE → EXECUTING → COMPLETED / FAILED
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaPipelineOrchestrator {

    public static final String STATUS_PAGE_ANALYZING       = "PAGE_ANALYZING";
    public static final String STATUS_SCENARIO_GENERATING  = "SCENARIO_GENERATING";
    public static final String STATUS_READY_TO_EXECUTE     = "READY_TO_EXECUTE";
    public static final String STATUS_EXECUTING            = "EXECUTING";
    public static final String STATUS_COMPLETED            = "COMPLETED";
    public static final String STATUS_FAILED               = "FAILED";
    public static final String STATUS_CANCELLED            = "CANCELLED";

    private static final String SCENARIOS_KEY_PREFIX  = "qa:scenarios:";
    private static final String GMS_BUFFER_KEY_PREFIX = "qa:gms-buffer:";
    private static final String GMS_META_KEY_PREFIX   = "qa:gms-meta:";

    private final QaRedisStateService redisStateService;
    private final QaAnalyzeService analyzeService;
    private final QaResultPersistenceService resultPersistenceService;
    private final S3JsonClient s3JsonClient;
    private final CredentialVaultService credentialVaultService;
    private final QaCancelFlagStore cancelFlagStore;
    private final QaUserPromptStore userPromptStore;
    private final QaRedisPublisher redisPublisher;
    private final StringRedisTemplate stringRedisTemplate;

    @Async("qaTaskExecutor")
    public void onPageAnalysisDone(String reportId,
                                   String briefS3Url,
                                   String summaryS3Url,
                                   String analysisS3Url) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) {
            log.warn("Pipeline state not found for reportId={}, skip onPageAnalysisDone", reportId);
            return;
        }
        if (!STATUS_PAGE_ANALYZING.equals(state.getStatus())) {
            log.info("Skip onPageAnalysisDone, status={}, reportId={}", state.getStatus(), reportId);
            return;
        }
        if (cancelFlagStore.isCancelled(reportId)) {
            markCancelled(state, "PAGE_ANALYZING", "page-discover");
            return;
        }

        state.setBriefS3Url(briefS3Url);
        state.setSummaryS3Url(summaryS3Url);
        state.setAnalysisS3Url(analysisS3Url);
        state.setStatus(STATUS_SCENARIO_GENERATING);
        boolean detailChanged = redisStateService.applyDetailStage(
                state,
                QaPipelineDetailStage.ANALYSIS_RESULT_CHECKING,
                null,
                "backend");
        redisStateService.saveAndPublishDetailStage(state, detailChanged);
        log.info("Orchestrator: PAGE_ANALYSIS_DONE → SCENARIO_GENERATING, reportId={}", reportId);

        try {
            analyzeService.analyze(reportId, briefS3Url, summaryS3Url);
        } catch (Exception e) {
            log.error("Analyze trigger failed for reportId={}: {}", reportId, e.getMessage(), e);
            redisStateService.markFailed(reportId, "ANALYZE_TRIGGER: " + e.getMessage());
        }
    }

    @Async("qaTaskExecutor")
    public void onScenarioGenerateDone(String reportId, String suiteS3Url) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) return;
        if (!STATUS_SCENARIO_GENERATING.equals(state.getStatus())) {
            log.info("Skip onScenarioGenerateDone, status={}, reportId={}", state.getStatus(), reportId);
            return;
        }
        if (cancelFlagStore.isCancelled(reportId)) {
            markCancelled(state, "SCENARIO_GENERATING", "scenario-generate");
            return;
        }

        state.setSuiteS3Url(suiteS3Url);
        state.setStatus(STATUS_READY_TO_EXECUTE);
        boolean detailChanged = redisStateService.applyDetailStage(
                state,
                QaPipelineDetailStage.VALIDATING_AND_PREPARING,
                null,
                "backend");
        redisStateService.saveAndPublishDetailStage(state, detailChanged);
        log.info("Orchestrator: SCENARIO_GENERATE_DONE → READY_TO_EXECUTE, reportId={}", reportId);
        // 자동 트리거 없음 — 사용자가 시나리오 검토 후 /api/qa/execute 명시적 호출
    }

    public void onExecuteDone(String reportId, ExecuteResultMessage msg) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) {
            log.warn("Pipeline state not found for reportId={}, skip onExecuteDone", reportId);
            return;
        }
        if (cancelFlagStore.isCancelled(reportId)) {
            // 부분 결과는 DB에 저장하지 않고 CANCELLED 로 마감
            markCancelled(state, "EXECUTING", "execute");
            return;
        }

        boolean success = isPassed(msg.getStatus()) || "PARTIAL".equalsIgnoreCase(msg.getStatus());

        JsonNode suiteReport = downloadSuiteReportSafely(reportId, msg.getResultS3Url());
        resultPersistenceService.persistTree(reportId, state, msg, suiteReport);

        state.setResultS3Url(msg.getResultS3Url());
        state.setStatus(success ? STATUS_COMPLETED : STATUS_FAILED);
        if (!success && msg.getErrorMessage() != null) {
            state.setFailureReason(msg.getErrorMessage());
        }
        boolean detailChanged = false;
        if (!success) {
            detailChanged = redisStateService.applyDetailStage(
                    state,
                    QaPipelineDetailStage.FAILED,
                    msg.getErrorMessage(),
                    "backend");
        }
        cleanupCredentialSecret(state);
        redisStateService.saveAndPublishDetailStage(state, detailChanged);

        log.info("QA execution saved to DB: reportId={}, status={}", reportId, state.getStatus());
    }

    private void cleanupCredentialSecret(QaPipelineState state) {
        String ref = state.getCredentialSecretRef();
        if (ref == null) return;
        credentialVaultService.delete(ref);
        state.setCredentialSecretRef(null);
    }

    private JsonNode downloadSuiteReportSafely(String reportId, String resultS3Url) {
        if (resultS3Url == null || resultS3Url.isBlank()) return null;
        try {
            return s3JsonClient.downloadJson(resultS3Url);
        } catch (Exception e) {
            log.warn("Failed to download suite-report JSON for reportId={}: {}", reportId, e.getMessage());
            return null;
        }
    }

    public void onPipelineFailed(String reportId, String stage, String reason) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) return;
        if (STATUS_FAILED.equals(state.getStatus())) return;

        log.warn("Orchestrator: pipeline failed at {}, reportId={}, reason={}", stage, reportId, reason);
        cleanupCredentialSecret(state);
        // cleanup 으로 ref=null 된 상태 먼저 저장 → markFailed 가 fetch 시 ref 없는 상태 유지
        redisStateService.save(state);
        redisStateService.markFailed(reportId, stage + ": " + reason);
    }

    private boolean isPassed(String status) {
        return "PASSED".equalsIgnoreCase(status) || "SUCCESS".equalsIgnoreCase(status);
    }

    /**
     * cancel flag 가 발견된 result handler 가 호출. status=CANCELLED 로 마감하고 부산물(시나리오 캐시,
     * GMS 버퍼/메타, user-prompt, credential SecretRef) 정리. 다음 단계는 트리거하지 않는다.
     */
    private void markCancelled(QaPipelineState state, String stageWhenCancelled, String topicSuffix) {
        String reportId = state.getReportId();
        state.setStatus(STATUS_CANCELLED);
        state.setFailureReason("사용자 취소 (" + stageWhenCancelled + ")");
        boolean detailChanged = redisStateService.applyDetailStage(
                state, QaPipelineDetailStage.FAILED, "사용자 취소", "backend");
        cleanupCredentialSecret(state);
        redisStateService.saveAndPublishDetailStage(state, detailChanged);

        stringRedisTemplate.delete(SCENARIOS_KEY_PREFIX + reportId);
        stringRedisTemplate.delete(GMS_BUFFER_KEY_PREFIX + reportId);
        stringRedisTemplate.delete(GMS_META_KEY_PREFIX + reportId);
        userPromptStore.delete(reportId);
        cancelFlagStore.clear(reportId);

        QaEvent event = QaEvent.builder()
                .eventType("PIPELINE_CANCELLED")
                .reportId(reportId)
                .message("취소 완료")
                .data(Map.of("cancelledAtStage", stageWhenCancelled))
                .build();
        switch (topicSuffix) {
            case "page-discover" -> redisPublisher.publishReportPageDiscover(reportId, event);
            case "scenario-generate" -> redisPublisher.publishReportScenarioGenerate(reportId, event);
            case "execute" -> redisPublisher.publishReportExecute(reportId, event);
            default -> { /* 알 수 없는 suffix — publish 생략 */ }
        }

        log.info("Pipeline cancelled: reportId={}, stageWhenCancelled={}", reportId, stageWhenCancelled);
    }
}
