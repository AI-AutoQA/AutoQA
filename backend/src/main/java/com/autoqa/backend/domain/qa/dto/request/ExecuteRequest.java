package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import lombok.Getter;

@Getter
public class ExecuteRequest {

    @NotBlank(message = "report_id는 필수입니다")
    @JsonProperty("report_id")
    @Schema(description = "파이프라인 보고서 ID (UUID)", example = "550e8400-e29b-41d4-a716-446655440000")
    private String reportId;

    @JsonProperty("test_browser")
    @Schema(description = "테스트 브라우저", example = "chromium", defaultValue = "chromium")
    private String testBrowser = "chromium";
}
