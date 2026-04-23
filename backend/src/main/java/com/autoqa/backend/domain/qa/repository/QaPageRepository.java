package com.autoqa.backend.domain.qa.repository;

import com.autoqa.backend.domain.qa.entity.QaPage;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface QaPageRepository extends JpaRepository<QaPage, Long> {

    List<QaPage> findByReportId(String reportId);
}
