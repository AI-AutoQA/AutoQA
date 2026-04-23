package com.autoqa.backend.domain.qa.dto.response;

import com.autoqa.backend.domain.qa.enums.StepStatus;
import com.fasterxml.jackson.annotation.JsonFormat;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;

@Getter
@Builder
public class StepResponse {

    private Long stepId;
    private Long scenarioId;
    private Integer stepOrder;
    private String action;
    private String target;
    private String expectedResult;
    private StepStatus status;
    private String errorMessage;
    private Long durationMs;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime createdAt;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime updatedAt;
}
