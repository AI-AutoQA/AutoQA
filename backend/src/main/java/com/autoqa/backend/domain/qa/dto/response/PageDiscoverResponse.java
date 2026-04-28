package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;

/**
 * 파이프라인 시작 응답 (POST /api/qa/start).
 */
@Getter
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
public class PageDiscoverResponse {

    @JsonProperty("report_id")
    private String reportId;

    @JsonProperty("page_url")
    private String pageUrl;

    private String status;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    @JsonProperty("created_at")
    private LocalDateTime createdAt;
}
