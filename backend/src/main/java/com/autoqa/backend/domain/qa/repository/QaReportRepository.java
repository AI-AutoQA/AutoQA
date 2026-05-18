package com.autoqa.backend.domain.qa.repository;

import com.autoqa.backend.domain.qa.dto.response.ReportListResponse;
import com.autoqa.backend.domain.qa.entity.QaReport;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;

public interface QaReportRepository extends JpaRepository<QaReport, String> {

    List<QaReport> findByUserId(Long userId);

    Optional<QaReport> findByIdAndUserId(String id, Long userId);

    /**
     * 리스트 화면 전용 — reportJson / graph 컬럼은 SELECT 하지 않는다.
     * eager fetch 회피로 응답 크기 100배+ 절감.
     */
    @Query("""
        SELECT new com.autoqa.backend.domain.qa.dto.response.ReportListResponse(
            r.id, r.userId, r.pageUrl, r.summary,
            r.status, r.suiteName,
            r.totalScenarios, r.successCount, r.failCount,
            r.partialCount, r.skippedCount, r.blockedCount,
            r.healthScore, r.passRate,
            r.duration, r.testBrowser, r.createdAt
        )
        FROM QaReport r
        ORDER BY r.createdAt DESC
    """)
    List<ReportListResponse> findAllAsListResponse();

    /**
     * 본인 보고서 목록 (owner-scope). 비-owner 의 보고서는 노출 금지.
     */
    @Query("""
        SELECT new com.autoqa.backend.domain.qa.dto.response.ReportListResponse(
            r.id, r.userId, r.pageUrl, r.summary,
            r.status, r.suiteName,
            r.totalScenarios, r.successCount, r.failCount,
            r.partialCount, r.skippedCount, r.blockedCount,
            r.healthScore, r.passRate,
            r.duration, r.testBrowser, r.createdAt
        )
        FROM QaReport r
        WHERE r.userId = :userId
        ORDER BY r.createdAt DESC
    """)
    List<ReportListResponse> findByUserIdAsListResponse(@Param("userId") Long userId);
}
