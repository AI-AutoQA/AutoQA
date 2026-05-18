package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.util.List;

/**
 * Jira 일괄 발급 요청.
 * <p>
 * scenario_ids 명시 시 그 ID 들만, 미명시 시 보고서의 미발급 FAILED/PARTIAL 자동 선택.
 * base_url / project_key / issue_type 은 보고서 첫 발급에만 필수 (qa_report 에 저장됐으면 생략).
 */
@Getter
@Setter
@NoArgsConstructor
public class JiraBulkCreateRequest {

    /** 선택적 — 명시하면 그 시나리오만, 비우면 보고서 전체 실패 자동 선택. */
    @JsonProperty("scenario_ids")
    private List<Long> scenarioIds;

    @JsonProperty("base_url")
    private String baseUrl;

    @JsonProperty("project_key")
    private String projectKey;

    @JsonProperty("issue_type")
    private String issueType;
}
