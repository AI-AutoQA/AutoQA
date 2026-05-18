package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * Jira 이슈 발급 요청 body. 모든 필드 optional — qa_report 상태에 따라 동적 검증.
 * <p>
 * base_url / project_key / issue_type 우선순위: request > qa_report 저장값
 * <p>
 * 보고서 첫 발급 시 base_url + project_key 필수 (issue_type 은 미입력 시 Task default).
 * 두 번째 시나리오 발급부터는 qa_report 자동 재사용이라 body 비워서 보내도 됨.
 * <p>
 * Atlassian 계정 (email + api_token) 등록은 별도 endpoint:
 * {@code PUT /api/users/me/jira-settings}. 발급 endpoint 가 미등록 사용자에게 400 응답하면
 * 프론트가 등록 endpoint 호출 후 다시 발급 시도.
 */
@Getter
@Setter
@NoArgsConstructor
public class JiraIssueCreateRequest {

    /** Atlassian workspace URL (예: https://garoo112.atlassian.net). 보고서 첫 발급에만 필수. */
    @JsonProperty("base_url")
    private String baseUrl;

    /** Jira project key (예: "AUTO"). 보고서 첫 발급에만 필수. */
    @JsonProperty("project_key")
    private String projectKey;

    /** Jira issue type (예: "Bug" / "Task" / "10002"). 보고서 첫 발급 시 optional — 미입력 시 Task 자동. */
    @JsonProperty("issue_type")
    private String issueType;
}
