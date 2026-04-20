package com.autoqa.backend.domain.testjob.dto;

import com.autoqa.backend.domain.testjob.TestJob;
import com.autoqa.backend.domain.testjob.TestJobStatus;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;

@Getter
@Builder
public class TestJobResponse {

    private Long id;
    private Long projectId;
    private String projectName;
    private TestJobStatus status;
    private String testType;
    private String scenarioPrompt;
    private String reportPath;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;

    public static TestJobResponse from(TestJob job) {
        return TestJobResponse.builder()
                .id(job.getId())
                .projectId(job.getProject().getId())
                .projectName(job.getProject().getName())
                .status(job.getStatus())
                .testType(job.getTestType())
                .scenarioPrompt(job.getScenarioPrompt())
                .reportPath(job.getReportPath())
                .createdAt(job.getCreatedAt())
                .updatedAt(job.getUpdatedAt())
                .build();
    }
}
