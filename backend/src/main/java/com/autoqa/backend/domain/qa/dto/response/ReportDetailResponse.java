package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;
import java.util.List;

@Getter
@Builder
public class ReportDetailResponse {

    @JsonProperty("report_id")
    private String reportId;

    @JsonProperty("user_id")
    private Long userId;

    @JsonProperty("page_url")
    private String pageUrl;

    private String summary;

    private String status;

    @JsonProperty("suite_name")
    private String suiteName;

    @JsonProperty("total_scenarios")
    private Integer totalScenarios;

    @JsonProperty("success_count")
    private Integer successCount;

    @JsonProperty("fail_count")
    private Integer failCount;

    @JsonProperty("partial_count")
    private Integer partialCount;

    @JsonProperty("skipped_count")
    private Integer skippedCount;

    @JsonProperty("blocked_count")
    private Integer blockedCount;

    private Integer duration;

    @JsonProperty("health_score")
    private Integer healthScore;

    @JsonProperty("pass_rate")
    private Integer passRate;

    @JsonProperty("test_browser")
    private String testBrowser;

    @JsonProperty("report_json")
    private String reportJson;

    @JsonProperty("suite_report")
    private JsonNode suiteReport;

    @JsonProperty("metrics_json")
    private String metricsJson;

    private JsonNode metrics;

    private String graph;

    @JsonProperty("page_count")
    private int pageCount;

    private List<PageItem> pages;

    /** 이 보고서에 연결된 Jira project key. null 이면 미연결 (첫 발급 시 자동 저장). */
    @JsonProperty("jira_project_key")
    private String jiraProjectKey;

    /** 이 보고서에 연결된 Jira issue type. null 이면 미연결. */
    @JsonProperty("jira_issue_type")
    private String jiraIssueType;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    @JsonProperty("created_at")
    private LocalDateTime createdAt;
}
