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

    @Getter
    @Builder
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public static class ScenarioItem {
        private String scenarioId;
        private String title;
        private Integer stepCount;
        private List<StepView> steps;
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
