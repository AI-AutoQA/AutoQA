package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;

@Getter
@Builder
public class StepResponse {

    @JsonProperty("step_id")
    private Long stepId;

    @JsonProperty("scenario_id")
    private Long scenarioId;

    @JsonProperty("step_name")
    private String stepName;

    @JsonProperty("step_order")
    private Integer stepOrder;

    @JsonProperty("external_step_id")
    private String externalStepId;

    @JsonProperty("action_type")
    private String actionType;

    private String target;

    @JsonProperty("expected_result")
    private String expectedResult;

    private String status;

    private String log;

    @JsonProperty("image_url")
    private String imageUrl;

    @JsonProperty("duration_ms")
    private Long durationMs;

    @JsonProperty("error_code")
    private String errorCode;

    @JsonProperty("error_message")
    private String errorMessage;

    @JsonProperty("resolution_json")
    private String resolutionJson;

    @JsonProperty("resolution_result")
    private JsonNode resolutionResult;

    @JsonProperty("artifacts_json")
    private String artifactsJson;

    private JsonNode artifacts;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    @JsonProperty("created_at")
    private LocalDateTime createdAt;
}
