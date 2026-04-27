package com.autoqa.backend.domain.qa.dto.message;

import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class AnalyzeMessage {

    @Builder.Default
    private String jobType = "SCENARIO_GENERATE";

    private String reportId;
    private String jobId;
    private String s3Url;
}
