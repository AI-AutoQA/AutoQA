package com.autoqa.backend.domain.qa.service;

import com.autoqa.backend.domain.qa.dto.response.JiraBulkEvent;
import com.autoqa.backend.domain.qa.dto.response.JiraBulkStatusResponse;
import com.autoqa.backend.domain.qa.dto.response.JiraBulkStatusResponse.JiraBulkScenarioResult;
import com.autoqa.backend.domain.qa.entity.QaScenario;
import com.autoqa.backend.domain.qa.repository.QaScenarioRepository;
import com.autoqa.backend.infrastructure.external.jira.JiraClient;
import com.autoqa.backend.infrastructure.redis.JiraBulkJobRedisStore;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * 일괄 발급 백그라운드 워커.
 * <p>
 * 시나리오 1개당 {@link QaScenarioJiraService#issueForScenario} 호출 후
 * Redis state 갱신 + STOMP 진행률 push.
 * <p>
 * Atlassian rate limit 대응: 시나리오 사이 {@link #INTER_SCENARIO_SLEEP_MS}ms sleep
 * → 분당 ~40건 페이스 (Free plan 안전권).
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaScenarioJiraBulkService {

    /** 시나리오 사이 sleep — Atlassian rate limit (~50/min) 보호. */
    private static final long INTER_SCENARIO_SLEEP_MS = 1_500L;

    private final QaScenarioRepository scenarioRepository;
    private final QaScenarioJiraService singleService;
    private final JiraBulkJobRedisStore redisStore;
    private final SimpMessagingTemplate messagingTemplate;

    /**
     * 백그라운드 일괄 발급. Controller 가 즉시 응답 후 이 메서드는 별도 스레드에서 진행.
     * <p>
     * 단건 발급의 trans 안에서 일어나는 검증/저장이 그대로 동작하도록 시나리오마다
     * {@code singleService.issueForScenario} 호출 — 각 호출이 자체 transaction.
     */
    @Async("qaTaskExecutor")
    public void runBulk(String jobId,
                        String reportId,
                        Long ownerUserId,
                        List<Long> scenarioIds,
                        String baseUrl,
                        String projectKey,
                        String issueType) {
        try {
            // 첫 성공 이후 qa_report 에 base_url 등 저장돼서 단건 endpoint 가
            // "이미 발급된 보고서" 로 400 거부함 → 첫 성공 시점에 null 로 전환.
            String currentBaseUrl = baseUrl;
            String currentProjectKey = projectKey;
            String currentIssueType = issueType;

            for (int i = 0; i < scenarioIds.size(); i++) {
                Long scenarioId = scenarioIds.get(i);
                JiraBulkScenarioResult result = issueOne(scenarioId, ownerUserId,
                        currentBaseUrl, currentProjectKey, currentIssueType);
                if ("SUCCESS".equals(result.getStatus()) && currentBaseUrl != null) {
                    currentBaseUrl = null;
                    currentProjectKey = null;
                    currentIssueType = null;
                }
                redisStore.recordResult(jobId, result);

                int done = i + 1;
                publishEvent(jobId, JiraBulkEvent.builder()
                        .eventType("SCENARIO_COMPLETED")
                        .scenarioId(scenarioId)
                        .status(result.getStatus())
                        .key(result.getKey())
                        .url(result.getUrl())
                        .error(result.getError())
                        .done(done)
                        .total(scenarioIds.size())
                        .build());

                if (i < scenarioIds.size() - 1) {
                    sleep(INTER_SCENARIO_SLEEP_MS);
                }
            }
            redisStore.markCompleted(jobId);

            JiraBulkStatusResponse finalState = redisStore.get(jobId);
            publishEvent(jobId, JiraBulkEvent.builder()
                    .eventType("SUMMARY")
                    .total(scenarioIds.size())
                    .done(scenarioIds.size())
                    .successCount(finalState == null ? 0 : finalState.getSuccessCount())
                    .skippedCount(finalState == null ? 0 : finalState.getSkippedCount())
                    .failedCount(finalState == null ? 0 : finalState.getFailedCount())
                    .build());

            log.info("Jira bulk job completed: jobId={}, reportId={}, success={}, skipped={}, failed={}",
                    jobId, reportId,
                    finalState == null ? -1 : finalState.getSuccessCount(),
                    finalState == null ? -1 : finalState.getSkippedCount(),
                    finalState == null ? -1 : finalState.getFailedCount());
        } catch (Exception e) {
            log.error("Jira bulk job aborted: jobId={}, reportId={}, msg={}", jobId, reportId, e.getMessage(), e);
        } finally {
            redisStore.releaseReportLock(reportId);
        }
    }

    private JiraBulkScenarioResult issueOne(Long scenarioId, Long ownerUserId,
                                            String baseUrl, String projectKey, String issueType) {
        try {
            JiraClient.CreatedIssue issue = singleService.issueForScenario(
                    scenarioId, ownerUserId, baseUrl, projectKey, issueType);
            // id == null 이면 idempotent (이미 발급된 케이스)
            String status = issue.id() == null ? "SKIPPED" : "SUCCESS";
            return JiraBulkScenarioResult.builder()
                    .scenarioId(scenarioId)
                    .status(status)
                    .key(issue.key())
                    .url(issue.url())
                    .build();
        } catch (Exception e) {
            log.warn("Jira bulk scenario failed: scenarioId={}, msg={}", scenarioId, e.getMessage());
            return JiraBulkScenarioResult.builder()
                    .scenarioId(scenarioId)
                    .status("FAILED")
                    .error(e.getMessage())
                    .build();
        }
    }

    private void publishEvent(String jobId, JiraBulkEvent event) {
        try {
            messagingTemplate.convertAndSend("/topic/qa/jira-bulk/" + jobId, event);
        } catch (Exception e) {
            log.warn("WS publish 실패: jobId={}, msg={}", jobId, e.getMessage());
        }
    }

    private void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /**
     * 보고서에서 자동 일괄 발급 대상 시나리오 ID 목록.
     * 기준: PASSED/SKIPPED 아닌 시나리오 중 step 단위 실패 (fail_count+partial_count>0) 있고 미발급.
     * 단건 endpoint 의 발급 허용 기준 ({@code QaScenarioJiraService}) 과 일관.
     */
    public List<Long> findAutoFailedScenarioIds(String reportId) {
        List<QaScenario> all = scenarioRepository
                .findByPage_Report_IdOrderByPage_IdAscScenarioIndexAsc(reportId);
        return all.stream()
                .filter(s -> {
                    String status = s.getStatus() == null ? "" : s.getStatus().toUpperCase();
                    return !"PASSED".equals(status) && !"SKIPPED".equals(status);
                })
                .filter(s -> {
                    int fail = s.getFailCount() == null ? 0 : s.getFailCount();
                    int partial = s.getPartialCount() == null ? 0 : s.getPartialCount();
                    return fail + partial > 0;
                })
                .filter(s -> s.getJiraIssueKey() == null || s.getJiraIssueKey().isBlank())
                .map(QaScenario::getId)
                .toList();
    }
}
