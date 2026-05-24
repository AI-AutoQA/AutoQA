package com.autoqa.backend.domain.qa.controller;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.autoqa.backend.common.ApiResponse;
import com.autoqa.backend.domain.qa.demo.DemoQaService;
import com.autoqa.backend.domain.qa.dto.request.AnalyzeRequest;
import com.autoqa.backend.domain.qa.dto.request.CancelRequest;
import com.autoqa.backend.domain.qa.dto.request.ExecuteRequest;
import com.autoqa.backend.domain.qa.dto.request.JiraIssueCreateRequest;
import com.autoqa.backend.domain.qa.dto.request.PageDiscoverRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioAddRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioCreateRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioPreviewCreateRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioPreviewUpdateRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioUpdateRequest;
import com.autoqa.backend.domain.qa.dto.response.AnalyzeResponse;
import com.autoqa.backend.domain.qa.dto.response.ExecuteResponse;
import com.autoqa.backend.domain.qa.dto.response.PageDiscoverResponse;
import com.autoqa.backend.domain.qa.dto.response.PageItem;
import com.autoqa.backend.domain.qa.dto.response.PipelineStateResponse;
import com.autoqa.backend.domain.qa.dto.response.ReportDetailResponse;
import com.autoqa.backend.domain.qa.dto.response.ReportListResponse;
import com.autoqa.backend.domain.qa.dto.response.ScenarioAddResponse;
import com.autoqa.backend.domain.qa.dto.response.ScenarioDeleteResponse;
import com.autoqa.backend.domain.qa.dto.response.ScenarioListResponse;
import com.autoqa.backend.domain.qa.dto.response.ScenarioPreviewResponse;
import com.autoqa.backend.domain.qa.dto.response.ScenarioResponse;
import com.autoqa.backend.domain.qa.dto.response.StepResponse;
import com.autoqa.backend.domain.qa.service.QaAnalyzeService;
import com.autoqa.backend.domain.qa.service.QaCancelService;
import com.autoqa.backend.domain.qa.service.QaExecuteService;
import com.autoqa.backend.domain.qa.service.QaPageAnalysisService;
import com.autoqa.backend.domain.qa.service.QaQueryService;
import com.autoqa.backend.domain.qa.service.QaScenarioDeleteService;
import com.autoqa.backend.domain.qa.service.QaScenarioEditService;
import com.autoqa.backend.domain.qa.service.QaScenarioQueryService;
import com.autoqa.backend.domain.qa.service.QaScenarioPromptService;
import com.autoqa.backend.domain.qa.service.QaScenarioRecommendationService;
import com.autoqa.backend.domain.qa.service.QaScenarioJiraService;
import com.autoqa.backend.infrastructure.external.jira.JiraClient;
import com.autoqa.backend.domain.qa.validation.QaSuiteValidationService;
import com.autoqa.backend.domain.qa.validation.SuiteValidationResult;
import com.autoqa.backend.domain.auth.security.CustomUserDetails;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.ExampleObject;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@RestController
@RequestMapping("/api/qa")
@RequiredArgsConstructor
@PreAuthorize("isAuthenticated()")
@Tag(name = "QA", description = "QA 파이프라인 API")
public class QaController {
    private final QaPageAnalysisService pageAnalysisService;
    private final QaAnalyzeService analyzeService;
    private final QaExecuteService executeService;
    private final QaQueryService queryService;
    private final QaScenarioEditService scenarioEditService;
    private final QaScenarioPromptService scenarioPromptService;
    private final QaScenarioDeleteService scenarioDeleteService;
    private final QaScenarioQueryService scenarioQueryService;
    private final QaCancelService cancelService;
    private final QaSuiteValidationService suiteValidationService;
    private final QaScenarioRecommendationService recommendationService;
    private final QaScenarioJiraService jiraService;
    private final DemoQaService demoQaService;

    // ─── 0. 파이프라인 시작 (자동 진행) ──────────────────────

