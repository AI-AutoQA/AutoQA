package com.autoqa.backend.domain.testjob.dto;

import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.NoArgsConstructor;

@Getter
@NoArgsConstructor
public class TestJobCreateRequest {

    @NotNull(message = "프로젝트 ID는 필수입니다")
    private Long projectId;

    // smoke | regression | custom
    private String testType = "smoke";

    private String scenarioPrompt;
}
