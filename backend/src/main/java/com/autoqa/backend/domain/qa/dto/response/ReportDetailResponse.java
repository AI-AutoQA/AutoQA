package com.autoqa.backend.domain.qa.dto.response;

import com.autoqa.backend.domain.qa.enums.DiscoverStatus;
import com.autoqa.backend.domain.qa.enums.ElementDiscoverStatus;
import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;
import java.util.List;

@Getter
@Builder
public class ReportDetailResponse {

    private String reportId;
    private String targetUrl;
    private DiscoverStatus discoverStatus;
    private ElementDiscoverStatus elementDiscoverStatus;

    @JsonProperty("job_id")
    private String jobId;

    @JsonProperty("s3_url")
    private String s3Url;

    private int pageCount;
    private List<PageItem> pages;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime createdAt;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime updatedAt;
}
