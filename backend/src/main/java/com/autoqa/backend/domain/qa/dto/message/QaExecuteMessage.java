package com.autoqa.backend.domain.qa.dto.message;

import lombok.Builder;
import lombok.Getter;

@Getter
@Builder
public class QaExecuteMessage {

    @Builder.Default
    private String jobType = "QA_EXECUTE";

    private String jobId;
    private String reportId;
    private Integer pageIndex;
    private Integer scenarioIndex;
    private String testBrowser;
}
