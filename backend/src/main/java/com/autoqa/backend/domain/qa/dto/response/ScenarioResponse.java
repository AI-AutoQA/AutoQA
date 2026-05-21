package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.Builder;
import lombok.Getter;

import java.time.LocalDateTime;

@Getter
@Builder
public class ScenarioResponse {

    @JsonProperty("scenario_id")
    private Long scenarioId;

    @JsonProperty("page_id")
    private Long pageId;

    @JsonProperty("scenario_name")
    private String scenarioName;

    @JsonProperty("scenario_index")
    private Integer scenarioIndex;

    @JsonProperty("external_scenario_id")
    private String externalScenarioId;

    @JsonProperty("video_url")
    private String videoUrl;

    private String summary;

    private String status;

    @JsonProperty("success_count")
    private Integer successCount;

    @JsonProperty("fail_count")
    private Integer failCount;

    @JsonProperty("partial_count")
    private Integer partialCount;

    @JsonProperty("skipped_count")
    private Integer skippedCount;

    @JsonProperty("blocked_count")
    private Integer blockedCount;

    @JsonProperty("duration_ms")
    private Long durationMs;

    @JsonProperty("tags_json")
    private String tagsJson;

    private JsonNode tags;

    @JsonProperty("human_notes_json")
    private String humanNotesJson;

    @JsonProperty("human_notes")
    private JsonNode humanNotes;

    @JsonProperty("improvement_notes")
    private String improvementNotes;

    @JsonProperty("assertion_passed_count")
    private Integer assertionPassedCount;

    @JsonProperty("assertion_failed_count")
    private Integer assertionFailedCount;

    @JsonProperty("fallback_locator_usage_count")
    private Integer fallbackLocatorUsageCount;

    @JsonProperty("self_healing_count")
    private Integer selfHealingCount;

    @JsonProperty("error_classification_json")
    private String errorClassificationJson;

    @JsonProperty("error_classification")
    private JsonNode errorClassification;

    /**
     * 실패/부분실패 시나리오에 대해 GMS 가 생성한 한 문단 추천 개선안.
     * onExecuteDone 직후 비동기 백그라운드 생성. 미생성/PASSED 시나리오는 null.
     */
    @JsonProperty("recommendation")
    private String recommendation;

    /** 발급된 Jira 이슈 키 (예: "PROJ-123"). 미발급은 null — 프론트 버튼 활성화 판단에 사용. */
    @JsonProperty("jira_issue_key")
    private String jiraIssueKey;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    @JsonProperty("created_at")
    private LocalDateTime createdAt;
}
