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

    /**
     * 실패 시나리오 GMS 추천 개선안 (자연어 한 문단).
     * onExecuteDone 직후 비동기 백그라운드로 생성. status ∈ {FAILED, PARTIAL} 만 채워짐.
     * 추천 생성 실패 시 null 유지 (Jira 발급 등 후속 작업이 null 체크).
     */
    @Column(name = "recommendation", columnDefinition = "TEXT")
    private String recommendation;

    /**
     * Jira 자동 발급된 이슈 키 (예: "PROJ-123"). 같은 시나리오 중복 발급 방지용.
     * 사용자가 보고서 화면에서 "Jira 발급" 버튼 클릭 시 생성됨. 미발급은 null.
     */
    @Column(name = "jira_issue_key", length = 50)
    private String jiraIssueKey;

    /**
     * Jira 재발급 횟수. reissue endpoint 호출 시 +1. 최대 3회까지 허용.
     * 보고서 reset 시 0 으로 리셋됨.
     */
    @Column(name = "jira_reissue_count", columnDefinition = "INT NOT NULL DEFAULT 0")
    @Builder.Default
    private Integer jiraReissueCount = 0;

    public void setRecommendation(String recommendation) {
        this.recommendation = recommendation;
    }

    public void setJiraIssueKey(String jiraIssueKey) {
        this.jiraIssueKey = jiraIssueKey;
    }

    public void incrementJiraReissueCount() {
        this.jiraReissueCount = (this.jiraReissueCount == null ? 0 : this.jiraReissueCount) + 1;
    }

    public void resetJiraIssueState() {
        this.jiraIssueKey = null;
        this.jiraReissueCount = 0;
    }

    @CreationTimestamp
    @Column(name = "created_at", updatable = false, nullable = false)
    private LocalDateTime createdAt;
}
