package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class ExecuteResponse {

    private String status;

    @JsonProperty("job_id")
    private String jobId;

    @JsonProperty("requested_scenario_count")
    private int requestedScenarioCount;

    @JsonProperty("queued_scenario_count")
    private int queuedScenarioCount;

    @JsonProperty("test_browser")
    private String testBrowser;
}
