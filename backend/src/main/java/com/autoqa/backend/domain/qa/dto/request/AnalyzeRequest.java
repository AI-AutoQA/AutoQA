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

    @NotBlank(message = "s3_url은 필수입니다")
    @JsonProperty("s3_url")
    @Schema(description = "요소 탐색 결과가 저장된 S3 URL", example = "s3://qa-analysis/report-xxx/page-element-analysis.json")
    private String s3Url;

    @JsonProperty("job_id")
    @Schema(description = "작업 ID (생략 시 UUID 자동 생성)", example = "my-job-001")
    private String jobId;
}
