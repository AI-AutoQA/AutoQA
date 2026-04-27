package com.autoqa.backend.domain.qa.controller;

import java.util.List;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.autoqa.backend.common.ApiResponse;
import com.autoqa.backend.domain.qa.dto.request.AnalyzeRequest;
import com.autoqa.backend.domain.qa.dto.request.ElementDiscoverRequest;
import com.autoqa.backend.domain.qa.dto.request.ExecuteCallbackRequest;
import com.autoqa.backend.domain.qa.dto.request.ExecuteRequest;
import com.autoqa.backend.domain.qa.dto.request.PageDiscoverRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioCreateRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioPreviewCreateRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioPreviewUpdateRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioUpdateRequest;
import com.autoqa.backend.domain.qa.dto.response.AnalyzeResponse;
import com.autoqa.backend.domain.qa.dto.response.ElementDiscoverResponse;
import com.autoqa.backend.domain.qa.dto.response.ExecuteResponse;
import com.autoqa.backend.domain.qa.dto.response.PageDiscoverResponse;
import com.autoqa.backend.domain.qa.dto.response.PageItem;
import com.autoqa.backend.domain.qa.dto.response.ReportDetailResponse;
import com.autoqa.backend.domain.qa.dto.response.ReportListResponse;
import com.autoqa.backend.domain.qa.dto.response.ScenarioPreviewResponse;
import com.autoqa.backend.domain.qa.dto.response.ScenarioResponse;
import com.autoqa.backend.domain.qa.dto.response.StepResponse;
import com.autoqa.backend.domain.qa.service.QaAnalyzeService;
import com.autoqa.backend.domain.qa.service.QaElementDiscoverService;
import com.autoqa.backend.domain.qa.service.QaExecuteService;
import com.autoqa.backend.domain.qa.service.QaPageDiscoverService;
import com.autoqa.backend.domain.qa.service.QaQueryService;
import com.autoqa.backend.domain.qa.service.QaResultCallbackService;
import com.autoqa.backend.domain.qa.service.QaScenarioEditService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@RestController
@RequestMapping("/api/qa")
@RequiredArgsConstructor
@Tag(name = "QA", description = "QA 파이프라인 API")
public class QaController {

    private final QaPageDiscoverService pageDiscoverService;
    private final QaElementDiscoverService elementDiscoverService;
    private final QaAnalyzeService analyzeService;
    private final QaExecuteService executeService;
    private final QaResultCallbackService resultCallbackService;
    private final QaQueryService queryService;
    private final QaScenarioEditService scenarioEditService;

    // ─── 0. 파이프라인 시작 (자동 진행) ──────────────────────

    @Operation(summary = "QA 파이프라인 시작",
            description = "단일 호출로 페이지 탐색 → 요소 탐색 → 시나리오 생성까지 자동 진행. "
                    + "WebSocket으로 단계별 진행 상황 수신. 시나리오 생성 완료 후 사용자 검토를 위해 대기 (READY_TO_EXECUTE 상태).")
    @PostMapping("/start")
    public ResponseEntity<ApiResponse<PageDiscoverResponse>> startPipeline(
            @Valid @RequestBody PageDiscoverRequest request) {
        log.info("POST /api/qa/start - pageUrl={}", request.getPageUrl());
        PageDiscoverResponse result = pageDiscoverService.discover(request.getPageUrl());
        return ResponseEntity.ok(ApiResponse.ok(result));
    }

    // ─── 1. 페이지 탐색 (수동 단계, 디버깅/하위 호환용) ───────

    @Operation(summary = "페이지 탐색 (개별 호출)",
            description = "/api/qa/start와 동일하지만 자동 진행 없이 단일 단계만 트리거. 디버깅/테스트용.")
    @PostMapping("/page/discover")
    public ResponseEntity<ApiResponse<PageDiscoverResponse>> discoverPages(
            @Valid @RequestBody PageDiscoverRequest request) {
        log.info("POST /api/qa/page/discover - pageUrl={}", request.getPageUrl());
        PageDiscoverResponse result = pageDiscoverService.discover(request.getPageUrl());
        return ResponseEntity.ok(ApiResponse.ok(result));
    }

    // ─── 2. 페이지 요소 탐색 ─────────────────────────────────

