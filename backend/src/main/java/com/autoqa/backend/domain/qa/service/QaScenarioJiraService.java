package com.autoqa.backend.domain.qa.service;

import com.autoqa.backend.domain.qa.entity.QaReport;
import com.autoqa.backend.domain.qa.entity.QaScenario;
import com.autoqa.backend.domain.qa.entity.QaStep;
import com.autoqa.backend.domain.qa.repository.QaReportRepository;
import com.autoqa.backend.domain.qa.repository.QaScenarioRepository;
import com.autoqa.backend.domain.qa.repository.QaStepRepository;
import com.autoqa.backend.domain.user.entity.User;
import com.autoqa.backend.domain.user.service.UserJiraSettingsService;
import com.autoqa.backend.infrastructure.aws.S3UrlPresigner;
import com.autoqa.backend.infrastructure.external.jira.JiraClient;

import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import software.amazon.awssdk.core.ResponseBytes;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;

import java.io.InputStream;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;

/**
 * 시나리오 단위로 Jira 이슈 발급.
 * <p>
 * 인증 모델: Atlassian 계정 (email + token) 은 user 단위, workspace base_url 은 보고서 단위.
 * 단계별 흐름: user 등록은 별도 endpoint ({@code PUT /api/users/me/jira-settings}) 로 선등록.
 * 발급 endpoint 는 미등록 사용자에게 400 응답 → 프론트가 등록 후 다시 시도.
 * <p>
 * 흐름:
 *   1. ownership 검증, status PASSED/SKIPPED 거부
 *   2. users.jira_* 미등록 → 400 "Jira 연동 필요"
 *   3. qa_report.jira_* 비어있고 body 에 base_url/project_key 없음 → 400
 *      qa_report.jira_* 채워졌고 body 에 base_url/project_key/issue_type 있음 → 400 (이미 발급된 보고서)
 *      qa_report.jira_* 비어있고 base_url + project_key 있음 → qa_report 저장 (issue_type 미입력 시 Task default)
 *   4. 이미 jiraIssueKey 있으면 그 키 반환 (idempotent)
 *   5. createmeta → issue_type id 매핑 → JiraClient.createIssue
 *   6. 실패 step 스크린샷을 attachment 로 업로드 (best-effort)
 */
