package com.autoqa.backend.domain.qa.repository;

import com.autoqa.backend.domain.qa.entity.QaReport;
import org.springframework.data.jpa.repository.JpaRepository;

public interface QaReportRepository extends JpaRepository<QaReport, String> {
}
