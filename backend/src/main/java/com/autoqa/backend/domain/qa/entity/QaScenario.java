package com.autoqa.backend.domain.qa.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "qa_scenario")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class QaScenario {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "scenario_id")
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "page_id", nullable = false)
    private QaPage page;

    @Column(name = "scenario_name", length = 255, nullable = false)
    private String scenarioName;

    // SQS 메시지 식별자 (ERD 외 필드, Spring 발행 시 필요)
    @Column(name = "scenario_index", nullable = false)
    private Integer scenarioIndex;

    @Column(name = "external_scenario_id", length = 100)
    private String externalScenarioId;

    @Column(name = "video_url", columnDefinition = "TEXT", nullable = false)
    private String videoUrl;

    @Column(columnDefinition = "TEXT")
    private String summary;

    @Column(length = 30)
    private String status;

    @Column(name = "success_count", nullable = false)
    @Builder.Default
    private Integer successCount = 0;

    @Column(name = "fail_count", nullable = false)
    @Builder.Default
    private Integer failCount = 0;

    @Column(name = "partial_count")
    private Integer partialCount;

    @Column(name = "skipped_count")
    private Integer skippedCount;

    @Column(name = "blocked_count")
    private Integer blockedCount;

    @Column(name = "duration_ms")
    private Long durationMs;

    @Column(name = "tags_json", columnDefinition = "json")
    private String tagsJson;

    @Column(name = "human_notes_json", columnDefinition = "json")
    private String humanNotesJson;

    @Column(name = "assertion_passed_count")
    private Integer assertionPassedCount;

    @Column(name = "assertion_failed_count")
    private Integer assertionFailedCount;

    @Column(name = "fallback_locator_usage_count")
    private Integer fallbackLocatorUsageCount;

    @Column(name = "self_healing_count")
    private Integer selfHealingCount;

    @Column(name = "error_classification_json", columnDefinition = "json")
    private String errorClassificationJson;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false, nullable = false)
    private LocalDateTime createdAt;
}
