package com.autoqa.backend.domain.testjob;

import com.autoqa.backend.domain.project.Project;
import com.autoqa.backend.domain.project.ProjectRepository;
import com.autoqa.backend.domain.testjob.dto.TestJobCreateRequest;
import com.autoqa.backend.domain.testjob.dto.TestJobResponse;
import com.autoqa.backend.domain.testjob.dto.TestJobUpdateRequest;
import com.autoqa.backend.infrastructure.aws.SnsPublisher;
import com.autoqa.backend.infrastructure.aws.SqsPublisher;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Map;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class TestJobService {

    private final TestJobRepository testJobRepository;
    private final ProjectRepository projectRepository;
    private final SqsPublisher sqsPublisher;
    private final SnsPublisher snsPublisher;
    private final ObjectMapper objectMapper;

    public List<TestJobResponse> getByProject(Long projectId) {
        Project project = projectRepository.findById(projectId)
                .orElseThrow(() -> new EntityNotFoundException("Project not found: " + projectId));
        return testJobRepository.findByProjectOrderByCreatedAtDesc(project).stream()
                .map(TestJobResponse::from)
                .toList();
    }

    public TestJobResponse getById(Long id) {
        TestJob job = findOrThrow(id);
        return TestJobResponse.from(job);
    }

    @Transactional
    public TestJobResponse create(TestJobCreateRequest request) {
        Project project = projectRepository.findById(request.getProjectId())
                .orElseThrow(() -> new EntityNotFoundException("Project not found: " + request.getProjectId()));

        TestJob job = TestJob.builder()
                .project(project)
                .testType(request.getTestType())
                .scenarioPrompt(request.getScenarioPrompt())
                .build();
        TestJob saved = testJobRepository.save(job);

        // SQS에 잡 발행
        publishJobToSqs(saved, project);

        return TestJobResponse.from(saved);
    }

    @Transactional
    public TestJobResponse updateStatus(Long id, TestJobUpdateRequest request) {
        TestJob job = findOrThrow(id);

        if (request.getReportPath() != null) {
            job.complete(request.getReportPath(), request.getStatus());
        } else {
            job.updateStatus(request.getStatus());
        }

        TestJob saved = testJobRepository.save(job);

        // 완료/실패 시 SNS 알림
        if (saved.getStatus() == TestJobStatus.PASSED || saved.getStatus() == TestJobStatus.FAILED) {
            snsPublisher.publish(
                    "AutoQA Job " + saved.getStatus(),
                    "Job #" + saved.getId() + " for project [" + saved.getProject().getName() + "] completed with status: " + saved.getStatus()
            );
        }

        return TestJobResponse.from(saved);
    }

    private TestJob findOrThrow(Long id) {
        return testJobRepository.findById(id)
                .orElseThrow(() -> new EntityNotFoundException("TestJob not found: " + id));
    }

    private void publishJobToSqs(TestJob job, Project project) {
        try {
            String message = objectMapper.writeValueAsString(Map.of(
                    "jobId", job.getId(),
                    "projectId", project.getId(),
                    "baseUrl", project.getBaseUrl(),
                    "testType", job.getTestType() != null ? job.getTestType() : "smoke",
                    "scenarioPrompt", job.getScenarioPrompt() != null ? job.getScenarioPrompt() : ""
            ));
            sqsPublisher.publish(message);
        } catch (JsonProcessingException e) {
            log.error("Failed to serialize SQS message for job {}", job.getId(), e);
        }
    }
}
