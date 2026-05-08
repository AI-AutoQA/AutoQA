package com.autoqa.backend.domain.qa.dto.response;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
@AllArgsConstructor
public class ScenarioDeleteResponse {

    @Schema(description = "삭제된 시나리오 ID", example = "S001")
    private String scenarioId;

    @Schema(description = "처리 상태", example = "DELETED")
    private String status;

    @Schema(description = "삭제 후 남은 시나리오 개수", example = "9")
    private int remainingCount;
}
