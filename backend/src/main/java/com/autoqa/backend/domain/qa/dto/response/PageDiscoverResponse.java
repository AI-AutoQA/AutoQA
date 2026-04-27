package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;
import java.util.List;

@Getter
@Builder
public class PageDiscoverResponse {

    @JsonProperty("report_id")
    private String reportId;

    @JsonProperty("page_url")
    private String pageUrl;

    private String status;

    @JsonProperty("discovered_page_count")
    private int discoveredPageCount;

    private List<PageItem> pages;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    @JsonProperty("created_at")
    private LocalDateTime createdAt;
}
