package com.autoqa.backend.domain.qa.dto.response;

import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class PageItem {
    private Long pageId;
    private String pageUrl;
}
