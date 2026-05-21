package com.autoqa.backend.domain.qa.dto.response;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
@AllArgsConstructor
public class ScenarioAddResponse {

    @Schema(description = "새로 부여된 시나리오 ID (예: NAVER-USER-001)", example = "NAVER-USER-001")
    private String scenarioId;

    @Schema(description = "시나리오 상태", example = "READY")
    private String status;
}
