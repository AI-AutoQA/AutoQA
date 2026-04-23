package com.autoqa.backend.domain.qa.repository;

import com.autoqa.backend.domain.qa.entity.QaScenario;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface QaScenarioRepository extends JpaRepository<QaScenario, Long> {

    List<QaScenario> findByReportId(String reportId);

    List<QaScenario> findByJobId(String jobId);

    List<QaScenario> findByReportIdOrderByScenarioIndex(String reportId);
}
