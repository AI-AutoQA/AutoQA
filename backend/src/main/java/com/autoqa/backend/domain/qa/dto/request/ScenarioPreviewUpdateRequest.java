package com.autoqa.backend.domain.qa.dto.request;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.Getter;

import java.util.List;
import java.util.Map;

@Getter
public class ScenarioPreviewUpdateRequest {

    @Schema(description = "시나리오 이름 (선택, null이면 변경 안 함)")
    private String name;

    @Schema(description = "스텝 목록 (선택, null이면 변경 안 함)")
    private List<Map<String, Object>> steps;
}
