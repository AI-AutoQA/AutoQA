package com.autoqa.backend.domain.qa.dto.message;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

/**
 * 시나리오 생성 작업 큐 메시지 (Backend → AI Worker).
 * 스펙: ai-scenario-server-spec.md v1.1 §4-2 (snake_case).
 *
 * AI Worker 가 summary/bref 두 S3 파일을 다운로드해서 시나리오 생성 후
 * callback.result_s3_prefix 아래에 scenarios.json 업로드한다.
 */
@Getter
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
public class AnalyzeMessage {

    @JsonProperty("job_id")
    private String jobId;

    @JsonProperty("requested_at")
    private String requestedAt;

    @JsonProperty("summary_s3_url")
    private String summaryS3Url;

    /** 철자 sic — 스펙 v1.1 그대로 (`bref` not `brief`). */
    @JsonProperty("bref_s3_url")
    private String brefS3Url;

    @JsonProperty("callback")
    private Callback callback;

    @JsonProperty("options")
    private Options options;

    @Getter
    @Builder
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public static class Callback {
        @JsonProperty("result_s3_prefix")
        private String resultS3Prefix;
    }

    @Getter
    @Builder
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public static class Options {
        @JsonProperty("max_new_tokens")
        private Integer maxNewTokens;

        @JsonProperty("max_input_chars")
        private Integer maxInputChars;

        public static Options defaults() {
            return Options.builder()
                    .maxNewTokens(4096)
                    .maxInputChars(20000)
                    .build();
        }
    }
}
