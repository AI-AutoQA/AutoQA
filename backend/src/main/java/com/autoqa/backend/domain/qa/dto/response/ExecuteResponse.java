package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
public class ExecuteResponse {

    private String status;

    @JsonProperty("report_id")
    private String reportId;

    @JsonProperty("test_browser")
    private String testBrowser;
}
