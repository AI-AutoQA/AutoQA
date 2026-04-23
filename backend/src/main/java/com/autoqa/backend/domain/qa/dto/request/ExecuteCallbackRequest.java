package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;

import java.util.List;

@Getter
public class ExecuteCallbackRequest {

    @NotBlank(message = "report_id는 필수입니다")
    @JsonProperty("report_id")
    private String reportId;

    @NotBlank(message = "job_id는 필수입니다")
    @JsonProperty("job_id")
    private String jobId;

    @NotNull(message = "scenarios는 필수입니다")
    private List<ScenarioResult> scenarios;

    @Getter
    public static class ScenarioResult {

        @JsonProperty("scenario_index")
        private Integer scenarioIndex;

        @JsonProperty("scenario_title")
        private String scenarioTitle;

        private String status;

        private List<StepResult> steps;
    }

    @Getter
    public static class StepResult {

        @JsonProperty("step_order")
        private Integer stepOrder;

        private String action;
        private String target;

        @JsonProperty("expected_result")
        private String expectedResult;

        private String status;

        @JsonProperty("error_message")
        private String errorMessage;

        @JsonProperty("duration_ms")
        private Long durationMs;
    }
}
