package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;

import java.util.List;
import java.util.Map;

@Getter
public class ScenarioPreviewCreateRequest {

    @NotNull(message = "page_index는 필수입니다")
    @JsonProperty("page_index")
    @Schema(description = "소속 페이지 인덱스")
    private Integer pageIndex;

    @NotBlank(message = "name은 필수입니다")
    @Schema(description = "시나리오 이름")
    private String name;

    @Schema(description = "스텝 목록 (각 스텝은 step_order, step_name, action_type, target, expected_result 등을 포함)")
    private List<Map<String, Object>> steps;
}
