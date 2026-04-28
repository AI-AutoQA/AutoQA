package com.autoqa.backend.domain.qa.dto.message;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * 시나리오 생성 결과 큐 메시지 (AI Worker → Backend).
 */
@Getter
@Setter
@NoArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonIgnoreProperties(ignoreUnknown = true)
public class ScenarioResultMessage {

    private String eventVersion;
    private String producer;
    private String eventType;       // SCENARIO_GENERATE_DONE | SCENARIO_GENERATE_FAILED
    private String jobType;
    private String status;          // PASSED | FAILED | ERROR
    private String jobId;

    private String suiteS3Url;
    private String suiteId;
    private Integer scenarioCount;
    private String modelUsed;

    private Long durationMs;
    private String completedAt;
    private String emittedAt;
    private String errorMessage;
}
