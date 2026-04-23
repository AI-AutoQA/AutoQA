package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class AnalyzeResponse {

    private String status;

    @JsonProperty("job_id")
    private String jobId;

    @JsonProperty("redis_key")
    private String redisKey;

    @JsonProperty("model_used")
    private String modelUsed;

    private boolean fallback;
}
