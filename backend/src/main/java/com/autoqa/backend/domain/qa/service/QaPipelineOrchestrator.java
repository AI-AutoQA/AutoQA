package com.autoqa.backend.domain.qa.service;

import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import org.springframework.data.redis.core.StringRedisTemplate;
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
    private final GmsScenarioFixerService gmsScenarioFixerService;
    private final GmsDescriptionService gmsDescriptionService;
    private final QaScenarioRecommendationService recommendationService;
    private final QaDemoScenarioFixtureService demoScenarioFixtureService;

    /** 시나리오 생성 최대 시도 횟수 (처음 1회 + 자동 retry 2회). */
    private static final int MAX_SCENARIO_ATTEMPTS = 3;

    /**
     * description 가공 진행 중 마커. 검증 통과 → describeAndCache 호출 전에 detailMessage 에 set.
     * 동일 reportId 의 두 번째 스레드가 진입했을 때 이 마커를 보고 description 중복 호출 skip.
     * READY_TO_EXECUTE 전이 시 detailMessage 가 null 로 clear 됨 → 다음 cycle 영향 없음.
     */
    private static final String DETAIL_MSG_DESCRIBING = "AI 요약 생성 중...";

    /**
     * SQS 결과 큐 컨슈머가 동기적으로 호출. 처리 완료까지 대기 후 deleteMessage 되도록
     * @Async 사용하지 않음 — 백엔드 장애 시 메시지 가시성 만료 → SQS 재배달로 자동 복구.
     */
    public void onPageAnalysisDone(String reportId,
                                   String briefS3Url,
                                   String summaryS3Url,
                                   String analysisS3Url) {
        QaPipelineState snapshot = redisStateService.get(reportId);
        if (snapshot == null) {
            log.warn("Pipeline state not found for reportId={}, skip onPageAnalysisDone", reportId);
            return;
        }
        if (!STATUS_PAGE_ANALYZING.equals(snapshot.getStatus())) {
            log.info("Skip onPageAnalysisDone, status={}, reportId={}", snapshot.getStatus(), reportId);
            return;
        }
        if (cancelFlagStore.isCancelled(reportId)) {
            markCancelled(reportId, "PAGE_ANALYZING", "page-discover");
            return;
        }

        // atomic load-modify-save 로 race 방지 (예: RedisProgressSubscriber 의 detailStage 갱신과 충돌)
        redisStateService.modifyWithDetailStage(reportId, state -> {
            state.setBriefS3Url(briefS3Url);
            state.setSummaryS3Url(summaryS3Url);
            state.setAnalysisS3Url(analysisS3Url);
            state.setStatus(STATUS_SCENARIO_GENERATING);
            state.setScenarioAttemptCount(1);
            return redisStateService.applyDetailStage(
                    state,
                    QaPipelineDetailStage.ANALYSIS_RESULT_CHECKING,
                    null,
                    "backend");
        });
        log.info("Orchestrator: PAGE_ANALYSIS_DONE → SCENARIO_GENERATING (attempt 1), reportId={}", reportId);

        if (demoScenarioFixtureService.isEnabled()) {
            String suiteS3Url = String.format("s3://scenario-generator/jobs/%s/result/scenarios.json", reportId);
            log.info("Scenario generation shortcut enabled: schedule prepared scenario generation, reportId={}", reportId);
            demoScenarioFixtureService.scheduleScenarioGeneration(
                    reportId,
                    suiteS3Url,
                    analysisS3Url,
                    () -> onScenarioGenerateDone(reportId, suiteS3Url));
            return;
        }

        try {
            analyzeService.analyze(reportId, briefS3Url, summaryS3Url);
        } catch (Exception e) {
            log.error("Analyze trigger failed for reportId={}: {}", reportId, e.getMessage(), e);
            redisStateService.markFailed(reportId, "ANALYZE_TRIGGER: " + e.getMessage());
        }
    }

    /**
     * SQS 결과 큐 컨슈머가 동기적으로 호출. GMS 가공 (60~90초) 까지 끝낸 후 리턴 → 컨슈머가 그 후
     * deleteMessage. 처리 도중 백엔드 죽으면 SQS 가 visibility timeout 만료 후 재배달 → 자동 복구.
     */
    public void onScenarioGenerateDone(String reportId, String suiteS3Url) {
        QaPipelineState snapshot = redisStateService.get(reportId);
        if (snapshot == null) return;
        if (!STATUS_SCENARIO_GENERATING.equals(snapshot.getStatus())) {
            log.info("Skip onScenarioGenerateDone, status={}, reportId={}", snapshot.getStatus(), reportId);
            return;
        }
        if (cancelFlagStore.isCancelled(reportId)) {
            markCancelled(reportId, "SCENARIO_GENERATING", "scenario-generate");
            return;
        }

        // suiteS3Url 저장 (atomic)
        redisStateService.modify(reportId, state -> state.setSuiteS3Url(suiteS3Url));

        // Suite 유효성 검증 — 실패 시 자동 retry (최대 MAX_SCENARIO_ATTEMPTS 회)
        SuiteValidationResult validation;
        try {
            validation = suiteValidationService.validate(reportId);
        } catch (Exception e) {
            log.error("Suite validation threw for reportId={}: {}", reportId, e.getMessage(), e);
            markFailedAfterRetry(reportId, "Suite validation exception: " + e.getMessage());
            return;
        }

        if (!validation.isValid()) {
            final List<String> errorsSnapshot = validation.getErrors();
            log.warn("Suite validation FAILED: reportId={}, errors={}", reportId, errorsSnapshot);

            // attempt 증가 + lastValidationErrors 갱신을 atomic 으로 (modify 락 안에서 check-and-act).
            // 동시 진입 (SQS 풀 3개) 시 한 스레드만 nextAttempt 받고 나머지는 -1 → skip.
            final java.util.concurrent.atomic.AtomicInteger nextAttemptHolder =
                    new java.util.concurrent.atomic.AtomicInteger(-1);
            redisStateService.modify(reportId, s -> {
                int curr = s.getScenarioAttemptCount() == null ? 1 : s.getScenarioAttemptCount();
                if (curr >= MAX_SCENARIO_ATTEMPTS) return; // 다른 스레드가 이미 최종 처리 진입
                int next = curr + 1;
                s.setLastValidationErrors(errorsSnapshot);
                s.setScenarioAttemptCount(next);
                nextAttemptHolder.set(next);
            });
            int nextAttempt = nextAttemptHolder.get();
            if (nextAttempt < 0) {
                log.info("Skip duplicate processing — another thread already advanced to MAX attempts: reportId={}",
                        reportId);
                return;
            }

            if (nextAttempt < MAX_SCENARIO_ATTEMPTS) {
                // 1차/2차 실패: AI worker 에 재요청 (비동기 — SQS 재배달로 다시 진입)
                log.info("Auto-retry scenario generation via AI worker: reportId={}, nextAttempt={}",
                        reportId, nextAttempt);
                try {
                    scenarioRetryService.retry(reportId);
                } catch (Exception e) {
                    log.error("Auto-retry failed for reportId={}: {}", reportId, e.getMessage(), e);
                    markFailedAfterRetry(reportId, "Auto-retry trigger failed: " + e.getMessage());
                }
                return;
            }

            // 마지막 시도 (3차): AI worker 호출 대신 백엔드가 GMS 로 직접 보정.
            // 토큰/시간 절감: 실패한 시나리오만 GMS 에 보내고 보정본으로 Redis 덮어쓰기 후 재검증.
            log.info("Auto-fix scenarios via GMS (attempt {}/{}): reportId={}",
                    nextAttempt, MAX_SCENARIO_ATTEMPTS, reportId);

            // cancel 체크 — GMS fix (5~15초) 직전. 토큰 낭비 방지.
            if (cancelFlagStore.isCancelled(reportId)) {
                markCancelled(reportId, "SCENARIO_GENERATING", "scenario-generate");
                return;
            }

            try {
                gmsScenarioFixerService.fixInRedis(reportId, errorsSnapshot);
            } catch (Exception e) {
                log.error("GMS scenario fix failed for reportId={}: {}", reportId, e.getMessage(), e);
                markFailedAfterRetry(reportId, "GMS scenario fix failed: " + e.getMessage());
                return;
            }

            SuiteValidationResult revalidation;
            try {
                revalidation = suiteValidationService.validate(reportId);
            } catch (Exception e) {
                log.error("Re-validation after GMS fix threw for reportId={}: {}",
                        reportId, e.getMessage(), e);
                markFailedAfterRetry(reportId, "Re-validation exception: " + e.getMessage());
                return;
            }

            // 재검증 실패 — drop fallback 으로 잔여 scenario-level 에러를 가진 시나리오를 떨어뜨리고 한 번 더 검증.
            // 일부만 잃고 나머지는 살리는 게 전체 FAILED 보다 사용자 가치가 높다.
            if (!revalidation.isValid()) {
                final List<String> revalidationErrors = revalidation.getErrors();
                log.warn("Validation FAILED after GMS fix (attempt {}/{}), attempting drop fallback: reportId={}, errors={}",
                        nextAttempt, MAX_SCENARIO_ATTEMPTS, reportId, revalidationErrors);

                int dropped;
                try {
                    dropped = gmsScenarioFixerService.dropFailingScenariosInRedis(reportId, revalidationErrors);
                } catch (Exception e) {
                    log.error("Drop fallback failed for reportId={}: {}", reportId, e.getMessage(), e);
                    redisStateService.modify(reportId, s -> s.setLastValidationErrors(revalidationErrors));
                    markFailedAfterRetry(reportId, "Drop fallback failed: " + e.getMessage());
                    return;
                }

                if (dropped == 0) {
                    // scenario-level 매칭이 없음 → 모두 suite-level 에러. drop 으로 해결 불가.
                    redisStateService.modify(reportId, s -> s.setLastValidationErrors(revalidationErrors));
                    markFailedAfterRetry(reportId,
                            "Suite validation failed after GMS auto-fix (suite-level errors): "
                                    + String.join("; ", revalidationErrors));
                    return;
                }

                try {
                    revalidation = suiteValidationService.validate(reportId);
                } catch (Exception e) {
                    log.error("Re-validation after drop fallback threw for reportId={}: {}",
                            reportId, e.getMessage(), e);
                    markFailedAfterRetry(reportId, "Re-validation after drop exception: " + e.getMessage());
                    return;
                }

                if (!revalidation.isValid()) {
                    final List<String> finalErrors = revalidation.getErrors();
                    redisStateService.modify(reportId, s -> s.setLastValidationErrors(finalErrors));
                    log.warn("Validation FAILED even after GMS fix + drop fallback: reportId={}, errors={}",
                            reportId, finalErrors);
                    markFailedAfterRetry(reportId,
                            "Suite validation failed even after GMS fix + drop fallback: "
                                    + String.join("; ", finalErrors));
                    return;
                }

                log.info("Validation passed after GMS fix + drop fallback (dropped {}): reportId={}",
                        dropped, reportId);
            }

            // GMS 보정 (+ drop fallback) 통과 → 잔재 stale 검증 에러 clear 후 정상 흐름으로 fall-through
            // (clear 안 하면 READY_TO_EXECUTE 인데 state 에 검증 실패 흔적이 남아 프론트 혼란)
            redisStateService.modify(reportId, s -> s.setLastValidationErrors(null));
            log.info("GMS fix succeeded → continue with description + READY_TO_EXECUTE: reportId={}", reportId);
            validation = revalidation;
        }

        // 검증 통과 → 검토 페이지 진입 전에 GMS 자연어 가공까지 끝낸 후 READY_TO_EXECUTE 전이.
        // 가공 중에는 detailMessage 로 진행 상태를 사용자에게 알리고, 가공 완료 후에야 status 가 바뀌어
        // 프론트가 검토 페이지로 이동하게 만든다 (description 누락 상태로 검토 페이지에 들어가는 일 없음).
        //
        // SQS at-least-once 로 같은 reportId 의 SCENARIO_GENERATE_DONE 메시지가 동시 진입 시,
        // 첫 스레드만 descirbeAndCache + READY 전이 진행하도록 idempotency 가드:
        //   - detailMessage 에 DETAIL_MSG_DESCRIBING 마커 set (atomic)
        //   - 두 번째 스레드는 이 마커 또는 status==READY 보고 skip
        //   - 1·2차 통과 시 lastValidationErrors 잔재도 같은 modify 안에서 clear
        final java.util.concurrent.atomic.AtomicBoolean shouldProceed =
                new java.util.concurrent.atomic.AtomicBoolean(false);
        redisStateService.modifyWithDetailStage(reportId, state -> {
            if (STATUS_READY_TO_EXECUTE.equals(state.getStatus())
                    || DETAIL_MSG_DESCRIBING.equals(state.getDetailMessage())) {
                return false; // 이미 다른 스레드가 description 단계 진입
            }
            shouldProceed.set(true);
            state.setLastValidationErrors(null);
            return redisStateService.applyDetailStage(
                    state,
                    QaPipelineDetailStage.VALIDATING_AND_PREPARING,
                    DETAIL_MSG_DESCRIBING,
                    "backend");
        });
        if (!shouldProceed.get()) {
            log.info("Skip duplicate description+ready transition — another thread already advanced: reportId={}",
                    reportId);
            return;
        }

        // cancel 체크 — describeAndCache (60~90초) 직전. 가장 큰 GMS 토큰 비용 보호.
        if (cancelFlagStore.isCancelled(reportId)) {
            markCancelled(reportId, "SCENARIO_GENERATING", "scenario-generate");
            return;
        }

        // GMS 가공은 락 밖에서 (60~90초 소요 — 같은 reportId 의 다른 progress 이벤트가 차단되지 않게)
        try {
            gmsDescriptionService.describeAndCache(reportId);
        } catch (Exception e) {
            // GMS 가공 실패해도 흐름은 계속 — 검토 페이지엔 raw 시나리오만 노출됨.
            log.warn("GMS description failed (continue without): reportId={}, reason={}", reportId, e.getMessage());
        }

        // cancel 체크 — READY_TO_EXECUTE 전이 직전 (UX 정확성).
        if (cancelFlagStore.isCancelled(reportId)) {
            markCancelled(reportId, "SCENARIO_GENERATING", "scenario-generate");
            return;
        }

        // 가공 완료 → READY_TO_EXECUTE 전이 (atomic)
        redisStateService.modifyWithDetailStage(reportId, state -> {
            state.setStatus(STATUS_READY_TO_EXECUTE);
            return redisStateService.applyDetailStage(
                    state,
                    QaPipelineDetailStage.VALIDATING_AND_PREPARING,
                    null,
                    "backend");
        });

        // 검증 + GMS 가공 + READY_TO_EXECUTE 전이까지 완료된 시점에 비로소 SCENARIO_GENERATE_DONE 발행.
        // 프론트는 이 이벤트로 검토 페이지로 진입 → /scenarios-preview 응답에 항상 description 포함됨.
        QaEvent doneEvent = QaEvent.builder()
                .eventType("SCENARIO_GENERATE_DONE")
                .reportId(reportId)
                .message("시나리오 생성 완료")
                .data(Map.of("suiteS3Url", suiteS3Url))
                .build();
        redisPublisher.publishReportScenarioGenerate(reportId, doneEvent);

        log.info("Orchestrator: SCENARIO_GENERATE_DONE (validated + described) → READY_TO_EXECUTE, reportId={}, warnings={}",
                reportId, validation.getWarnings().size());
        // 자동 트리거 없음 — 사용자가 시나리오 검토 후 /api/qa/execute 명시적 호출
    }

    private void markFailedAfterRetry(String reportId, String reason) {
        redisStateService.markFailed(reportId, reason);
    }

    public void onExecuteDone(String reportId, ExecuteResultMessage msg) {
        QaPipelineState snapshot = redisStateService.get(reportId);
        if (snapshot == null) {
            log.warn("Pipeline state not found for reportId={}, skip onExecuteDone", reportId);
            return;
        }
        if (cancelFlagStore.isCancelled(reportId)) {
            // 부분 결과는 DB에 저장하지 않고 CANCELLED 로 마감
            markCancelled(reportId, "EXECUTING", "execute");
            return;
        }

        // DB 저장은 락 밖에서 (긴 트랜잭션). state 변경은 락 안에서.
        JsonNode suiteReport = downloadSuiteReportSafely(reportId, msg.getResultS3Url());
        boolean executionResultCreated = suiteReport != null || hasText(msg.getResultS3Url());
        resultPersistenceService.persistTree(reportId, snapshot, msg, suiteReport);

        redisStateService.modifyWithDetailStage(reportId, state -> {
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
            cleanupCredentialSecretInState(state);
            return detailChanged;
        });

        log.info("QA execution saved to DB: reportId={}", reportId);

        // 실패/부분실패 시나리오에 대해 GMS 추천 개선안을 비동기 백그라운드로 생성.
        // suite-report 가 이미 메모리에 있으므로 S3 추가 다운로드 없이 그대로 전달.
        // 실패해도 onExecuteDone 의 응답·상태 흐름엔 영향 없음.
        if (suiteReport != null) {
            final JsonNode finalSuiteReport = suiteReport;
            CompletableFuture
                .runAsync(() -> recommendationService.generateForReport(reportId, finalSuiteReport))
                .exceptionally(e -> {
                    log.warn("Recommendation generation failed: reportId={}, reason={}",
                            reportId, e.getMessage());
                    return null;
                });
        }
    }

    /** modify 콜백 안에서 사용 — state 객체에 직접 mutate 만 함 (credential vault 호출은 외부에서). */
    private void cleanupCredentialSecretInState(QaPipelineState state) {
        String ref = state.getCredentialSecretRef();
        if (ref == null) return;
        try {
            credentialVaultService.delete(ref);
        } catch (Exception e) {
            log.warn("credential vault delete failed: reportId={}, ref={}, reason={}",
                    state.getReportId(), ref, e.getMessage());
        }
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
        QaPipelineState snapshot = redisStateService.get(reportId);
        if (snapshot == null) return;
        if (STATUS_FAILED.equals(snapshot.getStatus())) return;

        log.warn("Orchestrator: pipeline failed at {}, reportId={}, reason={}", stage, reportId, reason);
        // credential cleanup 을 같은 락 안에서 처리 → markFailed 의 fetch 가 ref=null 된 상태를 본다
        redisStateService.modify(reportId, this::cleanupCredentialSecretInState);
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
    private void markCancelled(String reportId, String stageWhenCancelled, String topicSuffix) {
        redisStateService.modifyWithDetailStage(reportId, state -> {
            state.setStatus(STATUS_CANCELLED);
            state.setFailureReason("사용자 취소 (" + stageWhenCancelled + ")");
            boolean detailChanged = redisStateService.applyDetailStage(
                    state, QaPipelineDetailStage.FAILED, "사용자 취소", "backend");
            cleanupCredentialSecretInState(state);
            return detailChanged;
        });

        // 부산물 cleanup 은 락 밖 — 다른 redis 키와 외부 store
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
