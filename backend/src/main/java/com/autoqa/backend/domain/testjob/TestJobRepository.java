package com.autoqa.backend.domain.testjob;

import com.autoqa.backend.domain.project.Project;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

import java.util.List;

public interface TestJobRepository extends JpaRepository<TestJob, Long> {

    @Query("SELECT j FROM TestJob j JOIN FETCH j.project WHERE j.project = :project ORDER BY j.createdAt DESC")
    List<TestJob> findByProjectOrderByCreatedAtDesc(Project project);
}
