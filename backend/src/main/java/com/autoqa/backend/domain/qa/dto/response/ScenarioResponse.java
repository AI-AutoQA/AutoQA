package com.autoqa.backend.domain.qa.dto.response;

import com.autoqa.backend.domain.qa.enums.ScenarioStatus;
import com.fasterxml.jackson.annotation.JsonFormat;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;

@Getter
@Builder
public class ScenarioResponse {

    private Long scenarioId;
    private String reportId;
    private String jobId;
    private String scenarioTitle;
    private Integer scenarioIndex;
    private ScenarioStatus status;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime createdAt;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime updatedAt;
}
