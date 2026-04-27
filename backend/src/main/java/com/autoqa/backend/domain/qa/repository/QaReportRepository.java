package com.autoqa.backend.domain.qa.repository;

import com.autoqa.backend.domain.qa.entity.QaReport;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface QaReportRepository extends JpaRepository<QaReport, String> {

    List<QaReport> findByUserId(Long userId);

    Optional<QaReport> findByIdAndUserId(String id, Long userId);
}
