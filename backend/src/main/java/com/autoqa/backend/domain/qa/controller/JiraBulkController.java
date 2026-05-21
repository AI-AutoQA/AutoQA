package com.autoqa.backend.domain.qa.controller;

import com.autoqa.backend.common.ApiResponse;
import com.autoqa.backend.domain.auth.security.CustomUserDetails;
import com.autoqa.backend.domain.qa.dto.request.JiraBulkCreateRequest;
import com.autoqa.backend.domain.qa.dto.response.JiraBulkAcceptedResponse;
import com.autoqa.backend.domain.qa.dto.response.JiraBulkStatusResponse;
import com.autoqa.backend.domain.qa.entity.QaReport;
import com.autoqa.backend.domain.qa.repository.QaReportRepository;
import com.autoqa.backend.domain.qa.service.QaScenarioJiraBulkService;
import com.autoqa.backend.domain.user.entity.User;
import com.autoqa.backend.domain.user.service.UserJiraSettingsService;
import com.autoqa.backend.infrastructure.redis.JiraBulkJobRedisStore;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

/**
 * Jira 일괄 발급 — 비동기 + WS 진행률.
 * <p>
 * 흐름:
 *   1. POST {@code /api/qa/reports/{reportId}/jira-issues-bulk} → 즉시 jobId 반환
 *   2. 프론트가 WS topic {@code /topic/qa/jira-bulk/{jobId}} 구독
 *   3. 백그라운드 워커가 시나리오마다 이슈 발급 + 진행률 push
 *   4. WS 끊겼을 때 GET {@code /api/qa/jira-bulk-jobs/{jobId}} 로 현재 상태 폴링 가능
 */
@Slf4j
@RestController
@RequestMapping("/api/qa")
@RequiredArgsConstructor
@PreAuthorize("isAuthenticated()")
@Tag(name = "QA - Jira Bulk", description = "실패 시나리오 Jira 일괄 발급")
public class JiraBulkController {

    private final QaReportRepository reportRepository;
    private final QaScenarioJiraBulkService bulkService;
    private final JiraBulkJobRedisStore redisStore;
    private final UserJiraSettingsService userJiraSettingsService;

    @Operation(summary = "보고서 단위 Jira 일괄 발급 (비동기)",
            description = "scenario_ids 명시 시 그 시나리오만, 미명시 시 보고서의 미발급 FAILED/PARTIAL 자동 선택. " +
                    "보고서 첫 발급이면 base_url + project_key 필요 (issue_type 생략 시 Task). " +
                    "같은 보고서에 진행 중인 job 있으면 409. 즉시 jobId 반환 후 백그라운드 처리.")
    @PostMapping("/reports/{reportId}/jira-issues-bulk")
    public ResponseEntity<ApiResponse<JiraBulkAcceptedResponse>> startBulk(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @PathVariable String reportId,
            @RequestBody(required = false) JiraBulkCreateRequest request) {

        Long userId = userDetails.getUserId();
        QaReport report = reportRepository.findById(reportId)
                .orElseThrow(() -> new EntityNotFoundException("QaReport not found: " + reportId));
        if (!userId.equals(report.getUserId())) {
            throw new AccessDeniedException("not the owner of QaReport " + reportId);
        }

        // 사전 검증 — 단건 endpoint 와 동일 기준. 워커가 시나리오마다 같은 에러 토하는 거 막기.
        User user = userJiraSettingsService.getUser(userId);
        if (!userJiraSettingsService.isRegistered(user)) {
            throw new IllegalArgumentException(
                    "Jira 연동 필요. PUT /api/users/me/jira-settings 로 email/api_token 먼저 등록하세요.");
        }
        String baseUrlFromBody = request == null ? null : request.getBaseUrl();
        String projectKeyFromBody = request == null ? null : request.getProjectKey();
        String issueTypeFromBody = request == null ? null : request.getIssueType();
        boolean reportAlreadyIssued = report.getJiraBaseUrl() != null && !report.getJiraBaseUrl().isBlank();
        boolean bodyHasReportFields = !isBlank(baseUrlFromBody)
                || !isBlank(projectKeyFromBody) || !isBlank(issueTypeFromBody);
        if (!reportAlreadyIssued && !bodyHasReportFields) {
            throw new IllegalArgumentException(
                    "첫 발급 시 base_url / project_key 필요합니다. (issue_type 생략 시 Task 자동 적용)");
        }
        if (!reportAlreadyIssued && (isBlank(baseUrlFromBody) || isBlank(projectKeyFromBody))) {
            throw new IllegalArgumentException(
                    "첫 발급 시 base_url / project_key 필요합니다. (issue_type 생략 시 Task 자동 적용)");
        }
        if (reportAlreadyIssued && bodyHasReportFields) {
            throw new IllegalArgumentException(
                    "이미 발급된 보고서입니다. body 에서 base_url / project_key / issue_type 을 제거하세요.");
        }

        List<Long> scenarioIds;
        if (request != null && request.getScenarioIds() != null && !request.getScenarioIds().isEmpty()) {
            scenarioIds = request.getScenarioIds();
        } else {
            scenarioIds = bulkService.findAutoFailedScenarioIds(reportId);
        }
        if (scenarioIds.isEmpty()) {
            throw new IllegalArgumentException("발급 대상 시나리오가 없습니다 (모두 PASSED 이거나 이미 발급됨).");
        }

        String jobId = UUID.randomUUID().toString();
        if (!redisStore.tryAcquireReportLock(reportId, jobId)) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                    .body(ApiResponse.error("이미 진행 중인 일괄 발급이 있습니다."));
        }

        redisStore.initJob(jobId, scenarioIds.size());

        String baseUrl = request == null ? null : request.getBaseUrl();
        String projectKey = request == null ? null : request.getProjectKey();
        String issueType = request == null ? null : request.getIssueType();

        bulkService.runBulk(jobId, reportId, userId, scenarioIds, baseUrl, projectKey, issueType);

        log.info("Jira bulk job started: jobId={}, reportId={}, total={}", jobId, reportId, scenarioIds.size());

        return ResponseEntity.accepted().body(ApiResponse.ok(
                JiraBulkAcceptedResponse.builder()
                        .jobId(jobId)
                        .total(scenarioIds.size())
                        .wsTopic("/topic/qa/jira-bulk/" + jobId)
                        .statusUrl("/api/qa/jira-bulk-jobs/" + jobId)
                        .build()));
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }

    @Operation(summary = "일괄 발급 job 상태 조회 (WS fallback / 폴링용)",
            description = "WS 끊겼을 때 또는 페이지 재진입 시 현재 진행 상태 조회. TTL 1시간 지나면 404.")
    @GetMapping("/jira-bulk-jobs/{jobId}")
    public ResponseEntity<ApiResponse<JiraBulkStatusResponse>> getStatus(@PathVariable String jobId) {
        JiraBulkStatusResponse status = redisStore.get(jobId);
        if (status == null) {
            throw new EntityNotFoundException("Jira bulk job not found or expired: " + jobId);
        }
        return ResponseEntity.ok(ApiResponse.ok(status));
    }
}
