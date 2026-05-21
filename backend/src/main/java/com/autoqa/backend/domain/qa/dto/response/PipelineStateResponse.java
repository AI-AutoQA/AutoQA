package com.autoqa.backend.domain.qa.dto.response;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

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

    /** Playwright Worker 의 ANALYSIS_ARTIFACTS_READY 이벤트에서 캐싱한 analysis 정보. JSON object 그대로 노출. */
    @JsonProperty("page_graph")
    private Map<String, Object> pageGraph;

    /** ANALYSIS_PAGE_COMPLETED 이벤트마다 누적된 페이지 리스트 — /analysis 재진입 시 그래프 노드/엣지 복원용. */
    @JsonProperty("analysis_pages")
    private List<Map<String, Object>> analysisPages;

    @JsonProperty("created_at")
    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime createdAt;

    @JsonProperty("detail_updated_at")
    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime detailUpdatedAt;

    public static PipelineStateResponse from(QaPipelineState state, ObjectMapper objectMapper) {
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
                .pageGraph(parseGraph(state.getAnalysisGraph(), objectMapper))
                .analysisPages(state.getAnalysisPages())
                .createdAt(state.getCreatedAt())
                .detailUpdatedAt(state.getDetailUpdatedAt())
                .build();
    }

    private static final TypeReference<Map<String, Object>> GRAPH_TYPE = new TypeReference<>() {};

    private static Map<String, Object> parseGraph(String json, ObjectMapper objectMapper) {
        if (json == null || json.isBlank()) return null;
        try {
            return objectMapper.readValue(json, GRAPH_TYPE);
        } catch (Exception e) {
            return null;
        }
    }
}
