package com.autoqa.backend.domain.qa.dto.message;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * 페이지 분석 결과 큐 메시지 (Playwright Worker → Backend).
 * brief/summary/analysis 3개 S3 URL 을 모두 포함한다.
 */
@Getter
@Setter
@NoArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonIgnoreProperties(ignoreUnknown = true)
public class PageAnalysisResultMessage {

    private String eventVersion;
    private String producer;
    private String eventType;       // PAGE_ANALYSIS_DONE | PAGE_ANALYSIS_FAILED
    private String jobType;
    private String status;          // PASSED | FAILED | ERROR
    private String jobId;

    private String briefS3Url;
    private String summaryS3Url;
    private String analysisS3Url;

    private Long durationMs;
    private String completedAt;
    private String emittedAt;
    private String errorMessage;
}
