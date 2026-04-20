package com.autoqa.backend.domain.testresult.dto;

import lombok.Getter;
import lombok.NoArgsConstructor;

@Getter
@NoArgsConstructor
public class TestResultCreateRequest {

    private Long testJobId;
    private int totalTests;
    private int passedTests;
    private int failedTests;
    private long durationMs;
    private String reportUrl;
}
