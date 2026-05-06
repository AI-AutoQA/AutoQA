package com.autoqa.backend.domain.qa.dto.request;

import com.autoqa.backend.domain.qa.dto.credential.CredentialPayload;
import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import lombok.Getter;

@Getter
public class PageDiscoverRequest {

    @NotBlank(message = "page_url은 필수입니다")
    @JsonProperty("page_url")
    @Schema(description = "탐색 대상 URL", example = "https://example.com")
    private String pageUrl;

    @Valid
    @Schema(description = "로그인 필요 사이트의 인증정보 (선택). 평문은 SM 에 저장되고 ref 만 파이프라인에 전달됨.")
    private CredentialPayload credentials;
}