    @Operation(summary = "페이지 요소 탐색 요청",
            description = "Redis에서 페이지 목록 조회 후 SQS PAGE_ELEMENT_DISCOVER 발행. "
                    + "완료 이벤트는 WebSocket /topic/qa/report/{reportId}/page-element-discover 로 수신.")
    @PostMapping("/page/discover/element")
    public ResponseEntity<ApiResponse<ElementDiscoverResponse>> discoverElements(
            @Valid @RequestBody ElementDiscoverRequest request) {
        log.info("POST /api/qa/page/discover/element - reportId={}", request.getReportId());
        ElementDiscoverResponse result = elementDiscoverService.requestElementDiscover(request.getReportId());
        return ResponseEntity.ok(ApiResponse.ok(result));
    }

    // ─── 3. 시나리오 생성 (analyze) ──────────────────────────

    @Operation(summary = "시나리오 생성",
            description = "s3_url을 시나리오 생성 서버에 전달. 결과는 Redis qa:{job_id}에 저장. Redis 파이프라인 상태에 jobId 기록.")
    @PostMapping("/analyze")
    public ResponseEntity<ApiResponse<AnalyzeResponse>> analyze(
            @Valid @RequestBody AnalyzeRequest request) {
        log.info("POST /api/qa/analyze - reportId={}, s3Url={}", request.getReportId(), request.getS3Url());
        AnalyzeResponse result = analyzeService.analyze(request.getReportId(), request.getS3Url(), request.getJobId());
        return ResponseEntity.ok(ApiResponse.ok(result));
    }

    // ─── 4. QA 실행 ──────────────────────────────────────────

    @Operation(summary = "QA 실행",
            description = "Redis에서 jobId 조회 후 scenario 단위 SQS QA_EXECUTE 발행. "
                    + "Node 실행 서버가 Playwright 실행. 진행 상황은 WebSocket /topic/qa/{job_id}/execute 로 수신.")
    @PostMapping("/execute")
    public ResponseEntity<ApiResponse<ExecuteResponse>> execute(
            @Valid @RequestBody ExecuteRequest request) {
        log.info("POST /api/qa/execute - reportId={}, browser={}", request.getReportId(), request.getTestBrowser());
        ExecuteResponse result = executeService.execute(request.getReportId(), request.getTestBrowser());
        return ResponseEntity.ok(ApiResponse.ok(result));
    }

    // ─── 5. 실행 결과 콜백 (Node → Spring) ───────────────────

    @Operation(summary = "QA 실행 결과 콜백 (Node 서버 전용)",
            description = "Node 실행 서버가 시나리오 실행 완료 후 결과를 전송. "
                    + "Redis 파이프라인 상태를 읽어 QaReport, QaPage, QaScenario, QaStep을 DB에 한 번에 저장.")
    @PostMapping("/execute/callback")
    public ResponseEntity<ApiResponse<Void>> executeCallback(
            @Valid @RequestBody ExecuteCallbackRequest request) {
        log.info("POST /api/qa/execute/callback - reportId={}, jobId={}", request.getReportId(), request.getJobId());
        resultCallbackService.saveExecutionResult(request);
        return ResponseEntity.ok(ApiResponse.ok(null));
    }

    // ─── 6. 보고서 목록 ──────────────────────────────────────

