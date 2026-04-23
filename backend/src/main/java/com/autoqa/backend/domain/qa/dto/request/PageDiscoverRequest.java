package com.autoqa.backend.domain.qa.dto.request;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import lombok.Getter;

@Getter
public class PageDiscoverRequest {

    @NotBlank(message = "targetUrl은 필수입니다")
    @Schema(description = "탐색 대상 URL", example = "https://example.com")
    private String targetUrl;
}
