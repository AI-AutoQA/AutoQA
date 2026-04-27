package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;

@Getter
@Builder
public class ScenarioResponse {

    @JsonProperty("scenario_id")
    private Long scenarioId;

    @JsonProperty("page_id")
    private Long pageId;

    @JsonProperty("scenario_name")
    private String scenarioName;

    @JsonProperty("scenario_index")
    private Integer scenarioIndex;

    @JsonProperty("video_url")
    private String videoUrl;

    private String summary;

    private String status;

    @JsonProperty("success_count")
    private Integer successCount;

    @JsonProperty("fail_count")
    private Integer failCount;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    @JsonProperty("created_at")
    private LocalDateTime createdAt;
}
