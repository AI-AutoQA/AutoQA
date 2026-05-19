package com.autoqa.backend.domain.qa.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "qa_report")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class QaReport {

    @Id
    @Column(name = "report_id", length = 36)
    private String id;

    @Column(name = "user_id", nullable = false)
    private Long userId;

    @Column(columnDefinition = "TEXT", nullable = false)
    private String summary;

    @Column(length = 30)
    private String status;

    @Column(name = "suite_name", length = 255)
    private String suiteName;

    @Column(name = "total_scenarios", nullable = false)
    private Integer totalScenarios;

    @Column(name = "success_count", nullable = false)
    private Integer successCount;

    @Column(name = "fail_count")
    private Integer failCount;

    @Column(name = "partial_count")
    private Integer partialCount;

    @Column(name = "skipped_count")
    private Integer skippedCount;

    @Column(name = "blocked_count")
    private Integer blockedCount;

    @Column
    private Integer duration;

    @Column(name = "health_score")
    private Integer healthScore;

    @Column(name = "pass_rate")
    private Integer passRate;

    @Column(name = "test_browser", length = 255)
    private String testBrowser;

    @Column(name = "page_url", length = 255, nullable = false)
    private String pageUrl;

    @Column(name = "report_json", columnDefinition = "json")
    private String reportJson;

    @Column(name = "metrics_json", columnDefinition = "json")
    private String metricsJson;

    @Column(columnDefinition = "json")
    private String graph;

    /**
     * 이 보고서가 발급될 Atlassian workspace URL (예: https://garoo112.atlassian.net).
     * 첫 발급 시 request 로 받아 저장 → 같은 보고서의 다음 시나리오는 자동 사용.
     */
    @Column(name = "jira_base_url", length = 255)
    private String jiraBaseUrl;

    /**
     * 이 보고서에 연결된 Jira project key (예: "AUTO"). 첫 Jira 발급 시 저장됨.
     * 이후 시나리오 발급은 자동으로 이 값 사용 — 매번 project key 보낼 필요 없음.
     */
    @Column(name = "jira_project_key", length = 50)
    private String jiraProjectKey;

    /** 이 보고서에 연결된 Jira issue type (예: "Bug"). 첫 발급 시 저장. */
    @Column(name = "jira_issue_type", length = 50)
    private String jiraIssueType;

    /**
     * 보고서 Jira 발급 초기화 횟수. reset endpoint 호출 시 +1. 최대 2회까지 허용.
     * 즉 보고서당 발급 총 시도 가능 횟수 = 1(첫 발급) + 2(reset 후 재발급) = 3회.
     */
    @Column(name = "jira_reset_count", columnDefinition = "INT NOT NULL DEFAULT 0")
    @Builder.Default
    private Integer jiraResetCount = 0;

    public void setJiraBaseUrl(String jiraBaseUrl) {
        this.jiraBaseUrl = jiraBaseUrl;
    }

    public void setJiraProjectKey(String jiraProjectKey) {
        this.jiraProjectKey = jiraProjectKey;
    }

    public void setJiraIssueType(String jiraIssueType) {
        this.jiraIssueType = jiraIssueType;
    }

    public void incrementJiraResetCount() {
        this.jiraResetCount = (this.jiraResetCount == null ? 0 : this.jiraResetCount) + 1;
    }

    public void clearJiraSettings() {
        this.jiraBaseUrl = null;
        this.jiraProjectKey = null;
        this.jiraIssueType = null;
    }

    @CreationTimestamp
    @Column(name = "created_at", updatable = false, nullable = false)
    private LocalDateTime createdAt;
}
