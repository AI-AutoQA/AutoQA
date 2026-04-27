package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;
import java.util.List;

@Getter
@Builder
public class ReportDetailResponse {

    @JsonProperty("report_id")
    private String reportId;

    @JsonProperty("user_id")
    private Long userId;

    @JsonProperty("page_url")
    private String pageUrl;

    private String summary;

    @JsonProperty("total_scenarios")
    private Integer totalScenarios;

    @JsonProperty("success_count")
    private Integer successCount;

    @JsonProperty("fail_count")
    private Integer failCount;

    private Integer duration;

    @JsonProperty("test_browser")
    private String testBrowser;

    @JsonProperty("report_json")
    private String reportJson;

    private String graph;

    @JsonProperty("page_count")
    private int pageCount;

    private List<PageItem> pages;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    @JsonProperty("created_at")
    private LocalDateTime createdAt;
}
