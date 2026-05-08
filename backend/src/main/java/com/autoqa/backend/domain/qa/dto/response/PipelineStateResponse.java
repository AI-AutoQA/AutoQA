package com.autoqa.backend.domain.qa.dto.response;

import java.time.LocalDateTime;

import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
@Schema(description = "QA 파이프라인의 현재 Redis 상태")
public class PipelineStateResponse {

    @JsonProperty("report_id")
    private String reportId;

    @JsonProperty("user_id")
    private Long userId;

    @JsonProperty("page_url")
    private String pageUrl;

    @JsonProperty("brief_s3_url")
    private String briefS3Url;

    @JsonProperty("summary_s3_url")
    private String summaryS3Url;

    @JsonProperty("analysis_s3_url")
    private String analysisS3Url;

    @JsonProperty("suite_s3_url")
    private String suiteS3Url;

    @JsonProperty("result_s3_url")
    private String resultS3Url;

    private String status;

    @JsonProperty("detail_stage")
    private String detailStage;

    @JsonProperty("detail_message")
    private String detailMessage;

    @JsonProperty("detail_source")
    private String detailSource;

    @JsonProperty("detail_order")
    private Integer detailOrder;

    @JsonProperty("failure_reason")
    private String failureReason;

    @JsonProperty("created_at")
    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime createdAt;

    @JsonProperty("detail_updated_at")
    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime detailUpdatedAt;

    public static PipelineStateResponse from(QaPipelineState state) {
        return PipelineStateResponse.builder()
                .reportId(state.getReportId())
                .userId(state.getUserId())
                .pageUrl(state.getPageUrl())
                .briefS3Url(state.getBriefS3Url())
                .summaryS3Url(state.getSummaryS3Url())
                .analysisS3Url(state.getAnalysisS3Url())
                .suiteS3Url(state.getSuiteS3Url())
                .resultS3Url(state.getResultS3Url())
                .status(state.getStatus())
                .detailStage(state.getDetailStage())
                .detailMessage(state.getDetailMessage())
                .detailSource(state.getDetailSource())
                .detailOrder(state.getDetailOrder())
                .failureReason(state.getFailureReason())
                .createdAt(state.getCreatedAt())
                .detailUpdatedAt(state.getDetailUpdatedAt())
                .build();
    }
}
