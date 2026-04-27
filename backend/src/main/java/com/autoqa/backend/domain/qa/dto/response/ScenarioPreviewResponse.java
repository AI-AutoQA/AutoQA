package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

import java.util.List;

@Getter
@Builder
public class ScenarioPreviewResponse {

    @JsonProperty("report_id")
    private String reportId;

    @JsonProperty("job_id")
    private String jobId;

    private String status;

    @JsonProperty("scenario_count")
    private int scenarioCount;

    private List<ScenarioPreviewItem> scenarios;

    @Getter
    @Builder
    public static class ScenarioPreviewItem {

        @JsonProperty("page_index")
        private int pageIndex;

        @JsonProperty("scenario_index")
        private int scenarioIndex;

        private String name;

        private List<Object> steps;
    }
}
