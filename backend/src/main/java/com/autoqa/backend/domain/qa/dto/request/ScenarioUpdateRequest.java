package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import lombok.Getter;

@Getter
public class ScenarioUpdateRequest {

    @JsonProperty("scenario_name")
    @Schema(description = "시나리오 이름")
    private String scenarioName;
}
