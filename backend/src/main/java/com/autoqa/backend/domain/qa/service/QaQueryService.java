package com.autoqa.backend.domain.qa.service;

import java.util.List;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.autoqa.backend.domain.qa.dto.request.ScenarioCreateRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioUpdateRequest;
import com.autoqa.backend.domain.qa.dto.response.PageItem;
import com.autoqa.backend.domain.qa.dto.response.ReportDetailResponse;
import com.autoqa.backend.domain.qa.dto.response.ReportListResponse;
import com.autoqa.backend.domain.qa.dto.response.ScenarioResponse;
import com.autoqa.backend.domain.qa.dto.response.StepResponse;
import com.autoqa.backend.domain.qa.entity.QaPage;
import com.autoqa.backend.domain.qa.entity.QaReport;
import com.autoqa.backend.domain.qa.entity.QaScenario;
import com.autoqa.backend.domain.qa.entity.QaStep;
import com.autoqa.backend.domain.qa.enums.ScenarioStatus;
import com.autoqa.backend.domain.qa.repository.QaPageRepository;
import com.autoqa.backend.domain.qa.repository.QaReportRepository;
import com.autoqa.backend.domain.qa.repository.QaScenarioRepository;
import com.autoqa.backend.domain.qa.repository.QaStepRepository;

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

    // ─── Reports ────────────────────────────────────────────

    public List<ReportListResponse> listReports() {
        return reportRepository.findAll().stream()
                .map(r -> ReportListResponse.builder()
                        .reportId(r.getId())
                        .targetUrl(r.getTargetUrl())
                        .discoverStatus(r.getDiscoverStatus())
                        .elementDiscoverStatus(r.getElementDiscoverStatus())
                        .jobId(r.getJobId())
                        .s3Url(r.getS3Url())
                        .createdAt(r.getCreatedAt())
                        .build())
                .collect(Collectors.toList());
    }

    public ReportDetailResponse getReport(String reportId) {
        QaReport report = getReportOrThrow(reportId);
        List<QaPage> pages = pageRepository.findByReportId(reportId);
        List<PageItem> pageItems = pages.stream()
                .map(p -> PageItem.builder().pageId(p.getId()).pageUrl(p.getPageUrl()).build())
                .collect(Collectors.toList());

        return ReportDetailResponse.builder()
                .reportId(report.getId())
                .targetUrl(report.getTargetUrl())
                .discoverStatus(report.getDiscoverStatus())
                .elementDiscoverStatus(report.getElementDiscoverStatus())
                .jobId(report.getJobId())
                .s3Url(report.getS3Url())
                .pageCount(pages.size())
                .pages(pageItems)
                .createdAt(report.getCreatedAt())
                .updatedAt(report.getUpdatedAt())
                .build();
    }

    // ─── Pages ──────────────────────────────────────────────

    public List<PageItem> listPagesByReport(String reportId) {
        getReportOrThrow(reportId);
        return pageRepository.findByReportId(reportId).stream()
                .map(p -> PageItem.builder().pageId(p.getId()).pageUrl(p.getPageUrl()).build())
                .collect(Collectors.toList());
    }

    // ─── Scenarios ──────────────────────────────────────────

    public List<ScenarioResponse> listScenariosByReport(String reportId) {
        getReportOrThrow(reportId);
        return scenarioRepository.findByReportIdOrderByScenarioIndex(reportId).stream()
                .map(this::toScenarioResponse)
                .collect(Collectors.toList());
    }

    public List<ScenarioResponse> listScenariosByPage(Long pageId) {
        QaPage page = pageRepository.findById(pageId)
                .orElseThrow(() -> new EntityNotFoundException("QaPage not found: " + pageId));
        return scenarioRepository.findByReportIdOrderByScenarioIndex(page.getReport().getId()).stream()
                .map(this::toScenarioResponse)
                .collect(Collectors.toList());
    }

    public ScenarioResponse getScenario(Long scenarioId) {
        return toScenarioResponse(getScenarioOrThrow(scenarioId));
    }

    @Transactional
    public ScenarioResponse updateScenario(Long scenarioId, ScenarioUpdateRequest req) {
        QaScenario scenario = getScenarioOrThrow(scenarioId);
        if (req.getScenarioTitle() != null) {
            scenario.updateTitle(req.getScenarioTitle());
        }
        return toScenarioResponse(scenarioRepository.save(scenario));
    }

    @Transactional
    public ScenarioResponse createScenario(String reportId, ScenarioCreateRequest req) {
        QaReport report = getReportOrThrow(reportId);
        QaScenario scenario = QaScenario.builder()
                .report(report)
                .jobId(req.getJobId())
                .scenarioTitle(req.getScenarioTitle())
                .status(ScenarioStatus.PENDING)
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

    private ScenarioResponse toScenarioResponse(QaScenario s) {
        return ScenarioResponse.builder()
                .scenarioId(s.getId())
                .reportId(s.getReport() != null ? s.getReport().getId() : null)
                .jobId(s.getJobId())
                .scenarioTitle(s.getScenarioTitle())
                .scenarioIndex(s.getScenarioIndex())
                .status(s.getStatus())
                .createdAt(s.getCreatedAt())
                .updatedAt(s.getUpdatedAt())
                .build();
    }

    private StepResponse toStepResponse(QaStep s) {
        return StepResponse.builder()
                .stepId(s.getId())
                .scenarioId(s.getScenario().getId())
                .stepOrder(s.getStepOrder())
                .action(s.getAction())
                .target(s.getTarget())
                .expectedResult(s.getExpectedResult())
                .status(s.getStatus())
                .errorMessage(s.getErrorMessage())
                .durationMs(s.getDurationMs())
                .createdAt(s.getCreatedAt())
                .updatedAt(s.getUpdatedAt())
                .build();
    }
}
