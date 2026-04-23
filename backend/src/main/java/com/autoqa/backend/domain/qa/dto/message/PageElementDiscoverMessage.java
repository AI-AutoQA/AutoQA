package com.autoqa.backend.domain.qa.dto.message;

import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class PageElementDiscoverMessage {

    @Builder.Default
    private String jobType = "PAGE_ELEMENT_DISCOVER";

    private String reportId;
    private Integer pageIndex;
    private String pageUrl;
}
