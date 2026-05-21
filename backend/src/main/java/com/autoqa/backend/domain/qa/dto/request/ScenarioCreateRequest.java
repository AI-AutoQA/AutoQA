package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;

@Getter
public class ScenarioCreateRequest {

    @NotNull(message = "page_id는 필수입니다")
    @JsonProperty("page_id")
    @Schema(description = "소속 페이지 ID")
    private Long pageId;

    @NotBlank(message = "scenario_name은 필수입니다")
    @JsonProperty("scenario_name")
    @Schema(description = "시나리오 이름")
    private String scenarioName;

    @JsonProperty("scenario_index")
    @Schema(description = "시나리오 인덱스 (페이지 내 순서)")
    private Integer scenarioIndex;
}
