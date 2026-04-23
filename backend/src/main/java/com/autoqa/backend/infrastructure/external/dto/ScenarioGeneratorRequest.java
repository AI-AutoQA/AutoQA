package com.autoqa.backend.infrastructure.external.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class ScenarioGeneratorRequest {

    @JsonProperty("s3_url")
    private String s3Url;

    @JsonProperty("job_id")
    private String jobId;
}
