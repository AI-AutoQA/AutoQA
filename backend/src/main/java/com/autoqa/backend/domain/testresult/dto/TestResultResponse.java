package com.autoqa.backend.domain.testresult.dto;

import com.autoqa.backend.domain.testresult.TestResult;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;

@Getter
@Builder
public class TestResultResponse {

    private Long id;
    private Long testJobId;
    private int totalTests;
    private int passedTests;
    private int failedTests;
    private long durationMs;
    private String reportUrl;
    private LocalDateTime createdAt;

    public static TestResultResponse from(TestResult result) {
        return TestResultResponse.builder()
                .id(result.getId())
                .testJobId(result.getTestJob().getId())
                .totalTests(result.getTotalTests())
                .passedTests(result.getPassedTests())
                .failedTests(result.getFailedTests())
                .durationMs(result.getDurationMs())
                .reportUrl(result.getReportUrl())
                .createdAt(result.getCreatedAt())
                .build();
    }
}
