package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import lombok.Getter;

@Getter
public class PageDiscoverRequest {

    @NotBlank(message = "page_url은 필수입니다")
    @JsonProperty("page_url")
    @Schema(description = "탐색 대상 URL", example = "https://example.com")
    private String pageUrl;
}
