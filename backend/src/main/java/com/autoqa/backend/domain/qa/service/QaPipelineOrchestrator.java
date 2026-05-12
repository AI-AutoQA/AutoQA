package com.autoqa.backend.domain.qa.service;

import java.util.Map;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.ExecuteResultMessage;
import com.autoqa.backend.domain.qa.validation.QaSuiteValidationService;
import com.autoqa.backend.domain.qa.validation.SuiteValidationResult;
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
    private final QaSuiteValidationService suiteValidationService;
    private final QaScenarioRetryService scenarioRetryService;
    private final GmsDescriptionService gmsDescriptionService;

    /** 시나리오 생성 최대 시도 횟수 (처음 1회 + 자동 retry 2회). */
    private static final int MAX_SCENARIO_ATTEMPTS = 3;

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
        state.setScenarioAttemptCount(1);
        boolean detailChanged = redisStateService.applyDetailStage(
                state,
                QaPipelineDetailStage.ANALYSIS_RESULT_CHECKING,
                null,
                "backend");
        redisStateService.saveAndPublishDetailStage(state, detailChanged);
        log.info("Orchestrator: PAGE_ANALYSIS_DONE → SCENARIO_GENERATING (attempt 1), reportId={}", reportId);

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
        redisStateService.save(state);

        // Suite 유효성 검증 — 실패 시 자동 retry (최대 MAX_SCENARIO_ATTEMPTS 회)
        SuiteValidationResult validation;
        try {
            validation = suiteValidationService.validate(reportId);
        } catch (Exception e) {
            log.error("Suite validation threw for reportId={}: {}", reportId, e.getMessage(), e);
            markFailedAfterRetry(state, "Suite validation exception: " + e.getMessage());
            return;
        }

        if (!validation.isValid()) {
            int currentAttempt = state.getScenarioAttemptCount() == null
                    ? 1 : state.getScenarioAttemptCount();
            state.setLastValidationErrors(validation.getErrors());
            log.warn("Suite validation FAILED (attempt {}/{}): reportId={}, errors={}",
                    currentAttempt, MAX_SCENARIO_ATTEMPTS, reportId, validation.getErrors());

            if (currentAttempt < MAX_SCENARIO_ATTEMPTS) {
                state.setScenarioAttemptCount(currentAttempt + 1);
                redisStateService.save(state);
                log.info("Auto-retry scenario generation: reportId={}, nextAttempt={}",
                        reportId, currentAttempt + 1);
                try {
                    scenarioRetryService.retry(reportId);
                } catch (Exception e) {
                    log.error("Auto-retry failed for reportId={}: {}", reportId, e.getMessage(), e);
                    markFailedAfterRetry(state, "Auto-retry trigger failed: " + e.getMessage());
                }
                return;
            }

            // 시도 횟수 소진 → 진짜 FAILED
            markFailedAfterRetry(state,
                    "Suite validation failed after " + MAX_SCENARIO_ATTEMPTS + " attempts: "
                            + String.join("; ", validation.getErrors()));
            return;
        }

        // 검증 통과 → 검토 페이지 진입 전에 GMS 자연어 가공까지 끝낸 후 READY_TO_EXECUTE 전이.
        // 가공 중에는 detailMessage 로 진행 상태를 사용자에게 알리고, 가공 완료 후에야 status 가 바뀌어
        // 프론트가 검토 페이지로 이동하게 만든다 (description 누락 상태로 검토 페이지에 들어가는 일 없음).
        boolean describingStageChanged = redisStateService.applyDetailStage(
                state,
                QaPipelineDetailStage.VALIDATING_AND_PREPARING,
                "AI 요약 생성 중...",
                "backend");
        redisStateService.saveAndPublishDetailStage(state, describingStageChanged);

        try {
            gmsDescriptionService.describeAndCache(reportId);
        } catch (Exception e) {
            // GMS 가공 실패해도 흐름은 계속 — 검토 페이지엔 raw 시나리오만 노출됨.
            log.warn("GMS description failed (continue without): reportId={}, reason={}", reportId, e.getMessage());
        }

        state.setStatus(STATUS_READY_TO_EXECUTE);
        boolean detailChanged = redisStateService.applyDetailStage(
                state,
                QaPipelineDetailStage.VALIDATING_AND_PREPARING,
                null,
                "backend");
        redisStateService.saveAndPublishDetailStage(state, detailChanged);
        log.info("Orchestrator: SCENARIO_GENERATE_DONE (validated + described) → READY_TO_EXECUTE, reportId={}, warnings={}",
                reportId, validation.getWarnings().size());
        // 자동 트리거 없음 — 사용자가 시나리오 검토 후 /api/qa/execute 명시적 호출
    }

    private void markFailedAfterRetry(QaPipelineState state, String reason) {
        redisStateService.markFailed(state.getReportId(), reason);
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

        JsonNode suiteReport = downloadSuiteReportSafely(reportId, msg.getResultS3Url());
        boolean executionResultCreated = suiteReport != null || hasText(msg.getResultS3Url());
        resultPersistenceService.persistTree(reportId, state, msg, suiteReport);

        state.setResultS3Url(msg.getResultS3Url());
        state.setStatus(executionResultCreated ? STATUS_COMPLETED : STATUS_FAILED);
        if (executionResultCreated) {
            state.setFailureReason(null);
        } else if (msg.getErrorMessage() != null) {
            state.setFailureReason(msg.getErrorMessage());
        }
        boolean detailChanged = false;
        if (!executionResultCreated) {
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

    private boolean hasText(String value) {
        return value != null && !value.isBlank();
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
