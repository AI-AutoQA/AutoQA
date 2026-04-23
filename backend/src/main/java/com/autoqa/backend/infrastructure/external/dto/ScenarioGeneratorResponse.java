package com.autoqa.backend.infrastructure.external.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

@Data
@JsonIgnoreProperties(ignoreUnknown = true)
public class ScenarioGeneratorResponse {

    private String status;

    @JsonProperty("job_id")
    private String jobId;

    @JsonProperty("redis_key")
    private String redisKey;

    @JsonProperty("model_used")
    private String modelUsed;

    private boolean fallback;
}
