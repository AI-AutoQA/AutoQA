package com.autoqa.backend.domain.qa.service;

import java.util.List;

import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;

import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * QA 파이프라인 자동 진행 오케스트레이터.
 *
 * Redis Pub/Sub 이벤트(*_DONE)를 받으면 다음 단계 SQS 발행 또는 HTTP 호출을 자동 트리거.
 * 사용자는 /api/qa/start 한 번만 호출하면 시나리오 생성까지 자동 진행됨.
 *
 * 상태 머신:
 *   PAGE_DISCOVERING → ELEMENT_DISCOVERING → SCENARIO_GENERATING → READY_TO_EXECUTE
 *   (사용자 검토 후 /api/qa/execute 호출) → EXECUTING → COMPLETED
 *   실패 시: FAILED
 *
 * 멱등성: 상태 체크로 중복 트리거 방지.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaPipelineOrchestrator {

    public static final String STATUS_PAGE_DISCOVERING = "PAGE_DISCOVERING";
    public static final String STATUS_ELEMENT_DISCOVERING = "ELEMENT_DISCOVERING";
    public static final String STATUS_SCENARIO_GENERATING = "SCENARIO_GENERATING";
    public static final String STATUS_READY_TO_EXECUTE = "READY_TO_EXECUTE";
    public static final String STATUS_EXECUTING = "EXECUTING";
    public static final String STATUS_COMPLETED = "COMPLETED";
    public static final String STATUS_FAILED = "FAILED";

    private final QaRedisStateService redisStateService;
    private final QaElementDiscoverService elementDiscoverService;
    private final QaAnalyzeService analyzeService;

    @Async("qaTaskExecutor")
    public void onPageDiscoverDone(String reportId, List<QaPipelineState.PageInfo> pages) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) {
            log.warn("Pipeline state not found for reportId={}, skip orchestration", reportId);
            return;
        }
        if (!STATUS_PAGE_DISCOVERING.equals(state.getStatus())) {
            log.info("Skip onPageDiscoverDone, status={}, reportId={}", state.getStatus(), reportId);
            return;
        }

        state.setPages(pages);
        state.setStatus(STATUS_ELEMENT_DISCOVERING);
        redisStateService.save(state);
        log.info("Orchestrator: PAGE_DISCOVER_DONE → ELEMENT_DISCOVERING, reportId={}", reportId);

        try {
            elementDiscoverService.requestElementDiscover(reportId);
        } catch (Exception e) {
            log.error("Element discover trigger failed for reportId={}: {}", reportId, e.getMessage(), e);
            redisStateService.markFailed(reportId, "ELEMENT_DISCOVER_TRIGGER: " + e.getMessage());
        }
    }

    @Async("qaTaskExecutor")
    public void onElementDiscoverDone(String reportId, String s3Url) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) return;
        if (!STATUS_ELEMENT_DISCOVERING.equals(state.getStatus())) {
            log.info("Skip onElementDiscoverDone, status={}, reportId={}", state.getStatus(), reportId);
            return;
        }

        state.setS3Url(s3Url);
        state.setStatus(STATUS_SCENARIO_GENERATING);
        redisStateService.save(state);
        log.info("Orchestrator: ELEMENT_DISCOVER_DONE → SCENARIO_GENERATING, reportId={}", reportId);

        try {
            analyzeService.analyze(reportId, s3Url, null);
        } catch (Exception e) {
            log.error("Analyze trigger failed for reportId={}: {}", reportId, e.getMessage(), e);
            redisStateService.markFailed(reportId, "ANALYZE_TRIGGER: " + e.getMessage());
        }
    }

    @Async("qaTaskExecutor")
    public void onScenarioGenerateDone(String reportId) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) return;
        if (!STATUS_SCENARIO_GENERATING.equals(state.getStatus())) {
            log.info("Skip onScenarioGenerateDone, status={}, reportId={}", state.getStatus(), reportId);
            return;
        }

        state.setStatus(STATUS_READY_TO_EXECUTE);
        redisStateService.save(state);
        log.info("Orchestrator: SCENARIO_GENERATE_DONE → READY_TO_EXECUTE, reportId={}", reportId);
        // 자동 트리거 없음 — 사용자 시나리오 검토 후 /api/qa/execute 명시적 호출
    }

    public void onPipelineFailed(String reportId, String stage, String reason) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) return;
        if (STATUS_FAILED.equals(state.getStatus())) return;

        log.warn("Orchestrator: pipeline failed at {}, reportId={}, reason={}", stage, reportId, reason);
        redisStateService.markFailed(reportId, stage + ": " + reason);
    }
}
