package com.autoqa.backend.domain.qa.dto.request;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.Getter;

@Getter
public class ScenarioUpdateRequest {

    @Schema(description = "시나리오 제목")
    private String scenarioTitle;
}
