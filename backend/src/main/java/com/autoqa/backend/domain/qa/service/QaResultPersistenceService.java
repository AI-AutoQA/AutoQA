package com.autoqa.backend.domain.qa.service;

import java.util.Iterator;
import java.util.List;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.autoqa.backend.domain.qa.dto.message.ExecuteResultMessage;
import com.autoqa.backend.domain.qa.entity.QaPage;
import com.autoqa.backend.domain.qa.entity.QaReport;
import com.autoqa.backend.domain.qa.entity.QaScenario;
import com.autoqa.backend.domain.qa.entity.QaStep;
import com.autoqa.backend.domain.qa.repository.QaPageRepository;
import com.autoqa.backend.domain.qa.repository.QaReportRepository;
import com.autoqa.backend.domain.qa.repository.QaScenarioRepository;
import com.autoqa.backend.domain.qa.repository.QaStepRepository;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * suite-report.json (Playwright Worker 산출물) 을 받아
 * QaReport → QaPage → QaScenario → QaStep 트리를 DB 에 저장한다.
 *
 * 현재 가정: 한 reportId 당 단일 페이지(state.pageUrl). 멀티 페이지 크롤은 후속 작업.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaResultPersistenceService {

    private static final int LOG_MAX_LEN = 255;
    private static final int IMAGE_URL_MAX_LEN = 255;

    private final QaReportRepository reportRepository;
    private final QaPageRepository pageRepository;
    private final QaScenarioRepository scenarioRepository;
    private final QaStepRepository stepRepository;
    private final StringRedisTemplate stringRedisTemplate;

    @Transactional
    public void persistTree(String reportId,
                            QaPipelineState state,
                            ExecuteResultMessage msg,
                            JsonNode suiteReport) {

        if (reportRepository.existsById(reportId)) {
            log.warn("Duplicate execute result ignored for reportId={}", reportId);
            return;
        }

        QaReport report = buildReport(reportId, state, msg, suiteReport);
        reportRepository.save(report);

        QaPage page = buildPage(report, state, suiteReport);
        pageRepository.save(page);

        JsonNode scenarioReports = suiteReport != null ? suiteReport.path("scenarioReports") : null;
        if (scenarioReports == null || !scenarioReports.isArray()) {
            log.warn("suite-report has no scenarioReports array, reportId={}", reportId);
            return;
        }

        int scenarioIdx = 0;
        for (Iterator<JsonNode> it = scenarioReports.elements(); it.hasNext(); scenarioIdx++) {
            JsonNode scenarioJson = it.next();
            QaScenario scenario = buildScenario(page, scenarioJson, scenarioIdx);
            scenarioRepository.save(scenario);

            JsonNode stepResults = scenarioJson.path("stepResults");
            if (stepResults.isArray()) {
                int stepOrder = 0;
                for (JsonNode stepJson : stepResults) {
                    QaStep step = buildStep(scenario, stepJson, stepOrder++);
                    stepRepository.save(step);
                }
            }
        }

        log.info("QA tree saved: reportId={}, scenarios={}", reportId, scenarioIdx);

        // DB 저장이 끝났으므로 시나리오/메타 캐시는 더 이상 필요 없음.
        // description 캐시는 24h TTL 동안 유지 — 결과 페이지 새로고침/재진입 시 GMS 가공본을
        // Redis 에서 그대로 복원해 보여주기 위함 (DB 에는 GMS 가공본을 따로 저장하지 않음).
        Long deleted = stringRedisTemplate.delete(List.of(
                "qa:scenarios:" + reportId + ":scenarios",
                "qa:scenarios:" + reportId + ":meta"
        ));
        log.info("Redis scenario cache cleaned up after DB persist: reportId={}, deleted={}",
                reportId, deleted);
    }

    // ── Builders ───────────────────────────────────────────────

    private QaReport buildReport(String reportId,
                                 QaPipelineState state,
                                 ExecuteResultMessage msg,
                                 JsonNode suiteReport) {
        ReportMetrics metrics = resolveReportMetrics(msg, suiteReport);

        String reportJson = suiteReport != null ? suiteReport.toString() : null;
        String pageUrl = state != null && state.getPageUrl() != null ? state.getPageUrl() : "";
        Long userId = state != null && state.getUserId() != null ? state.getUserId() : 0L;
        JsonNode metricsNode = suiteReport != null ? suiteReport.path("metrics") : null;

        return QaReport.builder()
                .id(reportId)
                .userId(userId)
                .pageUrl(pageUrl)
                .summary(buildSummaryText(msg))
                .status(truncate(firstNonBlank(
                        suiteReport != null ? suiteReport.path("status").asText(null) : null,
                        msg != null ? msg.getStatus() : null,
                        ""), 30).toUpperCase())
                .suiteName(truncate(suiteReport != null ? suiteReport.path("suiteName").asText(null) : null, 255))
                .totalScenarios(metrics.totalScenarios())
                .successCount(metrics.passed())
                .failCount(metrics.failed())
                .partialCount(metrics.partial())
                .skippedCount(metrics.skipped())
                .blockedCount(metrics.blocked())
                .duration(metrics.duration())
                .healthScore(nonNegativeIntegerOrNull(metricsNode != null ? metricsNode.path("healthScore").asLong(-1L) : -1L))
                .passRate(nonNegativeIntegerOrNull(metricsNode != null ? metricsNode.path("passRate").asLong(-1L) : -1L))
                .testBrowser(null)
                .reportJson(reportJson)
                .metricsJson(jsonOrNull(metricsNode))
                .graph(null)
                .build();
    }

    private QaPage buildPage(QaReport report, QaPipelineState state, JsonNode suiteReport) {
        String pageUrl = report.getPageUrl();
        if (pageUrl == null || pageUrl.isBlank()) {
            pageUrl = suiteReport != null ? suiteReport.path("baseURL").asText("") : "";
        }
        return QaPage.builder()
                .report(report)
                .pageUrl(pageUrl)
                .status("ANALYZED")
                .imageUrl("")
                .pageReport(null)
                .build();
    }

    private QaScenario buildScenario(QaPage page, JsonNode s, int scenarioIdx) {
        String name = firstNonBlank(s.path("scenarioName").asText(null), s.path("scenarioId").asText(null), "scenario-" + scenarioIdx);
        // S3 업로드 후 worker 가 videoS3Url 을 추가 (s3Artifacts.js#uploadQaExecutionArtifacts).
        // videoPath 는 로컬 경로(C:/iforcu/...) 그대로 남으므로 폴백.
        String videoUrl = firstNonBlank(
                s.path("videoS3Url").asText(null),
                s.path("videoArtifact").path("s3Url").asText(null),
                s.path("videoUrl").asText(null),
                s.path("videoPath").asText(null),
                "");
        String summary  = s.path("description").asText(null);

        JsonNode summaryNode = s.path("summary");
        int passed = summaryNode.path("passed").asInt(0);
        int failed = summaryNode.path("failed").asInt(0);

        return QaScenario.builder()
                .page(page)
                .scenarioName(truncate(name, 255))
                .scenarioIndex(scenarioIdx)
                .externalScenarioId(truncate(s.path("scenarioId").asText(null), 100))
                .videoUrl(videoUrl != null ? videoUrl : "")
                .summary(summary)
                .status(s.path("status").asText("").toUpperCase())
                .successCount(passed)
                .failCount(failed)
                .partialCount(summaryNode.path("partial").asInt(0))
                .skippedCount(summaryNode.path("skipped").asInt(0))
                .blockedCount(summaryNode.path("blocked").asInt(0))
                .durationMs(nonNegativeLongOrNull(s.path("durationMs").asLong(-1L)))
                .tagsJson(jsonOrNull(s.path("tags")))
                .humanNotesJson(jsonOrNull(s.path("humanNotes")))
                .assertionPassedCount(nonNegativeIntegerOrNull(summaryNode.path("assertionPassedCount").asLong(-1L)))
                .assertionFailedCount(nonNegativeIntegerOrNull(summaryNode.path("assertionFailedCount").asLong(-1L)))
                .fallbackLocatorUsageCount(nonNegativeIntegerOrNull(summaryNode.path("fallbackLocatorUsageCount").asLong(-1L)))
                .selfHealingCount(nonNegativeIntegerOrNull(summaryNode.path("selfHealingCount").asLong(-1L)))
                .errorClassificationJson(jsonOrNull(summaryNode.path("errorClassification")))
                .build();
    }

    private QaStep buildStep(QaScenario scenario, JsonNode st, int stepOrder) {
        String stepName   = firstNonBlank(st.path("name").asText(null), st.path("type").asText(null), "step-" + stepOrder);
        String actionType = st.path("type").asText("");
        String target     = extractTarget(st);
        String expected   = extractExpected(st);
        String errorMsg   = extractErrorMessage(st);
        String log        = extractLog(st);
        String imageUrl   = extractImageUrl(st);
        long   durationMs = st.path("durationMs").asLong(0L);

        return QaStep.builder()
                .scenario(scenario)
                .stepName(truncate(stepName, 255))
                .stepOrder(stepOrder)
                .externalStepId(truncate(st.path("stepId").asText(null), 100))
                .actionType(truncate(actionType, 30))
                .target(target)
                .expectedResult(expected)
                .status(truncate(st.path("status").asText("").toUpperCase(), 30))
                .log(truncate(log, LOG_MAX_LEN))
                .imageUrl(truncate(imageUrl, IMAGE_URL_MAX_LEN))
                .durationMs(durationMs)
                .errorCode(truncate(st.path("errorCode").asText(null), 100))
                .errorMessage(errorMsg)
                .resolutionJson(jsonOrNull(st.path("resolutionResult")))
                .artifactsJson(jsonOrNull(st.path("artifacts")))
                .build();
    }

    // ── Field extraction helpers ───────────────────────────────

    private String extractTarget(JsonNode st) {
        JsonNode resolution = st.path("resolutionResult");
        if (resolution.isObject()) {
            String locatorValue = resolution.path("locatorValue").asText(null);
            if (locatorValue != null && !locatorValue.isBlank()) {
                String kind = resolution.path("locatorKind").asText(null);
                return kind != null ? kind + ":" + locatorValue : locatorValue;
            }
            String selector = resolution.path("selector").asText(null);
            if (selector != null && !selector.isBlank()) return selector;
        }
        JsonNode targetNode = st.path("target");
        if (targetNode.isTextual()) return targetNode.asText();
        if (targetNode.isObject()) return targetNode.toString();
        return null;
    }

    private String extractExpected(JsonNode st) {
        JsonNode assertion = st.path("assertionResult");
        if (assertion.isObject()) {
            String expected = assertion.path("expected").asText(null);
            if (expected != null) return expected;
            return assertion.toString();
        }
        return st.path("expectedResult").asText(null);
    }

    private String extractErrorMessage(JsonNode st) {
        JsonNode err = st.path("error");
        if (err.isObject()) {
            return err.path("message").asText(null);
        }
        if (err.isTextual()) {
            return err.asText();
        }
        return null;
    }

    private String extractLog(JsonNode st) {
        StringBuilder sb = new StringBuilder();

        String errorCode = st.path("errorCode").asText(null);
        if (errorCode != null && !errorCode.isBlank() && !"null".equals(errorCode)) {
            sb.append("[").append(errorCode).append("] ");
        }

        JsonNode err = st.path("error");
        String errorMsg = null;
        if (err.isObject()) {
            errorMsg = err.path("message").asText(null);
        } else if (err.isTextual()) {
            errorMsg = err.asText();
        }
        if (errorMsg != null && !errorMsg.isBlank()) {
            sb.append(errorMsg);
            return sb.toString();
        }

        JsonNode logs = st.path("logs");
        if (logs.isArray() && logs.size() > 0) {
            for (JsonNode l : logs) {
                if (sb.length() > 0 && sb.charAt(sb.length() - 1) != ' ') sb.append(" | ");
                sb.append(l.asText(""));
                if (sb.length() >= LOG_MAX_LEN) break;
            }
        }
        return sb.toString();
    }

    private String extractImageUrl(JsonNode st) {
        JsonNode artifacts = st.path("artifacts");
        if (!artifacts.isArray()) return "";
        // S3 업로드 후 worker 가 artifact 별로 s3Url 을 주입 (s3Artifacts.js#uploadScenarioFile).
        // path 는 로컬 경로(outputs/...)이므로 s3Url 우선.
        for (JsonNode a : artifacts) {
            if ("screenshot".equalsIgnoreCase(a.path("type").asText(""))) {
                String url = firstNonBlank(
                        a.path("s3Url").asText(null),
                        a.path("url").asText(null),
                        a.path("path").asText(null));
                if (url != null) return url;
            }
        }
        return "";
    }

    private String buildSummaryText(ExecuteResultMessage msg) {
        if (msg == null) return "";
        ExecuteResultMessage.ExecuteSummary s = msg.getSummary();
        if (s == null) return msg.getStatus() != null ? msg.getStatus() : "";
        return String.format("total=%d, passed=%d, partial=%d, failed=%d",
                nullSafe(s.getTotalScenarios()),
                nullSafe(s.getPassed()),
                nullSafe(s.getPartial()),
                nullSafe(s.getFailed()));
    }

    private int nullSafe(Integer v) { return v == null ? 0 : v; }

    private ReportMetrics resolveReportMetrics(ExecuteResultMessage msg, JsonNode suiteReport) {
        JsonNode suiteSummary = suiteReport != null ? suiteReport.path("summary") : null;
        if (suiteSummary != null && suiteSummary.isObject()) {
            return new ReportMetrics(
                    nonNegativeInt(suiteSummary.path("totalScenarios").asLong(0L)),
                    nonNegativeInt(suiteSummary.path("passed").asLong(0L)),
                    nonNegativeInt(suiteSummary.path("partial").asLong(0L)),
                    nonNegativeInt(suiteSummary.path("failed").asLong(0L)),
                    nonNegativeInt(suiteSummary.path("skipped").asLong(0L)),
                    nonNegativeInt(suiteSummary.path("blocked").asLong(0L)),
                    toIntegerDuration(suiteReport.path("durationMs").asLong(-1L))
            );
        }

        ExecuteResultMessage.ExecuteSummary summary = msg != null ? msg.getSummary() : null;
        Integer duration = resolveFallbackMessageDuration(msg);
        return new ReportMetrics(
                summary != null ? nullSafe(summary.getTotalScenarios()) : 0,
                summary != null ? nullSafe(summary.getPassed()) : 0,
                summary != null ? nullSafe(summary.getPartial()) : 0,
                summary != null ? nullSafe(summary.getFailed()) : 0,
                0,
                0,
                duration
        );
    }

    private Integer resolveFallbackMessageDuration(ExecuteResultMessage msg) {
        if (msg == null || msg.getDurationMs() == null) {
            return null;
        }
        String status = msg.getStatus();
        if (!"PASSED".equalsIgnoreCase(status) && !"PARTIAL".equalsIgnoreCase(status)) {
            return null;
        }
        return toIntegerDuration(msg.getDurationMs());
    }

    private Integer toIntegerDuration(long durationMs) {
        if (durationMs < 0 || durationMs > Integer.MAX_VALUE) {
            return null;
        }
        return (int) durationMs;
    }

    private int nonNegativeInt(long value) {
        if (value < 0) {
            return 0;
        }
        if (value > Integer.MAX_VALUE) {
            return Integer.MAX_VALUE;
        }
        return (int) value;
    }

    private Integer nonNegativeIntegerOrNull(long value) {
        if (value < 0 || value > Integer.MAX_VALUE) {
            return null;
        }
        return (int) value;
    }

    private Long nonNegativeLongOrNull(long value) {
        return value < 0 ? null : value;
    }

    private String jsonOrNull(JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) {
            return null;
        }
        return node.toString();
    }

    private record ReportMetrics(
            int totalScenarios,
            int passed,
            int partial,
            int failed,
            int skipped,
            int blocked,
            Integer duration) {
    }

    private static String firstNonBlank(String... values) {
        for (String v : values) if (v != null && !v.isBlank()) return v;
        return null;
    }

    private static String truncate(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, max);
    }
}
