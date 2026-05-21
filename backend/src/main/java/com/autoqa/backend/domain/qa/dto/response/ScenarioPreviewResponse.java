package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

import java.util.List;

@Getter
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
public class ScenarioPreviewResponse {

    @JsonProperty("report_id")
    private String reportId;

    private String status;

    @JsonProperty("scenario_count")
    private int scenarioCount;

    private List<ScenarioPreviewItem> scenarios;

    @Getter
    @Builder
    public static class ScenarioPreviewItem {

        @JsonProperty("scenario_index")
        private int scenarioIndex;

        private String name;

        private List<Object> steps;
    }
}
