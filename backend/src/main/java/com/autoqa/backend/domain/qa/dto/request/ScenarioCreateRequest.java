package com.autoqa.backend.domain.qa.dto.request;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import lombok.Getter;

@Getter
public class ScenarioCreateRequest {

    @NotBlank(message = "scenarioTitle은 필수입니다")
    @Schema(description = "시나리오 제목")
    private String scenarioTitle;

    @Schema(description = "연결할 analyze job_id (선택)")
    private String jobId;
}
