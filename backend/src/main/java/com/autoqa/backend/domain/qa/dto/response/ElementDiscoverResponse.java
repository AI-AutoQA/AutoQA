package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class ElementDiscoverResponse {

    @JsonProperty("report_id")
    private String reportId;

    private String status;

    @JsonProperty("requested_page_count")
    private int requestedPageCount;

    @JsonProperty("completed_page_count")
    private int completedPageCount;

    @JsonProperty("failed_page_count")
    private int failedPageCount;
}
