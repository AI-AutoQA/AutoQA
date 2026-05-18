package com.autoqa.backend.domain.user.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.constraints.NotBlank;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * 본인 Atlassian 계정 (email + api_token) 등록 요청.
 * api_token 은 AWS Secrets Manager 저장 → 응답엔 절대 노출 X.
 */
@Getter
@Setter
@NoArgsConstructor
public class UserJiraSettingsRequest {

    /** Atlassian 계정 email. */
    @NotBlank
    private String email;

    /** Jira API token. Atlassian id 페이지에서 발급. 서버는 Secrets Manager 저장 후 즉시 폐기. */
    @NotBlank
    @JsonProperty("api_token")
    private String apiToken;

    public UserJiraSettingsRequest(String email, String apiToken) {
        this.email = email;
        this.apiToken = apiToken;
    }
}
