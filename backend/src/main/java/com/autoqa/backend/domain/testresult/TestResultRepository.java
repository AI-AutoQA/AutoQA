package com.autoqa.backend.domain.testresult;

import com.autoqa.backend.domain.testjob.TestJob;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface TestResultRepository extends JpaRepository<TestResult, Long> {
    Optional<TestResult> findByTestJob(TestJob testJob);
}
