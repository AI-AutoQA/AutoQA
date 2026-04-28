package com.autoqa.backend.domain.qa.dto.message;

import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.Builder;
import lombok.Getter;

/**
 * 시나리오 생성 작업 큐 메시지 (Backend → AI Worker).
 * AI Worker 가 brief/summary 두 S3 파일을 읽어 qa-suite.json 을 생성한다.
 */
@Getter
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
public class AnalyzeMessage {

    @Builder.Default
    private String jobType = "SCENARIO_GENERATE";

    private String jobId;
    private String briefS3Url;
    private String summaryS3Url;
    private String requestedAt;
    private String traceId;
}