    @Operation(summary = "QA 파이프라인 시작",
            description = "단일 호출로 페이지 분석(탐색+요소) → 시나리오 생성까지 자동 진행. "
                    + "WebSocket 으로 단계별 진행 상황 수신. "
                    + "시나리오 생성 완료 후 사용자 검토를 위해 대기 (READY_TO_EXECUTE 상태).")
    @PostMapping("/start")
    public ResponseEntity<ApiResponse<PageDiscoverResponse>> startPipeline(
            @io.swagger.v3.oas.annotations.parameters.RequestBody(
                    content = @Content(
                            mediaType = "application/json",
                            examples = {
                                    @ExampleObject(
                                            name = "main-page-only",
                                            summary = "메인 URL만으로 QA 시작",
                                            value = """
                                                    {
                                                      "page_url": "https://example.com",
                                                      "user_prompt": "회원가입 → 로그인 → 마이페이지 흐름 위주로 만들어줘"
                                                    }
                                                    """),
                                    @ExampleObject(
                                            name = "with-credentials-no-login-url",
                                            summary = "로그인 URL은 모르고 ID/PW만 있는 경우",
                                            value = """
                                                    {
                                                      "page_url": "https://example.com",
                                                      "credentials": {
                                                        "username": "user@example.com",
                                                        "password": "password123"
                                                      },
                                                      "user_prompt": "로그인 후 마이페이지 흐름 위주로 만들어줘"
                                                    }
                                                    """)
                            }))
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Valid @RequestBody PageDiscoverRequest request) {
        boolean hasUserPrompt = request.getUserPrompt() != null && !request.getUserPrompt().isBlank();
        log.info("POST /api/qa/start - pageUrl={}, hasCredentials={}, hasUserPrompt={}, userId={}",
                request.getPageUrl(), request.getCredentials() != null, hasUserPrompt, userDetails.getUserId());
        var demoResponse = demoQaService.startIfFixtureMatches(request.getPageUrl(), userDetails.getUserId());
        if (demoResponse.isPresent()) {
            return ResponseEntity.ok(ApiResponse.ok(demoResponse.get()));
        }
        PageDiscoverResponse result = pageAnalysisService.start(
                request.getPageUrl(), userDetails.getUserId(), request.getCredentials(), request.getUserPrompt());
        return ResponseEntity.ok(ApiResponse.ok(result));
    }

    // ─── 1. 시나리오 생성 (수동 트리거 — 디버깅/테스트용) ────

    @Operation(summary = "시나리오 생성 수동 호출",
            description = "/api/qa/start 자동 흐름과 별개로, 이미 분석이 끝난 reportId 에 대해 "
                    + "brief/summary URL 을 직접 지정해 시나리오 생성을 다시 트리거.")
    @PostMapping("/analyze")
    public ResponseEntity<ApiResponse<AnalyzeResponse>> analyze(
            @Valid @RequestBody AnalyzeRequest request) {
        log.info("POST /api/qa/analyze - reportId={}", request.getReportId());
        AnalyzeResponse result = analyzeService.analyze(
                request.getReportId(), request.getBriefS3Url(), request.getSummaryS3Url());
        return ResponseEntity.ok(ApiResponse.ok(result));
    }

    // ─── 2. QA 실행 ──────────────────────────────────────────

    @Operation(summary = "QA 실행",
            description = "Redis pipeline state 의 analysisS3Url + suiteS3Url 을 Playwright Worker 에 전달. "
                    + "결과는 결과 큐로 수신되어 자동 DB 저장.")
    @PostMapping("/execute")
    public ResponseEntity<ApiResponse<ExecuteResponse>> execute(
            @Valid @RequestBody ExecuteRequest request) {
        log.info("POST /api/qa/execute - reportId={}, browser={}", request.getReportId(), request.getTestBrowser());
        ExecuteResponse result = executeService.execute(request.getReportId(), request.getTestBrowser());
        return ResponseEntity.ok(ApiResponse.ok(result));
    }

    // ─── 2-1. QA 취소 ───────────────────────────────────────

    @Operation(summary = "QA 파이프라인 취소",
            description = "취소 플래그를 SET 하여 result queue 도착 시 다음 단계 트리거를 차단한다. "
                    + "in-flight 외부 워커(AI/Playwright)는 자연 종료될 때까지 그대로 진행. "
                    + "이미 종료된(COMPLETED/FAILED/CANCELLED) 파이프라인은 취소 불가.")
    @PostMapping("/cancel")
    public ResponseEntity<ApiResponse<Void>> cancel(@Valid @RequestBody CancelRequest request) {
        log.info("POST /api/qa/cancel - reportId={}", request.getReportId());
        cancelService.cancel(request.getReportId());
        return ResponseEntity.ok(ApiResponse.ok(null));
    }

