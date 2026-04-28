package com.autoqa.backend.domain.qa.dto.message;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * QA 실행 결과 큐 메시지 (Playwright Worker → Backend).
 * resultS3Url 의 본문을 다운로드해서 DB 저장.
 */
@Getter
@Setter
@NoArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonIgnoreProperties(ignoreUnknown = true)
public class ExecuteResultMessage {

    private String eventVersion;
    private String producer;
    private String eventType;       // QA_EXECUTE_DONE | QA_EXECUTE_FAILED
    private String jobType;
    private String status;          // PASSED | PARTIAL | FAILED | ERROR
    private String jobId;

    private String resultS3Url;
    private String artifactPrefix;
    private ExecuteSummary summary;

    private Long durationMs;
    private String completedAt;
    private String emittedAt;
    private String errorMessage;

    @Getter
    @Setter
    @NoArgsConstructor
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class ExecuteSummary {
        private Integer totalScenarios;
        private Integer passed;
        private Integer partial;
        private Integer failed;
        private Integer assertionPassedCount;
        private Integer assertionFailedCount;
    }
}
