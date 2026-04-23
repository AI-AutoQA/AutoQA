package com.autoqa.backend.domain.qa.repository;

import com.autoqa.backend.domain.qa.entity.QaStep;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface QaStepRepository extends JpaRepository<QaStep, Long> {

    List<QaStep> findByScenarioIdOrderByStepOrder(Long scenarioId);
}
