package com.autoqa.backend.domain.testresult;

import com.autoqa.backend.domain.testjob.TestJob;
import com.autoqa.backend.domain.testjob.TestJobRepository;
import com.autoqa.backend.domain.testresult.dto.TestResultCreateRequest;
import com.autoqa.backend.domain.testresult.dto.TestResultResponse;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class TestResultService {

    private final TestResultRepository testResultRepository;
    private final TestJobRepository testJobRepository;

    public TestResultResponse getByJobId(Long jobId) {
        TestJob job = testJobRepository.findById(jobId)
                .orElseThrow(() -> new EntityNotFoundException("TestJob not found: " + jobId));
        return testResultRepository.findByTestJob(job)
                .map(TestResultResponse::from)
                .orElseThrow(() -> new EntityNotFoundException("TestResult not found for job: " + jobId));
    }

    @Transactional
    public TestResultResponse save(TestResultCreateRequest request) {
        TestJob job = testJobRepository.findById(request.getTestJobId())
                .orElseThrow(() -> new EntityNotFoundException("TestJob not found: " + request.getTestJobId()));

        TestResult result = TestResult.builder()
                .testJob(job)
                .totalTests(request.getTotalTests())
                .passedTests(request.getPassedTests())
                .failedTests(request.getFailedTests())
                .durationMs(request.getDurationMs())
                .reportUrl(request.getReportUrl())
                .build();

        return TestResultResponse.from(testResultRepository.save(result));
    }
}
