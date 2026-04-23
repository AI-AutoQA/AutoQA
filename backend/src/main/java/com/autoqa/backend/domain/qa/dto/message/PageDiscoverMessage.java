package com.autoqa.backend.domain.qa.dto.message;

import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class PageDiscoverMessage {

    @Builder.Default
    private String jobType = "PAGE_DISCOVER";

    private String reportId;
    private String targetUrl;
}
