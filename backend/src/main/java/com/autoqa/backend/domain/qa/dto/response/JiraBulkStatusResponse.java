package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.util.List;

/**
 * 일괄 발급 job 상태. Redis 에 저장 / 폴링 endpoint 응답 양쪽으로 사용 →
 * Jackson 3.x deserialize 가능하도록 풀 Lombok ({@code @Setter / @NoArgsConstructor / @AllArgsConstructor}) 적용.
 */
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class JiraBulkStatusResponse {

    @JsonProperty("job_id")
    private String jobId;

    /** RUNNING / COMPLETED / FAILED. */
    private String status;

    private int total;
    private int done;

    @JsonProperty("success_count")
    private int successCount;

    @JsonProperty("skipped_count")
    private int skippedCount;

    @JsonProperty("failed_count")
    private int failedCount;

    private List<JiraBulkScenarioResult> results;

    @Getter
    @Setter
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class JiraBulkScenarioResult {
        @JsonProperty("scenario_id")
        private Long scenarioId;

        /** SUCCESS / SKIPPED / FAILED. */
        private String status;

        private String key;
        private String url;
        private String error;
    }
}
