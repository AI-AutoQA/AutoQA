package com.autoqa.backend.domain.qa.service;

import java.util.List;
import java.util.stream.Collectors;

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
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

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

    // ─── Reports ────────────────────────────────────────────

    public List<ReportListResponse> listReports() {
        return reportRepository.findAll().stream()
                .map(this::toReportListResponse)
                .collect(Collectors.toList());
    }

    public ReportDetailResponse getReport(String reportId) {
        QaReport report = getReportOrThrow(reportId);
        List<QaPage> pages = pageRepository.findByReportId(reportId);
        List<PageItem> pageItems = pages.stream()
                .map(this::toPageItem)
                .collect(Collectors.toList());

        return ReportDetailResponse.builder()
                .reportId(report.getId())
                .userId(report.getUserId())
                .pageUrl(report.getPageUrl())
                .summary(report.getSummary())
                .totalScenarios(report.getTotalScenarios())
                .successCount(report.getSuccessCount())
                .failCount(report.getFailCount())
                .duration(report.getDuration())
                .testBrowser(report.getTestBrowser())
                .reportJson(report.getReportJson())
                .graph(report.getGraph())
                .pageCount(pages.size())
                .pages(pageItems)
                .createdAt(report.getCreatedAt())
                .build();
    }

    // ─── Pages ──────────────────────────────────────────────

    public PipelineStateResponse getPipelineState(String reportId) {
        return PipelineStateResponse.from(redisStateService.getOrThrow(reportId));
    }

    public List<PageItem> listPagesByReport(String reportId) {
        getReportOrThrow(reportId);
        return pageRepository.findByReportId(reportId).stream()
                .map(this::toPageItem)
                .collect(Collectors.toList());
    }

    // ─── Scenarios ──────────────────────────────────────────

    public List<ScenarioResponse> listScenariosByReport(String reportId) {
        getReportOrThrow(reportId);
        return scenarioRepository.findByPage_Report_IdOrderByPage_IdAscScenarioIndexAsc(reportId).stream()
                .map(this::toScenarioResponse)
                .collect(Collectors.toList());
    }

    public List<ScenarioResponse> listScenariosByPage(Long pageId) {
        QaPage page = pageRepository.findById(pageId)
                .orElseThrow(() -> new EntityNotFoundException("QaPage not found: " + pageId));
        return scenarioRepository.findByPageIdOrderByScenarioIndex(page.getId()).stream()
                .map(this::toScenarioResponse)
                .collect(Collectors.toList());
    }

    public ScenarioResponse getScenario(Long scenarioId) {
        return toScenarioResponse(getScenarioOrThrow(scenarioId));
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
                    .videoUrl(scenario.getVideoUrl())
                    .summary(scenario.getSummary())
                    .status(scenario.getStatus())
                    .successCount(scenario.getSuccessCount())
                    .failCount(scenario.getFailCount())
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

    public List<StepResponse> listStepsByScenario(Long scenarioId) {
        getScenarioOrThrow(scenarioId);
        return stepRepository.findByScenarioIdOrderByStepOrder(scenarioId).stream()
                .map(this::toStepResponse)
                .collect(Collectors.toList());
    }

    public StepResponse getStep(Long stepId) {
        QaStep step = stepRepository.findById(stepId)
                .orElseThrow(() -> new EntityNotFoundException("QaStep not found: " + stepId));
        return toStepResponse(step);
    }

    // ─── Helpers ────────────────────────────────────────────

    private QaReport getReportOrThrow(String reportId) {
        return reportRepository.findById(reportId)
                .orElseThrow(() -> new EntityNotFoundException("QaReport not found: " + reportId));
    }

    private QaScenario getScenarioOrThrow(Long scenarioId) {
        return scenarioRepository.findById(scenarioId)
                .orElseThrow(() -> new EntityNotFoundException("QaScenario not found: " + scenarioId));
    }

    private ReportListResponse toReportListResponse(QaReport r) {
        return ReportListResponse.builder()
                .reportId(r.getId())
                .userId(r.getUserId())
                .pageUrl(r.getPageUrl())
                .summary(r.getSummary())
                .totalScenarios(r.getTotalScenarios())
                .successCount(r.getSuccessCount())
                .failCount(r.getFailCount())
                .duration(r.getDuration())
                .testBrowser(r.getTestBrowser())
                .createdAt(r.getCreatedAt())
                .build();
    }

    private PageItem toPageItem(QaPage p) {
        return PageItem.builder()
                .pageId(p.getId())
                .pageUrl(p.getPageUrl())
                .status(p.getStatus())
                .imageUrl(p.getImageUrl())
                .pageReport(p.getPageReport())
                .build();
    }

    private ScenarioResponse toScenarioResponse(QaScenario s) {
        return ScenarioResponse.builder()
                .scenarioId(s.getId())
                .pageId(s.getPage() != null ? s.getPage().getId() : null)
                .scenarioName(s.getScenarioName())
                .scenarioIndex(s.getScenarioIndex())
                .videoUrl(s.getVideoUrl())
                .summary(s.getSummary())
                .status(s.getStatus())
                .successCount(s.getSuccessCount())
                .failCount(s.getFailCount())
                .createdAt(s.getCreatedAt())
                .build();
    }

    private StepResponse toStepResponse(QaStep s) {
        return StepResponse.builder()
                .stepId(s.getId())
                .scenarioId(s.getScenario().getId())
                .stepName(s.getStepName())
                .stepOrder(s.getStepOrder())
                .actionType(s.getActionType())
                .target(s.getTarget())
                .expectedResult(s.getExpectedResult())
                .status(s.getStatus())
                .log(s.getLog())
                .imageUrl(s.getImageUrl())
                .durationMs(s.getDurationMs())
                .createdAt(s.getCreatedAt())
                .build();
    }
}
