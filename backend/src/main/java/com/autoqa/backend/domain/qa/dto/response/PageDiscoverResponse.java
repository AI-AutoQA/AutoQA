package com.autoqa.backend.domain.qa.dto.response;

import com.autoqa.backend.domain.qa.enums.DiscoverStatus;
import com.fasterxml.jackson.annotation.JsonFormat;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;
import java.util.List;

@Getter
@Builder
public class PageDiscoverResponse {

    private String reportId;
    private String targetUrl;
    private DiscoverStatus discoverStatus;
    private int discoveredPageCount;
    private List<PageItem> pages;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime createdAt;
}