    @Operation(summary = "QA 보고서 목록 조회")
    @GetMapping("/reports")
    public ResponseEntity<ApiResponse<List<ReportListResponse>>> listReports() {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listReports()));
    }

    // ─── 7. 보고서 상세 ──────────────────────────────────────

    @Operation(summary = "QA 보고서 상세 조회")
    @GetMapping("/reports/{reportId}")
    public ResponseEntity<ApiResponse<ReportDetailResponse>> getReport(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.getReport(reportId)));
    }

    // ─── 8. 보고서별 페이지 목록 ─────────────────────────────

    @Operation(summary = "보고서별 페이지 목록 조회")
    @GetMapping("/reports/{reportId}/pages")
    public ResponseEntity<ApiResponse<List<PageItem>>> listPagesByReport(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listPagesByReport(reportId)));
    }

    // ─── 9. 보고서별 시나리오 목록 ───────────────────────────

    @Operation(summary = "보고서별 시나리오 목록 조회")
    @GetMapping("/reports/{reportId}/scenarios")
    public ResponseEntity<ApiResponse<List<ScenarioResponse>>> listScenariosByReport(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listScenariosByReport(reportId)));
    }

    // ─── 10. 페이지별 시나리오 목록 ──────────────────────────

    @Operation(summary = "페이지별 시나리오 목록 조회")
    @GetMapping("/pages/{pageId}/scenarios")
    public ResponseEntity<ApiResponse<List<ScenarioResponse>>> listScenariosByPage(
            @Parameter(description = "페이지 ID") @PathVariable Long pageId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listScenariosByPage(pageId)));
    }

    // ─── 11. 시나리오 상세 ───────────────────────────────────

    @Operation(summary = "시나리오 상세 조회")
    @GetMapping("/scenarios/{scenarioId}")
    public ResponseEntity<ApiResponse<ScenarioResponse>> getScenario(
            @Parameter(description = "시나리오 ID") @PathVariable Long scenarioId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.getScenario(scenarioId)));
    }

    // ─── 12. 시나리오 수정 ───────────────────────────────────

    @Operation(summary = "시나리오 수정")
    @PutMapping("/scenarios/{scenarioId}")
    public ResponseEntity<ApiResponse<ScenarioResponse>> updateScenario(
            @Parameter(description = "시나리오 ID") @PathVariable Long scenarioId,
            @RequestBody ScenarioUpdateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.updateScenario(scenarioId, request)));
    }

    // ─── 13. 보고서에 시나리오 수동 추가 ─────────────────────

    @Operation(summary = "시나리오 수동 생성 (보고서에 추가)")
    @PostMapping("/reports/{reportId}/scenarios")
    public ResponseEntity<ApiResponse<ScenarioResponse>> createScenario(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Valid @RequestBody ScenarioCreateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.createScenario(reportId, request)));
    }

    // ─── 14. 시나리오별 스텝 목록 ────────────────────────────

    @Operation(summary = "시나리오별 스텝 목록 조회")
    @GetMapping("/scenarios/{scenarioId}/steps")
    public ResponseEntity<ApiResponse<List<StepResponse>>> listStepsByScenario(
            @Parameter(description = "시나리오 ID") @PathVariable Long scenarioId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listStepsByScenario(scenarioId)));
    }

    // ─── 15. 스텝 상세 ───────────────────────────────────────

    @Operation(summary = "스텝 상세 조회")
    @GetMapping("/steps/{stepId}")
    public ResponseEntity<ApiResponse<StepResponse>> getStep(
            @Parameter(description = "스텝 ID") @PathVariable Long stepId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.getStep(stepId)));
    }

    // ─── 16. 시나리오 검토/편집 (Redis qa:{jobId} 직접 조작) ─

    @Operation(summary = "시나리오 검토 — 생성된 시나리오 목록 조회",
            description = "Redis qa:{jobId}에 저장된 생성 시나리오 조회. 검토 화면에서 사용. DB 저장 전 상태.")
    @GetMapping("/reports/{reportId}/scenarios-preview")
    public ResponseEntity<ApiResponse<ScenarioPreviewResponse>> listScenarioPreview(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(scenarioEditService.listScenarios(reportId)));
    }

    @Operation(summary = "시나리오 추가 (검토 단계, Redis 직접 추가)",
            description = "Execute 호출 전 새 시나리오를 Redis qa:{jobId}에 추가. scenarioIndex 자동 부여.")
    @PostMapping("/reports/{reportId}/scenarios-preview")
    public ResponseEntity<ApiResponse<ScenarioPreviewResponse>> addScenarioPreview(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Valid @RequestBody ScenarioPreviewCreateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(scenarioEditService.addScenario(reportId, request)));
    }

    @Operation(summary = "시나리오 수정 (검토 단계)",
            description = "Execute 호출 전 시나리오 이름/스텝 수정. scenarioIndex로 식별.")
    @PutMapping("/reports/{reportId}/scenarios-preview/{scenarioIndex}")
    public ResponseEntity<ApiResponse<ScenarioPreviewResponse>> updateScenarioPreview(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Parameter(description = "시나리오 인덱스") @PathVariable int scenarioIndex,
            @RequestBody ScenarioPreviewUpdateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(scenarioEditService.updateScenario(reportId, scenarioIndex, request)));
    }

    @Operation(summary = "시나리오 삭제 (검토 단계)",
            description = "Execute 호출 전 시나리오 제거. scenarioIndex로 식별.")
    @DeleteMapping("/reports/{reportId}/scenarios-preview/{scenarioIndex}")
    public ResponseEntity<ApiResponse<ScenarioPreviewResponse>> deleteScenarioPreview(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Parameter(description = "시나리오 인덱스") @PathVariable int scenarioIndex) {
        return ResponseEntity.ok(ApiResponse.ok(scenarioEditService.deleteScenario(reportId, scenarioIndex)));
    }
}
