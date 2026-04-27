package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;

import java.util.List;

@Getter
public class ExecuteCallbackRequest {

    @NotBlank(message = "report_id는 필수입니다")
    @JsonProperty("report_id")
    private String reportId;

    @NotBlank(message = "job_id는 필수입니다")
    @JsonProperty("job_id")
    private String jobId;

    // 리포트 단위 집계 (Node 서버가 계산하여 전달)
    private String summary;

    @JsonProperty("total_scenarios")
    private Integer totalScenarios;

    @JsonProperty("success_count")
    private Integer successCount;

    @JsonProperty("fail_count")
    private Integer failCount;

    private Integer duration;

    @JsonProperty("test_browser")
    private String testBrowser;

    @JsonProperty("report_json")
    private String reportJson;

    private String graph;

    @NotNull(message = "pages는 필수입니다")
    private List<PageResult> pages;

    @Getter
    public static class PageResult {

        @JsonProperty("page_index")
        private Integer pageIndex;

        private String status;

        @JsonProperty("image_url")
        private String imageUrl;

        @JsonProperty("page_report")
        private String pageReport;

        private List<ScenarioResult> scenarios;
    }

    @Getter
    public static class ScenarioResult {

        @JsonProperty("scenario_index")
        private Integer scenarioIndex;

        @JsonProperty("scenario_name")
        private String scenarioName;

        @JsonProperty("video_url")
        private String videoUrl;

        private String summary;

        private String status;

        @JsonProperty("success_count")
        private Integer successCount;

        @JsonProperty("fail_count")
        private Integer failCount;

        private List<StepResult> steps;
    }

    @Getter
    public static class StepResult {

        @JsonProperty("step_order")
        private Integer stepOrder;

        @JsonProperty("step_name")
        private String stepName;

        @JsonProperty("action_type")
        private String actionType;

        private String target;

        @JsonProperty("expected_result")
        private String expectedResult;

        private String status;

        private String log;

        @JsonProperty("image_url")
        private String imageUrl;

        @JsonProperty("duration_ms")
        private Long durationMs;
    }
}
