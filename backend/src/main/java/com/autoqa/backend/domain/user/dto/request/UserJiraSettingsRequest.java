package com.autoqa.backend.domain.user.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * 사용자 Atlassian 계정 정보 wrapper. 발급 endpoint 가 첫 등록 시 사용.
 * 별도 등록 endpoint 는 없음 — 발급 endpoint 의 일부로만 받음.
 */
@Getter
@Setter
@NoArgsConstructor
public class UserJiraSettingsRequest {

    /** Atlassian 계정 email. */
    private String email;

    /** Jira API token. Atlassian id 페이지에서 발급. 서버는 Secrets Manager 저장 후 즉시 폐기. */
    @JsonProperty("api_token")
    private String apiToken;

    public UserJiraSettingsRequest(String email, String apiToken) {
        this.email = email;
        this.apiToken = apiToken;
    }
}
