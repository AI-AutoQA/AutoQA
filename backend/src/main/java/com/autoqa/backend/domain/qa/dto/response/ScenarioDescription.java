package com.autoqa.backend.domain.qa.dto.response;

import java.util.List;

/**
 * GMS 가 자연어로 가공한 시나리오 설명.
 * <p>
 * stepDescriptions 는 입력의 preconditions + steps 를 합친 길이와 같다.
 * 실패 시 summary/stepDescriptions 가 null 이고 error 에 사유.
 */
public record ScenarioDescription(
        String scenarioId,
        String summary,
        List<String> stepDescriptions,
        String error
) {
    public static ScenarioDescription ok(String scenarioId, String summary, List<String> stepDescriptions) {
        return new ScenarioDescription(scenarioId, summary, stepDescriptions, null);
    }

    public static ScenarioDescription fail(String scenarioId, String error) {
        return new ScenarioDescription(scenarioId, null, null, error);
    }
}
