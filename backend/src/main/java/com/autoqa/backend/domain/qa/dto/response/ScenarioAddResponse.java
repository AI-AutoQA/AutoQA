package com.autoqa.backend.domain.qa.dto.response;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
@AllArgsConstructor
public class ScenarioAddResponse {

    @Schema(description = "새로 추가된 시나리오의 인덱스", example = "2")
    private int scenarioId;

    @Schema(description = "시나리오 상태", example = "READY")
    private String status;
}
