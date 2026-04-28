package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import lombok.Getter;

@Getter
public class AnalyzeRequest {

    @NotBlank(message = "report_id는 필수입니다")
    @JsonProperty("report_id")
    @Schema(description = "파이프라인 보고서 ID (UUID)", example = "550e8400-e29b-41d4-a716-446655440000")
    private String reportId;

    @NotBlank(message = "brief_s3_url은 필수입니다")
    @JsonProperty("brief_s3_url")
    @Schema(description = "페이지 분석 단계가 만든 brief.json S3 URL")
    private String briefS3Url;

    @NotBlank(message = "summary_s3_url은 필수입니다")
    @JsonProperty("summary_s3_url")
    @Schema(description = "페이지 분석 단계가 만든 summary.json S3 URL")
    private String summaryS3Url;
}
