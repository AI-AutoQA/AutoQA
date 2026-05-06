package com.autoqa.backend.domain.qa.dto.credential;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * QA 대상 사이트 로그인 인증정보. /start 요청 본문에 옵션으로 포함된다.
 * Backend 가 Secrets Manager 에 저장 후 reference 만 파이프라인 전체에 전달한다.
 * 평문 값은 절대 SQS / 로그 / DB 에 들어가지 않는다.
 */
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
public class CredentialPayload {

    @NotBlank
    @Schema(description = "로그인 ID / 이메일")
    private String username;

    @NotBlank
    @Schema(description = "로그인 비밀번호")
    private String password;

    @Schema(description = "로그인 페이지 URL (생략 시 워커가 추론)")
    private String loginUrl;
}