    // ─── 3. 보고서 목록 ──────────────────────────────────────

    @Operation(summary = "QA 보고서 목록 조회")
    @GetMapping("/reports")
    public ResponseEntity<ApiResponse<List<ReportListResponse>>> listReports(
            @AuthenticationPrincipal CustomUserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listReports(userDetails.getUserId())));
    }

    @Operation(summary = "QA 보고서 상세 조회")
    @GetMapping("/reports/{reportId}")
    public ResponseEntity<ApiResponse<ReportDetailResponse>> getReport(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.getReport(reportId, userDetails.getUserId())));
    }

    @Operation(summary = "[디버그] 시나리오 suite 유효성 검증 결과 조회",
            description = "Redis 에 저장된 시나리오를 자동 검증 로직(QaSuiteValidationService)으로 검증한 결과를 그대로 반환. "
                    + "상태 변경/재시도 트리거 없음 — 검증 규칙 동작 확인용 임시 엔드포인트. 데모 후 제거 예정.")
    @GetMapping("/reports/{reportId}/validate-debug")
    public ResponseEntity<ApiResponse<DebugValidationResponse>> validateDebug(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        SuiteValidationResult r = suiteValidationService.validate(reportId);
        return ResponseEntity.ok(ApiResponse.ok(DebugValidationResponse.from(r)));
    }

    /** 디버그 응답 — SuiteValidationResult 를 valid 플래그까지 평탄화. */
    public record DebugValidationResponse(boolean valid, List<String> errors, List<String> warnings) {
        public static DebugValidationResponse from(SuiteValidationResult r) {
            return new DebugValidationResponse(r.isValid(), r.getErrors(), r.getWarnings());
        }
    }

    @Operation(summary = "[디버그] suite-report JSON 으로 GMS 추천 미리보기",
            description = "DB 영향 없이 GMS 호출만으로 시나리오별 추천 결과 반환. " +
                    "request body 에 suite-report.json 전체를 그대로 POST. " +
                    "응답: { elapsedMs, count, recommendations: { scenarioId: \"...\" } }. " +
                    "추천 품질·소요시간 테스트용. 데모 후 제거 예정.")
    @PostMapping("/test/recommendation-preview")
    public ResponseEntity<ApiResponse<Map<String, Object>>> previewRecommendation(
            @RequestBody String suiteReportRaw) {
        long start = System.currentTimeMillis();
        Map<String, String> recommendations = recommendationService.previewFromSuiteReportRaw(suiteReportRaw);
        long elapsed = System.currentTimeMillis() - start;
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("elapsedMs", elapsed);
        body.put("count", recommendations.size());
        body.put("recommendations", recommendations);
        return ResponseEntity.ok(ApiResponse.ok(body));
    }

    @Operation(summary = "QA 파이프라인 현재 상태 조회",
            description = "Redis qa:pipeline:{reportId}에 저장된 현재 상태를 조회합니다. "
                    + "WebSocket 구독 전에 지나간 초기 상세 상태를 복구할 때 사용합니다.")
    @GetMapping("/reports/{reportId}/pipeline-state")
    public ResponseEntity<ApiResponse<PipelineStateResponse>> getPipelineState(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "리포트 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.getPipelineState(reportId, userDetails.getUserId())));
    }

    @Operation(summary = "보고서별 페이지 목록 조회")
    @GetMapping("/reports/{reportId}/pages")
    public ResponseEntity<ApiResponse<List<PageItem>>> listPagesByReport(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listPagesByReport(reportId, userDetails.getUserId())));
    }

    @Operation(summary = "보고서별 시나리오 목록 조회")
    @GetMapping("/reports/{reportId}/scenarios")
    public ResponseEntity<ApiResponse<List<ScenarioResponse>>> listScenariosByReport(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listScenariosByReport(reportId, userDetails.getUserId())));
    }

    @Operation(summary = "페이지별 시나리오 목록 조회")
    @GetMapping("/pages/{pageId}/scenarios")
    public ResponseEntity<ApiResponse<List<ScenarioResponse>>> listScenariosByPage(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "페이지 ID") @PathVariable Long pageId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listScenariosByPage(pageId, userDetails.getUserId())));
    }

    @Operation(summary = "시나리오 상세 조회")
    @GetMapping("/scenarios/{scenarioId}")
    public ResponseEntity<ApiResponse<ScenarioResponse>> getScenario(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "시나리오 ID") @PathVariable Long scenarioId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.getScenario(scenarioId, userDetails.getUserId())));
    }

    @Operation(summary = "실패 시나리오 Jira 자동 발급",
            description = "PASSED/SKIPPED 외 시나리오만 발급 가능. " +
                    "미등록 사용자는 먼저 PUT /api/users/me/jira-settings 로 email/api_token 등록 필요 (400 응답 시). " +
                    "보고서 첫 발급 시 body 에 base_url + project_key 필요 (issue_type 생략 시 Task 자동). " +
                    "이미 발급된 보고서가 base_url 등 또 보내면 400. " +
                    "이미 발급된 시나리오는 기존 issue key 반환 (idempotent).")
    @PostMapping("/scenarios/{scenarioId}/jira-issue")
    public ResponseEntity<ApiResponse<JiraClient.CreatedIssue>> createJiraIssueForScenario(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "시나리오 ID") @PathVariable Long scenarioId,
            @RequestBody(required = false) JiraIssueCreateRequest request) {
        String baseUrl = request == null ? null : request.getBaseUrl();
        String projectKey = request == null ? null : request.getProjectKey();
        String issueType = request == null ? null : request.getIssueType();
        JiraClient.CreatedIssue issue = jiraService.issueForScenario(
                scenarioId, userDetails.getUserId(),
                baseUrl, projectKey, issueType);
        return ResponseEntity.ok(ApiResponse.ok(issue));
    }

    @Operation(summary = "Jira 이슈 재발급 (시나리오 단위)",
            description = "이미 발급된 시나리오에 같은 project 설정으로 새 Jira 이슈 생성. " +
                    "주 케이스: Jira UI 에서 이슈가 실수로 삭제된 경우. body 비워서 호출. " +
                    "qa_report 의 base_url/project_key/issue_type 그대로 사용 (변경 X). " +
                    "최대 3회까지 허용 (jira_reissue_count). 이전 Jira 이슈는 Jira 측에 그대로 남음.")
    @PostMapping("/scenarios/{scenarioId}/jira-issue/reissue")
    public ResponseEntity<ApiResponse<QaScenarioJiraService.ReissuedIssue>> reissueJiraIssue(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "시나리오 ID") @PathVariable Long scenarioId) {
        return ResponseEntity.ok(ApiResponse.ok(
                jiraService.reissueForScenario(scenarioId, userDetails.getUserId())));
    }

    @Operation(summary = "보고서 Jira 발급 초기화",
            description = "보고서의 모든 시나리오 jira_issue_key 와 qa_report.jira_* 를 NULL 로 리셋 " +
                    "→ 사용자가 새 project_key 등으로 다시 발급 가능. 주 케이스: 보고서 전체가 잘못된 project 에 발급된 경우. " +
                    "최대 2회까지 허용 (jira_reset_count). Jira 에 만들어진 이슈들은 영향 X (사용자가 직접 close).")
    @DeleteMapping("/reports/{reportId}/jira-issues")
    public ResponseEntity<ApiResponse<QaScenarioJiraService.ResetResult>> resetReportJira(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(
                jiraService.resetReportJira(reportId, userDetails.getUserId())));
    }

    @Operation(summary = "시나리오 수정")
    @PutMapping("/scenarios/{scenarioId}")
    public ResponseEntity<ApiResponse<ScenarioResponse>> updateScenario(
            @Parameter(description = "시나리오 ID") @PathVariable Long scenarioId,
            @RequestBody ScenarioUpdateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.updateScenario(scenarioId, request)));
    }

    @Operation(summary = "시나리오 수동 생성 (보고서에 추가)")
    @PostMapping("/reports/{reportId}/scenarios")
    public ResponseEntity<ApiResponse<ScenarioResponse>> createScenario(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Valid @RequestBody ScenarioCreateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.createScenario(reportId, request)));
    }

    @Operation(summary = "시나리오별 스텝 목록 조회")
    @GetMapping("/scenarios/{scenarioId}/steps")
    public ResponseEntity<ApiResponse<List<StepResponse>>> listStepsByScenario(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "시나리오 ID") @PathVariable Long scenarioId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.listStepsByScenario(scenarioId, userDetails.getUserId())));
    }

    @Operation(summary = "스텝 상세 조회")
    @GetMapping("/steps/{stepId}")
    public ResponseEntity<ApiResponse<StepResponse>> getStep(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Parameter(description = "스텝 ID") @PathVariable Long stepId) {
        return ResponseEntity.ok(ApiResponse.ok(queryService.getStep(stepId, userDetails.getUserId())));
    }

    // ─── 시나리오 검토/편집 (Redis qa:scenarios:{reportId} 직접 조작) ─

    @Operation(summary = "시나리오 검토 — 생성된 시나리오 목록 조회",
            description = "Redis qa:scenarios:{reportId}:scenarios + :meta 두 키를 합쳐 반환. "
                    + "검토 화면에서 사용. DB 저장 전 상태.")
    @GetMapping("/reports/{reportId}/scenarios-preview")
    public ResponseEntity<ApiResponse<ScenarioListResponse>> listScenarioPreview(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId) {
        return ResponseEntity.ok(ApiResponse.ok(scenarioQueryService.getScenarios(reportId)));
    }

    @Operation(summary = "시나리오 추가 (검토 단계, Redis 직접 추가)")
    @PostMapping("/reports/{reportId}/scenarios-preview")
    public ResponseEntity<ApiResponse<ScenarioPreviewResponse>> addScenarioPreview(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Valid @RequestBody ScenarioPreviewCreateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(scenarioEditService.addScenario(reportId, request)));
    }

    @Operation(summary = "GMS 시나리오 추가",
            description = "userPrompt(자연어)를 GMS 에 전달해 시나리오 1건을 만든 뒤, "
                    + "Redis qa:scenarios:{reportId} 에 append 한다. "
                    + "응답은 새로 추가된 시나리오의 scenarioId 와 status.")
    @PostMapping("/reports/{reportId}/scenarios/add")
    public ResponseEntity<ApiResponse<ScenarioAddResponse>> addReportScenario(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Valid @RequestBody ScenarioAddRequest request) {
        log.info("POST /api/qa/reports/{}/scenarios/add - promptLen={}",
                reportId, request.getUserPrompt() == null ? 0 : request.getUserPrompt().length());
        return ResponseEntity.ok(ApiResponse.ok(scenarioPromptService.addScenario(reportId, request)));
    }

    @Operation(summary = "시나리오 수정 (검토 단계)")
    @PutMapping("/reports/{reportId}/scenarios-preview/{scenarioIndex}")
    public ResponseEntity<ApiResponse<ScenarioPreviewResponse>> updateScenarioPreview(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Parameter(description = "시나리오 인덱스") @PathVariable int scenarioIndex,
            @RequestBody ScenarioPreviewUpdateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(scenarioEditService.updateScenario(reportId, scenarioIndex, request)));
    }

    @Operation(summary = "시나리오 삭제 (검토 단계)")
    @DeleteMapping("/reports/{reportId}/scenarios-preview/{scenarioIndex}")
    public ResponseEntity<ApiResponse<ScenarioPreviewResponse>> deleteScenarioPreview(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Parameter(description = "시나리오 인덱스") @PathVariable int scenarioIndex) {
        return ResponseEntity.ok(ApiResponse.ok(scenarioEditService.deleteScenario(reportId, scenarioIndex)));
    }

    @Operation(summary = "시나리오 삭제",
            description = "Redis qa:scenarios:{reportId}:scenarios 에서 해당 시나리오를 제거하고 "
                    + "qa:scenarios:{reportId}:meta.scenario_count 를 갱신한다.")
    @DeleteMapping("/reports/{reportId}/scenarios/{scenarioId}")
    public ResponseEntity<ApiResponse<ScenarioDeleteResponse>> deleteReportScenario(
            @Parameter(description = "보고서 ID (UUID)") @PathVariable String reportId,
            @Parameter(description = "시나리오 ID (예: 4INSURE-2026-001)") @PathVariable String scenarioId) {
        log.info("DELETE /api/qa/reports/{}/scenarios/{}", reportId, scenarioId);
        return ResponseEntity.ok(ApiResponse.ok(scenarioDeleteService.deleteScenario(reportId, scenarioId)));
    }
}

