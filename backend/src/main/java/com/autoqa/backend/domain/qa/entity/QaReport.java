package com.autoqa.backend.domain.qa.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "qa_report")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class QaReport {

    @Id
    @Column(name = "report_id", length = 36)
    private String id;

    @Column(name = "user_id", nullable = false)
    private Long userId;

    @Column(columnDefinition = "TEXT", nullable = false)
    private String summary;

    @Column(name = "total_scenarios", nullable = false)
    private Integer totalScenarios;

    @Column(name = "success_count", nullable = false)
    private Integer successCount;

    @Column(name = "fail_count")
    private Integer failCount;

    @Column
    private Integer duration;

    @Column(name = "test_browser", length = 255)
    private String testBrowser;

    @Column(name = "page_url", length = 255, nullable = false)
    private String pageUrl;

    @Column(name = "report_json", columnDefinition = "json")
    private String reportJson;

    @Column(columnDefinition = "json")
    private String graph;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false, nullable = false)
    private LocalDateTime createdAt;
}
