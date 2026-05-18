package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * Jira 이슈 발급 요청 body. 모든 필드 optional — users / qa_report 의 저장 상태에 따라 동적으로 검증.
 * <p>
 * email / api_token: users.jira_* 가 비어있을 때만 (= Jira 첫 사용) 필수. 이미 등록되었으면 보내면 400.
 * base_url / project_key / issue_type: qa_report.jira_* 가 비어있을 때만 (= 보고서 첫 발급) 필수.
 * 이미 발급된 보고서면 보내면 400 (같은 설정 자동 재사용).
 */
@Getter
@Setter
@NoArgsConstructor
public class JiraIssueCreateRequest {

    /** Atlassian 계정 email. Jira 첫 사용 시만 필요. */
    private String email;

    /** Atlassian API token. Jira 첫 사용 시만 필요. */
    @JsonProperty("api_token")
    private String apiToken;

    /** Atlassian workspace URL (예: https://garoo112.atlassian.net). 보고서 첫 발급에만 필요. */
    @JsonProperty("base_url")
    private String baseUrl;

    /** Jira project key (예: "AUTO"). 보고서 첫 발급에만 필요. */
    @JsonProperty("project_key")
    private String projectKey;

    /** Jira issue type (예: "Bug" / "Task" / "10002"). 보고서 첫 발급에만 필요. */
    @JsonProperty("issue_type")
    private String issueType;
}
