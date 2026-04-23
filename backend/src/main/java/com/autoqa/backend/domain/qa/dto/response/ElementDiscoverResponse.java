package com.autoqa.backend.domain.qa.dto.response;

import com.autoqa.backend.domain.qa.enums.ElementDiscoverStatus;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class ElementDiscoverResponse {

    private String reportId;
    private ElementDiscoverStatus elementDiscoverStatus;
    private int requestedPageCount;
    private int completedPageCount;
    private int failedPageCount;

    @JsonProperty("s3_url")
    private String s3Url;
}
