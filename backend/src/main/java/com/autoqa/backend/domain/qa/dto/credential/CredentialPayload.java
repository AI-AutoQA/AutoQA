package com.autoqa.backend.domain.qa.dto.credential;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
@Schema(description = "로그인이 필요한 사이트에 사용하는 선택 인증 정보")
public class CredentialPayload {

    @NotBlank
    @Schema(description = "로그인 ID / 이메일", example = "user@example.com")
    private String username;

    @NotBlank
    @Schema(description = "로그인 비밀번호", example = "password123")
    private String password;

    @Schema(
            description = "선택 힌트. 사용자가 알고 있는 경우에만 넣는 로그인 페이지 URL. 생략하면 워커가 page_url에서 로그인 진입점을 자동 탐지해야 함.",
            example = "https://example.com/login",
            requiredMode = Schema.RequiredMode.NOT_REQUIRED)
    private String loginUrl;
}
