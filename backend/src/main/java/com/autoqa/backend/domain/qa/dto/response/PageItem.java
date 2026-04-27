package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class PageItem {

    @JsonProperty("page_id")
    private Long pageId;

    @JsonProperty("page_url")
    private String pageUrl;

    private String status;

    @JsonProperty("image_url")
    private String imageUrl;

    @JsonProperty("page_report")
    private String pageReport;
}
