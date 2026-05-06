package com.autoqa.backend.domain.qa.dto.message;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

/**
 * QA 실행 작업 큐 메시지 (Backend → Playwright Worker).
 * 사이트 분석 결과(analysisS3Url)와 시나리오 스위트(suiteS3Url)를 함께 전달한다.
 */
@Getter
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
public class QaExecuteMessage {

    @Builder.Default
    private String jobType = "QA_EXECUTE";

    private String jobId;
    private String pageUrl;
    private String analysisS3Url;
    private String suiteS3Url;
    private String testBrowser;
    private ExecutionOptions executionOptions;
    // 사이트 로그인 인증정보 시크릿 이름 (Secrets Manager). 평문 아님.
    private String credentialSecretRef;
    private String requestedAt;
    private String traceId;

    @Getter
    @Builder
    public static class ExecutionOptions {
        @JsonProperty("headless")              private Boolean headless;
        @JsonProperty("maxParallelScenarios")  private Integer maxParallelScenarios;

        public static ExecutionOptions defaults() {
            return ExecutionOptions.builder()
                    .headless(true)
                    .maxParallelScenarios(3)
                    .build();
        }
    }
}
