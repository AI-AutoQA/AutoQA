package com.autoqa.backend.domain.testjob.dto;

import com.autoqa.backend.domain.testjob.TestJobStatus;
import lombok.Getter;
import lombok.NoArgsConstructor;

@Getter
@NoArgsConstructor
public class TestJobUpdateRequest {

    private TestJobStatus status;
    private String reportPath;
}
