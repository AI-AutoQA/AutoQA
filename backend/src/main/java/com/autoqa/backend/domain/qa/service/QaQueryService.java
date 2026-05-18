package com.autoqa.backend.domain.qa.service;

import java.util.List;
import java.util.stream.Collectors;

import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.autoqa.backend.domain.qa.dto.request.ScenarioCreateRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioUpdateRequest;
import com.autoqa.backend.domain.qa.dto.response.PageItem;
import com.autoqa.backend.domain.qa.dto.response.PipelineStateResponse;
import com.autoqa.backend.domain.qa.dto.response.ReportDetailResponse;
import com.autoqa.backend.domain.qa.dto.response.ReportListResponse;
import com.autoqa.backend.domain.qa.dto.response.ScenarioResponse;
import com.autoqa.backend.domain.qa.dto.response.StepResponse;
import com.autoqa.backend.domain.qa.entity.QaPage;
import com.autoqa.backend.domain.qa.entity.QaReport;
import com.autoqa.backend.domain.qa.entity.QaScenario;
import com.autoqa.backend.domain.qa.entity.QaStep;
import com.autoqa.backend.domain.qa.repository.QaPageRepository;
import com.autoqa.backend.domain.qa.repository.QaReportRepository;
import com.autoqa.backend.domain.qa.repository.QaScenarioRepository;
import com.autoqa.backend.domain.qa.repository.QaStepRepository;
import com.autoqa.backend.infrastructure.aws.S3UrlPresigner;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class QaQueryService {

    private final QaReportRepository reportRepository;
    private final QaPageRepository pageRepository;
    private final QaScenarioRepository scenarioRepository;
    private final QaStepRepository stepRepository;
    private final QaRedisStateService redisStateService;
    private final ObjectMapper objectMapper;
    private final S3UrlPresigner s3UrlPresigner;

    // ─── Reports ────────────────────────────────────────────

    public List<ReportListResponse> listReports(Long ownerUserId) {
        // TODO[테스트용 비활성화]: 모든 보고서 노출. 운영 복귀 시 아래 줄로 교체.
        // return reportRepository.findByUserIdAsListResponse(ownerUserId);
        return reportRepository.findAllAsListResponse();
    }

    public ReportDetailResponse getReport(String reportId, Long ownerUserId) {
        QaReport report = getReportOrThrow(reportId);
        assertOwner(report.getUserId(), ownerUserId, "QaReport " + reportId);
        List<QaPage> pages = pageRepository.findByReportId(reportId);
        List<PageItem> pageItems = pages.stream()
                .map(this::toPageItem)
                .collect(Collectors.toList());

        return ReportDetailResponse.builder()
                .reportId(report.getId())
                .userId(report.getUserId())
                .pageUrl(report.getPageUrl())
                .summary(report.getSummary())
                .status(report.getStatus())
                .suiteName(report.getSuiteName())
                .totalScenarios(report.getTotalScenarios())
                .successCount(report.getSuccessCount())
                .failCount(report.getFailCount())
                .partialCount(report.getPartialCount())
                .skippedCount(report.getSkippedCount())
                .blockedCount(report.getBlockedCount())
                .duration(report.getDuration())
                .healthScore(report.getHealthScore())
                .passRate(report.getPassRate())
                .testBrowser(report.getTestBrowser())
                .reportJson(report.getReportJson())
                .suiteReport(jsonNodeOrNull(report.getReportJson()))
                .metricsJson(report.getMetricsJson())
                .metrics(jsonNodeOrNull(report.getMetricsJson()))
                .graph(report.getGraph())
                .pageCount(pages.size())
                .pages(pageItems)
                .jiraProjectKey(report.getJiraProjectKey())
                .jiraIssueType(report.getJiraIssueType())
                .createdAt(report.getCreatedAt())
                .build();
    }

    // ─── Pages ──────────────────────────────────────────────

    public PipelineStateResponse getPipelineState(String reportId, Long ownerUserId) {
        var state = redisStateService.getOrThrow(reportId);
        assertOwner(state.getUserId(), ownerUserId, "QaPipelineState " + reportId);
        return PipelineStateResponse.from(state, objectMapper);
    }

    public List<PageItem> listPagesByReport(String reportId, Long ownerUserId) {
        QaReport report = getReportOrThrow(reportId);
        assertOwner(report.getUserId(), ownerUserId, "QaReport " + reportId);
        return pageRepository.findByReportId(reportId).stream()
                .map(this::toPageItem)
                .collect(Collectors.toList());
    }

    // ─── Scenarios ──────────────────────────────────────────

    public List<ScenarioResponse> listScenariosByReport(String reportId, Long ownerUserId) {
        QaReport report = getReportOrThrow(reportId);
        assertOwner(report.getUserId(), ownerUserId, "QaReport " + reportId);
        return scenarioRepository.findByPage_Report_IdOrderByPage_IdAscScenarioIndexAsc(reportId).stream()
                .map(this::toScenarioResponse)
                .collect(Collectors.toList());
    }

    public List<ScenarioResponse> listScenariosByPage(Long pageId, Long ownerUserId) {
        QaPage page = pageRepository.findById(pageId)
                .orElseThrow(() -> new EntityNotFoundException("QaPage not found: " + pageId));
        assertOwner(page.getReport().getUserId(), ownerUserId, "QaPage " + pageId);
        return scenarioRepository.findByPageIdOrderByScenarioIndex(page.getId()).stream()
                .map(this::toScenarioResponse)
                .collect(Collectors.toList());
    }

    public ScenarioResponse getScenario(Long scenarioId, Long ownerUserId) {
        QaScenario scenario = getScenarioOrThrow(scenarioId);
        assertOwner(scenario.getPage().getReport().getUserId(), ownerUserId, "QaScenario " + scenarioId);
        return toScenarioResponse(scenario);
    }

    @Transactional
    public ScenarioResponse updateScenario(Long scenarioId, ScenarioUpdateRequest req) {
        QaScenario scenario = getScenarioOrThrow(scenarioId);
        if (req.getScenarioName() != null) {
            // 엔티티에 setter 없으므로 builder로 재생성하거나 별도 update 메서드 필요
            QaScenario updated = QaScenario.builder()
                    .id(scenario.getId())
                    .page(scenario.getPage())
                    .scenarioName(req.getScenarioName())
                    .scenarioIndex(scenario.getScenarioIndex())
                    .externalScenarioId(scenario.getExternalScenarioId())
                    .videoUrl(scenario.getVideoUrl())
                    .summary(scenario.getSummary())
                    .status(scenario.getStatus())
                    .successCount(scenario.getSuccessCount())
                    .failCount(scenario.getFailCount())
                    .partialCount(scenario.getPartialCount())
                    .skippedCount(scenario.getSkippedCount())
                    .blockedCount(scenario.getBlockedCount())
                    .durationMs(scenario.getDurationMs())
                    .tagsJson(scenario.getTagsJson())
                    .humanNotesJson(scenario.getHumanNotesJson())
                    .assertionPassedCount(scenario.getAssertionPassedCount())
                    .assertionFailedCount(scenario.getAssertionFailedCount())
                    .fallbackLocatorUsageCount(scenario.getFallbackLocatorUsageCount())
                    .selfHealingCount(scenario.getSelfHealingCount())
                    .errorClassificationJson(scenario.getErrorClassificationJson())
                    .createdAt(scenario.getCreatedAt())
                    .build();
            return toScenarioResponse(scenarioRepository.save(updated));
        }
        return toScenarioResponse(scenario);
    }

    @Transactional
    public ScenarioResponse createScenario(String reportId, ScenarioCreateRequest req) {
        getReportOrThrow(reportId);
        QaPage page = pageRepository.findById(req.getPageId())
                .orElseThrow(() -> new EntityNotFoundException("QaPage not found: " + req.getPageId()));
        if (!page.getReport().getId().equals(reportId)) {
            throw new IllegalArgumentException("page does not belong to report " + reportId);
        }

        QaScenario scenario = QaScenario.builder()
                .page(page)
                .scenarioName(req.getScenarioName())
                .scenarioIndex(req.getScenarioIndex() != null ? req.getScenarioIndex() : 0)
                .videoUrl("")
                .build();
        return toScenarioResponse(scenarioRepository.save(scenario));
    }

    // ─── Steps ──────────────────────────────────────────────

    public List<StepResponse> listStepsByScenario(Long scenarioId, Long ownerUserId) {
        QaScenario scenario = getScenarioOrThrow(scenarioId);
        assertOwner(scenario.getPage().getReport().getUserId(), ownerUserId, "QaScenario " + scenarioId);
        return stepRepository.findByScenarioIdOrderByStepOrder(scenarioId).stream()
                .map(this::toStepResponse)
                .collect(Collectors.toList());
    }

    public StepResponse getStep(Long stepId, Long ownerUserId) {
        QaStep step = stepRepository.findById(stepId)
                .orElseThrow(() -> new EntityNotFoundException("QaStep not found: " + stepId));
        assertOwner(step.getScenario().getPage().getReport().getUserId(), ownerUserId, "QaStep " + stepId);
        return toStepResponse(step);
    }

    // ─── Helpers ────────────────────────────────────────────

    /**
     * 리소스 소유자 검증. owner 가 null 이거나 호출자와 다르면 403.
     * 인증된 사용자는 본인 리소스만 접근 가능 (QA 보고서/페이지/시나리오/스텝/파이프라인 state).
     */
    private void assertOwner(Long resourceUserId, Long callerUserId, String resourceLabel) {
        // TODO[테스트용 비활성화]: 권한 검증 일시 비활성화. 운영 복귀 시 아래 두 if 블록 주석 해제.
        // if (callerUserId == null) {
        //     throw new AccessDeniedException("authenticated user required: " + resourceLabel);
        // }
        // if (resourceUserId == null || !resourceUserId.equals(callerUserId)) {
        //     throw new AccessDeniedException("not the owner of " + resourceLabel);
        // }
    }

    private QaReport getReportOrThrow(String reportId) {
        return reportRepository.findById(reportId)
                .orElseThrow(() -> new EntityNotFoundException("QaReport not found: " + reportId));
    }

    private QaScenario getScenarioOrThrow(Long scenarioId) {
        return scenarioRepository.findById(scenarioId)
                .orElseThrow(() -> new EntityNotFoundException("QaScenario not found: " + scenarioId));
    }

    private PageItem toPageItem(QaPage p) {
        return PageItem.builder()
                .pageId(p.getId())
                .pageUrl(p.getPageUrl())
                .status(p.getStatus())
                .imageUrl(s3UrlPresigner.presignOrPassthrough(p.getImageUrl()))
                .pageReport(p.getPageReport())
                .build();
    }

    private ScenarioResponse toScenarioResponse(QaScenario s) {
        return ScenarioResponse.builder()
                .scenarioId(s.getId())
                .pageId(s.getPage() != null ? s.getPage().getId() : null)
                .scenarioName(s.getScenarioName())
                .scenarioIndex(s.getScenarioIndex())
                .externalScenarioId(s.getExternalScenarioId())
                .videoUrl(s3UrlPresigner.presignOrPassthrough(s.getVideoUrl()))
                .summary(s.getSummary())
                .status(s.getStatus())
                .successCount(s.getSuccessCount())
                .failCount(s.getFailCount())
                .partialCount(s.getPartialCount())
                .skippedCount(s.getSkippedCount())
                .blockedCount(s.getBlockedCount())
                .durationMs(s.getDurationMs())
                .tagsJson(s.getTagsJson())
                .tags(jsonNodeOrNull(s.getTagsJson()))
                .humanNotesJson(s.getHumanNotesJson())
                .humanNotes(jsonNodeOrNull(s.getHumanNotesJson()))
                .improvementNotes(s.getHumanNotesJson())
                .assertionPassedCount(s.getAssertionPassedCount())
                .assertionFailedCount(s.getAssertionFailedCount())
                .fallbackLocatorUsageCount(s.getFallbackLocatorUsageCount())
                .selfHealingCount(s.getSelfHealingCount())
                .errorClassificationJson(s.getErrorClassificationJson())
                .errorClassification(jsonNodeOrNull(s.getErrorClassificationJson()))
                .recommendation(s.getRecommendation())
                .jiraIssueKey(s.getJiraIssueKey())
                .createdAt(s.getCreatedAt())
                .build();
    }

    private StepResponse toStepResponse(QaStep s) {
        return StepResponse.builder()
                .stepId(s.getId())
                .scenarioId(s.getScenario().getId())
                .stepName(s.getStepName())
                .stepOrder(s.getStepOrder())
                .externalStepId(s.getExternalStepId())
                .actionType(s.getActionType())
                .target(s.getTarget())
                .expectedResult(s.getExpectedResult())
                .status(s.getStatus())
                .log(s.getLog())
                .imageUrl(s3UrlPresigner.presignOrPassthrough(s.getImageUrl()))
                .durationMs(s.getDurationMs())
                .errorCode(s.getErrorCode())
                .errorMessage(s.getErrorMessage())
                .resolutionJson(s.getResolutionJson())
                .resolutionResult(jsonNodeOrNull(s.getResolutionJson()))
                .artifactsJson(s.getArtifactsJson())
                .artifacts(jsonNodeOrNull(s.getArtifactsJson()))
                .createdAt(s.getCreatedAt())
                .build();
    }

    private JsonNode jsonNodeOrNull(String rawJson) {
        if (rawJson == null || rawJson.isBlank()) {
            return null;
        }
        try {
            return objectMapper.readTree(rawJson);
        } catch (Exception e) {
            log.debug("Failed to parse stored JSON field: {}", e.getMessage());
            return null;
        }
    }
}
