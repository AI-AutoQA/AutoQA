package com.autoqa.backend.domain.qa.dto.message;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.util.Map;

/**
 * 시나리오 생성 결과 큐 메시지 (AI Worker → Backend).
 * 스펙: ai-scenario-server-spec.md v1.1 §7-2 (성공) / §7-3 (실패).
 */
@Getter
@Setter
@NoArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonIgnoreProperties(ignoreUnknown = true)
public class ScenarioResultMessage {

    @JsonProperty("job_id")
    private String jobId;

    /** "success" | "fail" — 스펙 §7-2/§7-3 enum. */
    @JsonProperty("status")
    private String status;

    /** epoch sec. */
    @JsonProperty("ts")
    private Long ts;

    // ── 성공 시 채워지는 필드 ────────────────────────────────────────
    @JsonProperty("result_s3_url")
    private String resultS3Url;

    @JsonProperty("suite_id")
    private String suiteId;

    @JsonProperty("scenario_count")
    private Integer scenarioCount;

    @JsonProperty("model_used")
    private String modelUsed;

    @JsonProperty("stats")
    private Map<String, Object> stats;

    // ── 실패 시 채워지는 필드 ────────────────────────────────────────
    @JsonProperty("error")
    private ErrorInfo error;

    @JsonProperty("error_s3_url")
    private String errorS3Url;

    @Getter
    @Setter
    @NoArgsConstructor
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class ErrorInfo {
        @JsonProperty("code")
        private String code;

        @JsonProperty("message")
        private String message;

        @JsonProperty("retry_count")
        private Integer retryCount;
    }
}