@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class QaScenarioJiraService {

    /** 한 시나리오당 최대 첨부 개수 — Jira 무료 plan 의 첨부 합계 제한 회피용. */
    private static final int MAX_ATTACHMENTS = 5;
    /** 첨부 파일 단일 사이즈 상한 (10MB) — Jira Cloud 기본 limit. */
    private static final long MAX_ATTACHMENT_SIZE = 10L * 1024 * 1024;

    private final QaScenarioRepository scenarioRepository;
    private final QaStepRepository stepRepository;
    private final QaReportRepository reportRepository;
    private final JiraClient jiraClient;
    private final UserJiraSettingsService userJiraSettingsService;
    private final S3UrlPresigner s3UrlPresigner;
    private final S3Client s3Client;

    @Transactional
    public JiraClient.CreatedIssue issueForScenario(Long scenarioId, Long ownerUserId,
                                                    String baseUrlFromBody,
                                                    String projectKeyFromBody,
                                                    String issueTypeFromBody) {
        QaScenario scenario = scenarioRepository.findById(scenarioId)
                .orElseThrow(() -> new EntityNotFoundException("QaScenario not found: " + scenarioId));

        QaReport report = scenario.getPage().getReport();

        // ownership
        Long resourceUserId = report.getUserId();
        if (ownerUserId == null || resourceUserId == null || !resourceUserId.equals(ownerUserId)) {
            throw new AccessDeniedException("not the owner of QaScenario " + scenarioId);
        }

        // status — PASSED/SKIPPED 만 거부
        String status = scenario.getStatus() == null ? "" : scenario.getStatus().toUpperCase();
        if ("PASSED".equals(status) || "SKIPPED".equals(status)) {
            throw new IllegalArgumentException(
                    "Jira 발급은 통과/스킵 시나리오에는 불가합니다 (현재 status=" + status + ")");
        }

        // Jira 연동 (users.jira_email / jira_secret_ref) — 미등록이면 등록 endpoint 로 유도
        User user = userJiraSettingsService.getUser(ownerUserId);
        if (!userJiraSettingsService.isRegistered(user)) {
            throw new IllegalArgumentException(
                    "Jira 연동 필요. PUT /api/users/me/jira-settings 로 email/api_token 먼저 등록하세요.");
        }

        // 보고서 발급 정보 (qa_report.jira_*) 처리
        boolean reportAlreadyIssued = !isBlank(report.getJiraBaseUrl());
        boolean bodyHasReportFields = !isBlank(baseUrlFromBody)
                || !isBlank(projectKeyFromBody) || !isBlank(issueTypeFromBody);

        if (!reportAlreadyIssued && !bodyHasReportFields) {
            throw new IllegalArgumentException(
                    "첫 발급 시 base_url / project_key 필요합니다. (issue_type 생략 시 Task 자동 적용)");
        }
        if (reportAlreadyIssued && bodyHasReportFields) {
            throw new IllegalArgumentException(
                    "이미 발급된 보고서입니다. 같은 설정으로 자동 재사용되니 body 에서 " +
                    "base_url / project_key / issue_type 을 제거하세요.");
        }
        String effectiveBaseUrl;
        String effectiveProjectKey;
        String effectiveIssueType;
        if (!reportAlreadyIssued) {
            if (isBlank(baseUrlFromBody) || isBlank(projectKeyFromBody)) {
                throw new IllegalArgumentException(
                        "첫 발급 시 base_url / project_key 필요합니다.");
            }
            effectiveBaseUrl = baseUrlFromBody;
            effectiveProjectKey = projectKeyFromBody;
            // issue_type 생략 시 Task 자동 적용 — 대부분 Jira project 가 Task 기본 포함
            effectiveIssueType = isBlank(issueTypeFromBody) ? "Task" : issueTypeFromBody;
        } else {
            effectiveBaseUrl = report.getJiraBaseUrl();
            effectiveProjectKey = report.getJiraProjectKey();
            effectiveIssueType = report.getJiraIssueType();
        }

        // idempotent — 이미 발급된 케이스
        String existing = scenario.getJiraIssueKey();
        if (existing != null && !existing.isBlank()) {
            log.info("Jira issue already exists: scenarioId={}, key={}", scenarioId, existing);
            return new JiraClient.CreatedIssue(existing, null,
                    jiraClient.issueUrl(effectiveBaseUrl, existing));
        }

        String apiToken = userJiraSettingsService.getApiToken(user);
        JiraClient.JiraAuth auth = new JiraClient.JiraAuth(
                effectiveBaseUrl, user.getJiraEmail(), apiToken);

        // issueType 이름(예: "Bug" / "작업") 입력 시 createmeta 로 id 매핑
        String resolvedIssueType = jiraClient.resolveIssueTypeId(auth, effectiveProjectKey, effectiveIssueType);

        List<QaStep> steps = stepRepository.findByScenarioIdOrderByStepOrder(scenarioId);

        String summary = buildSummary(scenario);
        String description = buildDescription(scenario, steps);
        JiraClient.CreatedIssue created = jiraClient.createIssue(
                auth, effectiveProjectKey, resolvedIssueType, summary, description);

        scenario.setJiraIssueKey(created.key());

        // 보고서 첫 발급이면 base_url/project_key/issue_type 저장
        if (!reportAlreadyIssued) {
            report.setJiraBaseUrl(effectiveBaseUrl);
            report.setJiraProjectKey(effectiveProjectKey);
            report.setJiraIssueType(effectiveIssueType);
        }

        uploadFailedStepScreenshots(auth, created.key(), steps);

        log.info("Jira issue saved: scenarioId={}, key={}, reportId={}",
                scenarioId, created.key(), report.getId());
        return created;
    }

    /** 시나리오당 reissue 최대 횟수. */
    public static final int MAX_REISSUE_COUNT = 3;
    /** 보고서당 reset 최대 횟수. */
    public static final int MAX_RESET_COUNT = 2;

    /**
     * 시나리오 단위 Jira 이슈 재발급. 같은 qa_report 설정 그대로 새 키 발급.
     * <p>
     * 정책:
     *   - qa_report.jira_* 변경 X (같은 project 에 새 이슈)
     *   - 같은 보고서의 다른 시나리오 영향 X
     *   - 이전 Jira 이슈는 Jira 측에 남음 (사용자가 직접 close)
     *   - max {@value #MAX_REISSUE_COUNT} 회까지 허용
     * <p>
     * 케이스: Jira UI 에서 이슈 삭제됨 / 발급된 키가 무효화된 경우.
     */
    @Transactional
    public ReissuedIssue reissueForScenario(Long scenarioId, Long ownerUserId) {
        QaScenario scenario = scenarioRepository.findById(scenarioId)
                .orElseThrow(() -> new EntityNotFoundException("QaScenario not found: " + scenarioId));

        QaReport report = scenario.getPage().getReport();

        // ownership
        Long resourceUserId = report.getUserId();
        if (ownerUserId == null || resourceUserId == null || !resourceUserId.equals(ownerUserId)) {
            throw new AccessDeniedException("not the owner of QaScenario " + scenarioId);
        }

        // user Jira 연동 확인
        User user = userJiraSettingsService.getUser(ownerUserId);
        if (!userJiraSettingsService.isRegistered(user)) {
            throw new IllegalArgumentException(
                    "Jira 연동 필요. PUT /api/users/me/jira-settings 로 email/api_token 먼저 등록하세요.");
        }

        // 사전 조건 검증
        String previousKey = scenario.getJiraIssueKey();
        if (previousKey == null || previousKey.isBlank()) {
            throw new IllegalArgumentException(
                    "재발급은 이미 발급된 시나리오에서만 가능합니다. 단건 발급 endpoint 를 먼저 사용하세요.");
        }
        if (isBlank(report.getJiraBaseUrl()) || isBlank(report.getJiraProjectKey())
                || isBlank(report.getJiraIssueType())) {
            throw new IllegalStateException(
                    "보고서 Jira 설정이 누락됨. 재발급 불가.");
        }
        int currentCount = scenario.getJiraReissueCount() == null ? 0 : scenario.getJiraReissueCount();
        if (currentCount >= MAX_REISSUE_COUNT) {
            throw new IllegalStateException(
                    "재발급 횟수 한도 도달 (max " + MAX_REISSUE_COUNT + "회). 보고서 발급 초기화 후 다시 시도하세요.");
        }

        // Jira API 호출 — 같은 project 설정으로 새 이슈 생성
        String apiToken = userJiraSettingsService.getApiToken(user);
        JiraClient.JiraAuth auth = new JiraClient.JiraAuth(
                report.getJiraBaseUrl(), user.getJiraEmail(), apiToken);
        String resolvedIssueType = jiraClient.resolveIssueTypeId(
                auth, report.getJiraProjectKey(), report.getJiraIssueType());

        List<QaStep> steps = stepRepository.findByScenarioIdOrderByStepOrder(scenarioId);
        String summary = buildSummary(scenario);
        String description = buildDescription(scenario, steps);
        JiraClient.CreatedIssue created = jiraClient.createIssue(
                auth, report.getJiraProjectKey(), resolvedIssueType, summary, description);

        // 새 키로 덮어쓰기 + 카운트 ++
        scenario.setJiraIssueKey(created.key());
        scenario.incrementJiraReissueCount();

        // attachment 재업로드 (Jira 측 이슈가 삭제됐을 수 있으니)
        uploadFailedStepScreenshots(auth, created.key(), steps);

        log.info("Jira issue reissued: scenarioId={}, previous={}, new={}, reissueCount={}",
                scenarioId, previousKey, created.key(), scenario.getJiraReissueCount());

        return new ReissuedIssue(created.key(), created.id(), created.url(),
                previousKey, scenario.getJiraReissueCount());
    }

    /**
     * 보고서 단위 Jira 발급 정보 초기화. 그 보고서의 모든 시나리오 jira_issue_key NULL +
     * jira_reissue_count 0 + qa_report.jira_* NULL. Jira 측 이슈는 영향 X (사용자가 직접 close).
     * <p>
     * max {@value #MAX_RESET_COUNT} 회까지 허용. 즉 보고서당 발급 총 시도 = 1 + N(reset) = 최대 3회.
     * <p>
     * 케이스: 보고서 전체가 잘못된 project_key 로 발급된 경우 한 번에 처리.
     */
    @Transactional
    public ResetResult resetReportJira(String reportId, Long ownerUserId) {
        QaReport report = reportRepository.findById(reportId)
                .orElseThrow(() -> new EntityNotFoundException("QaReport not found: " + reportId));

        // ownership
        if (ownerUserId == null || report.getUserId() == null || !report.getUserId().equals(ownerUserId)) {
            throw new AccessDeniedException("not the owner of QaReport " + reportId);
        }

        int currentCount = report.getJiraResetCount() == null ? 0 : report.getJiraResetCount();
        if (currentCount >= MAX_RESET_COUNT) {
            throw new IllegalStateException(
                    "초기화 횟수 한도 도달 (max " + MAX_RESET_COUNT + "회).");
        }

        List<QaScenario> scenarios = scenarioRepository
                .findByPage_Report_IdOrderByPage_IdAscScenarioIndexAsc(reportId);

        int cleared = 0;
        List<String> clearedKeys = new ArrayList<>();
        for (QaScenario s : scenarios) {
            if (s.getJiraIssueKey() != null && !s.getJiraIssueKey().isBlank()) {
                clearedKeys.add(s.getJiraIssueKey());
                cleared++;
            }
            s.resetJiraIssueState();
        }

        report.clearJiraSettings();
        report.incrementJiraResetCount();

        log.info("Jira reset for report: reportId={}, scenariosCleared={}, resetCount={}, previousKeys={}",
                reportId, cleared, report.getJiraResetCount(), clearedKeys);

        return new ResetResult(reportId, cleared, report.getJiraResetCount(), clearedKeys);
    }

    /** 재발급 결과 DTO — 이전 키 + 새 키 + reissue count. */
    public record ReissuedIssue(String key, String id, String url,
                                String previousKey, int reissueCount) {}

    /** 초기화 결과 DTO — 비워진 시나리오 수 + reset count + 이전 키들 (Jira 에서 직접 close 안내용). */
    public record ResetResult(String reportId, int clearedScenarioCount,
                              int resetCount, List<String> previousKeys) {}

    private String buildSummary(QaScenario s) {
        String name = s.getScenarioName() == null ? "(unnamed scenario)" : s.getScenarioName();
        return "[QA Failed] " + name;
    }

    private String buildDescription(QaScenario s, List<QaStep> steps) {
        StringBuilder sb = new StringBuilder();

        sb.append("h3. 시나리오 기본\n");
        sb.append("- 시나리오: ").append(safe(s.getScenarioName())).append('\n');
        if (s.getExternalScenarioId() != null) {
            sb.append("- External ID: ").append(s.getExternalScenarioId()).append('\n');
        }
        sb.append("- 상태: ").append(safe(s.getStatus())).append('\n');
        if (s.getFailCount() != null) sb.append("- 실패 step: ").append(s.getFailCount()).append("건\n");
        if (s.getPartialCount() != null && s.getPartialCount() > 0) {
            sb.append("- 부분 실패 step: ").append(s.getPartialCount()).append("건\n");
        }
        if (s.getDurationMs() != null) sb.append("- 소요: ").append(s.getDurationMs()).append("ms\n");
        sb.append('\n');

        sb.append("h3. 재현 방법\n");
        if (steps == null || steps.isEmpty()) {
            sb.append("(step 정보 없음)\n");
        } else {
            for (QaStep step : steps) {
                sb.append("# ").append(stepLabel(step));
                String stepStatus = step.getStatus() == null ? "" : step.getStatus().toUpperCase();
                if ("FAILED".equals(stepStatus) || "PARTIAL".equals(stepStatus)) {
                    sb.append(" *(").append(stepStatus).append(")*");
                }
                sb.append('\n');
            }
        }
        sb.append('\n');

        List<QaStep> failedSteps = steps == null ? List.of()
                : steps.stream().filter(QaScenarioJiraService::isFailedOrPartial).toList();
        if (!failedSteps.isEmpty()) {
            sb.append("h3. 실패 step 상세\n");
            for (QaStep step : failedSteps) {
                sb.append("h4. step ").append(step.getStepOrder())
                        .append(": ").append(safe(step.getStepName())).append('\n');
                if (!isBlank(step.getExpectedResult())) {
                    sb.append("- 기대 결과: ").append(step.getExpectedResult()).append('\n');
                }
                if (!isBlank(step.getErrorMessage())) {
                    sb.append("- 에러 메시지: {{").append(oneLine(step.getErrorMessage())).append("}}\n");
                }
                if (!isBlank(step.getErrorCode())) {
                    sb.append("- 에러 코드: ").append(step.getErrorCode()).append('\n');
                }
                if (!isBlank(step.getLog())) {
                    sb.append("- 로그: {{").append(oneLine(step.getLog())).append("}}\n");
                }
                sb.append('\n');
            }
        }

        sb.append("h3. AI 추천 개선안\n");
        if (!isBlank(s.getRecommendation())) {
            sb.append(s.getRecommendation()).append('\n');
        } else {
            sb.append("(미생성)\n");
        }
        sb.append('\n');

        String videoLink = s3UrlPresigner.presignOrPassthrough(s.getVideoUrl());
        if (!isBlank(videoLink)) {
            sb.append("h3. 시나리오 실행 영상\n");
            sb.append("[실행 영상 다운로드|").append(videoLink).append("] (1시간 만료)\n\n");
        }

        sb.append("h3. 보고서 정보\n");
        sb.append("- Scenario ID: ").append(s.getId()).append('\n');
        if (s.getPage() != null && s.getPage().getReport() != null) {
            sb.append("- Report ID: ").append(s.getPage().getReport().getId()).append('\n');
        }
        return sb.toString();
    }

    private void uploadFailedStepScreenshots(JiraClient.JiraAuth auth, String issueKey, List<QaStep> steps) {
        if (steps == null || steps.isEmpty()) return;
        int uploaded = 0;
        for (QaStep step : steps) {
            if (uploaded >= MAX_ATTACHMENTS) break;
            if (!isFailedOrPartial(step)) continue;
            if (isBlank(step.getImageUrl())) continue;

            try {
                byte[] bytes = downloadBytes(step.getImageUrl());
                if (bytes == null || bytes.length == 0) continue;
                if (bytes.length > MAX_ATTACHMENT_SIZE) {
                    log.warn("step 스크린샷이 첨부 제한 초과로 스킵: stepId={}, size={}B",
                            step.getId(), bytes.length);
                    continue;
                }
                String fileName = "step-" + step.getStepOrder() + ".png";
                if (jiraClient.uploadAttachment(auth, issueKey, fileName, bytes)) {
                    uploaded++;
                }
            } catch (Exception e) {
                log.warn("step 스크린샷 다운로드 실패: stepId={}, url={}, msg={}",
                        step.getId(), step.getImageUrl(), e.getMessage());
            }
        }
        log.info("Jira attachment 업로드 완료: issue={}, uploaded={}", issueKey, uploaded);
    }

    private byte[] downloadBytes(String url) throws Exception {
        if (url == null || url.isBlank()) return null;
        if (url.startsWith("s3://")) {
            URI uri = URI.create(url);
            String bucket = uri.getHost();
            String key = uri.getPath();
            if (key != null && key.startsWith("/")) key = key.substring(1);
            if (bucket == null || key == null || key.isBlank()) return null;
            ResponseBytes<GetObjectResponse> resp = s3Client.getObjectAsBytes(
                    GetObjectRequest.builder().bucket(bucket).key(key).build());
            return resp.asByteArray();
        }
        if (url.startsWith("http://") || url.startsWith("https://")) {
            try (InputStream in = URI.create(url).toURL().openStream()) {
                return in.readAllBytes();
            }
        }
        return null;
    }

    private static boolean isFailedOrPartial(QaStep step) {
        if (step == null || step.getStatus() == null) return false;
        String s = step.getStatus().toUpperCase();
        return "FAILED".equals(s) || "PARTIAL".equals(s);
    }

    private String stepLabel(QaStep step) {
        String name = isBlank(step.getStepName()) ? safe(step.getActionType()) : step.getStepName();
        if (!isBlank(step.getTarget())) {
            return name + " — " + step.getTarget();
        }
        return name;
    }

    private String oneLine(String s) {
        if (s == null) return "";
        return s.replaceAll("\\s+", " ").trim();
    }

    private boolean isBlank(String s) {
        return s == null || s.isBlank();
    }

    private String safe(String v) {
        return v == null ? "" : v;
    }
}
