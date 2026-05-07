package com.autoqa.backend.domain.qa.dto.request;

import com.autoqa.backend.domain.qa.dto.credential.CredentialPayload;
import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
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

    @Size(max = 4000, message = "user_prompt 는 4000자 이하여야 합니다")
    @JsonProperty("user_prompt")
    @Schema(description = "시나리오 생성 시 AI 가 참고할 자연어 요구사항/주의사항 (선택, 비워도 됨). "
            + "Redis qa:user-prompt:{reportId} 에 저장되어 AI 서버가 직접 조회.",
            example = "회원가입 → 로그인 → 마이페이지 흐름 위주로 만들어줘")
    private String userPrompt;
}
