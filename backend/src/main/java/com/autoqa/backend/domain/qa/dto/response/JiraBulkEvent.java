package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

/**
 * 일괄 발급 진행률 WS event. 시나리오 1개 끝날 때마다 1번 push,
 * 전체 완료 시 마지막에 summary event (eventType=SUMMARY).
 */
@Getter
@Builder
public class JiraBulkEvent {

    /** SCENARIO_COMPLETED / SUMMARY. */
    @JsonProperty("event_type")
    private String eventType;

    @JsonProperty("scenario_id")
    private Long scenarioId;

    /** SUCCESS / SKIPPED / FAILED — SCENARIO_COMPLETED 일 때만. */
    private String status;

    private String key;
    private String url;
    private String error;

    private int done;
    private int total;

    /** SUMMARY 일 때만 — 전체 종합. */
    @JsonProperty("success_count")
    private Integer successCount;

    @JsonProperty("skipped_count")
    private Integer skippedCount;

    @JsonProperty("failed_count")
    private Integer failedCount;
}
