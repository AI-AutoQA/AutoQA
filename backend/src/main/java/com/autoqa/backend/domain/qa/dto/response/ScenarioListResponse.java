package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.Builder;
import lombok.Getter;

import java.util.List;

/**
 * 검토 화면에서 사용자에게 "어떤 시나리오가 어떤 스텝을 포함하는지" 보여주기 위한 응답.
 * Redis qa:scenarios:{reportId}:scenarios 의 raw 시나리오를 사용자 표시용으로 정제.
 *
 * - scenario: scenarioId(삭제 호출용) + title + steps 만
 * - step: type 별 핵심 값만 (targetRef/timeoutMs/expectedSignals 등 내부 필드 제외)
 *   · goto    → url
 *   · fill    → value (input.valueTemplate / input.value)
 *   · select  → value (input.value)
 *   · press   → key
 *   · waitFor → kind (waitFor.kind)
 *   · capture → kind (capture.kind)
 *   · expect  → matcher + value
 *   · click / check / uncheck / scroll / scrollToElement → type 만
 */
@Getter
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
public class ScenarioListResponse {

    private String reportId;
    private String status;
    private Integer scenarioCount;
    private List<ScenarioItem> scenarios;

    /**
     * GMS 자연어 가공 완료 여부.
     * - true: 시나리오 전체의 description 캐시가 준비됨 (모든 ScenarioItem 에 summary/stepDescriptions 채워짐)
     * - false: 가공 진행 중 또는 실패 — 프론트는 WS 토픽 /topic/qa/report/{id}/scenarios-description 구독 후
     *         SCENARIO_DESCRIPTION_READY 이벤트 받으면 본 API 재호출
     */
    private Boolean descriptionsReady;

    @Getter
    @Builder
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public static class ScenarioItem {
        private String scenarioId;
        private String title;
        private Integer stepCount;
        private List<StepView> steps;

        /** GMS 가 자연어로 가공한 시나리오 요약 (1~2문장). 미가공 시 null. */
        private String summary;

        /** GMS 가 자연어로 가공한 step 별 설명. steps 와 같은 길이. 미가공 시 null. */
        private List<String> stepDescriptions;
    }

    @Getter
    @Builder
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public static class StepView {
        private String type;        // 항상
        private String url;         // goto
        private String value;       // fill / select / expect
        private String matcher;     // expect
        private String key;         // press
        private String kind;        // waitFor / capture
    }
}
