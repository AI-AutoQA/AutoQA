package com.autoqa.backend.domain.qa.service;

import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.autoqa.backend.domain.qa.dto.message.ExecuteResultMessage;
import com.autoqa.backend.domain.qa.entity.QaReport;
import com.autoqa.backend.domain.qa.repository.QaReportRepository;
import com.autoqa.backend.infrastructure.aws.S3JsonClient;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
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

    private final QaRedisStateService redisStateService;
    private final QaAnalyzeService analyzeService;
    private final QaReportRepository reportRepository;
    private final S3JsonClient s3JsonClient;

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

        state.setBriefS3Url(briefS3Url);
        state.setSummaryS3Url(summaryS3Url);
        state.setAnalysisS3Url(analysisS3Url);
        state.setStatus(STATUS_SCENARIO_GENERATING);
        redisStateService.save(state);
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

        state.setSuiteS3Url(suiteS3Url);
        state.setStatus(STATUS_READY_TO_EXECUTE);
        redisStateService.save(state);
        log.info("Orchestrator: SCENARIO_GENERATE_DONE → READY_TO_EXECUTE, reportId={}", reportId);
        // 자동 트리거 없음 — 사용자가 시나리오 검토 후 /api/qa/execute 명시적 호출
    }

    @Transactional
    public void onExecuteDone(String reportId, ExecuteResultMessage msg) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) {
            log.warn("Pipeline state not found for reportId={}, skip onExecuteDone", reportId);
            return;
        }

        if (reportRepository.existsById(reportId)) {
            log.warn("Duplicate execute result ignored for reportId={}", reportId);
            return;
        }

        boolean success = isPassed(msg.getStatus()) || "PARTIAL".equalsIgnoreCase(msg.getStatus());

        QaReport report = buildReport(reportId, state, msg);
        reportRepository.save(report);

        state.setResultS3Url(msg.getResultS3Url());
        state.setStatus(success ? STATUS_COMPLETED : STATUS_FAILED);
        if (!success && msg.getErrorMessage() != null) {
            state.setFailureReason(msg.getErrorMessage());
        }
        redisStateService.save(state);

        log.info("QA execution saved to DB: reportId={}, status={}", reportId, state.getStatus());
    }

    public void onPipelineFailed(String reportId, String stage, String reason) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null) return;
        if (STATUS_FAILED.equals(state.getStatus())) return;

        log.warn("Orchestrator: pipeline failed at {}, reportId={}, reason={}", stage, reportId, reason);
        redisStateService.markFailed(reportId, stage + ": " + reason);
    }

    private QaReport buildReport(String reportId, QaPipelineState state, ExecuteResultMessage msg) {
        ExecuteResultMessage.ExecuteSummary summary = msg.getSummary();
        Integer total   = summary != null ? summary.getTotalScenarios() : 0;
        Integer passed  = summary != null ? summary.getPassed()         : 0;
        Integer failed  = summary != null ? summary.getFailed()         : 0;
        Integer duration = msg.getDurationMs() != null ? msg.getDurationMs().intValue() : null;

        String reportJson = null;
        if (msg.getResultS3Url() != null && !msg.getResultS3Url().isBlank()) {
            try {
                JsonNode node = s3JsonClient.downloadJson(msg.getResultS3Url());
                reportJson = node.toString();
            } catch (Exception e) {
                log.warn("Failed to download result JSON for reportId={}: {}", reportId, e.getMessage());
            }
        }

        return QaReport.builder()
                .id(reportId)
                .userId(state.getUserId() != null ? state.getUserId() : 0L)
                .pageUrl(state.getPageUrl() != null ? state.getPageUrl() : "")
                .summary(buildSummaryText(msg))
                .totalScenarios(total != null ? total : 0)
                .successCount(passed != null ? passed : 0)
                .failCount(failed)
                .duration(duration)
                .testBrowser(null)
                .reportJson(reportJson)
                .graph(null)
                .build();
    }

    private String buildSummaryText(ExecuteResultMessage msg) {
        ExecuteResultMessage.ExecuteSummary s = msg.getSummary();
        if (s == null) return msg.getStatus() != null ? msg.getStatus() : "";
        return String.format("total=%d, passed=%d, partial=%d, failed=%d",
                nullSafe(s.getTotalScenarios()),
                nullSafe(s.getPassed()),
                nullSafe(s.getPartial()),
                nullSafe(s.getFailed()));
    }

    private int nullSafe(Integer v) { return v == null ? 0 : v; }

    private boolean isPassed(String status) {
        return "PASSED".equalsIgnoreCase(status) || "SUCCESS".equalsIgnoreCase(status);
    }
}
