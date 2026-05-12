package com.autoqa.backend.domain.qa.service;

import com.autoqa.backend.domain.qa.dto.response.ScenarioDescription;
import com.autoqa.backend.domain.qa.dto.response.ScenarioListResponse;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * AI 워커가 채워둔 Redis 시나리오를 사용자 검토용으로 정제해 반환한다.
 *
 * 입력 키: qa:scenarios:{reportId}:scenarios — JSON 배열 (worker 호환 raw 형식)
 * 출력: 시나리오마다 scenarioId / title / 정제된 steps 만 노출.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaScenarioQueryService {

    private static final String SCENARIOS_KEY_FORMAT = "qa:scenarios:%s:scenarios";

    private static final TypeReference<List<Map<String, Object>>> SCENARIO_LIST_TYPE =
            new TypeReference<>() {};

    private final StringRedisTemplate stringRedisTemplate;
    private final ObjectMapper objectMapper;
    private final QaRedisStateService redisStateService;
    private final GmsDescriptionService gmsDescriptionService;

    public ScenarioListResponse getScenarios(String reportId) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);

        String scenariosKey = String.format(SCENARIOS_KEY_FORMAT, reportId);
        String scenariosJson = stringRedisTemplate.opsForValue().get(scenariosKey);
        if (scenariosJson == null) {
            throw new EntityNotFoundException(
                    "Scenarios not found in Redis: reportId=" + reportId);
        }

        List<Map<String, Object>> rawScenarios;
        try {
            rawScenarios = objectMapper.readValue(scenariosJson, SCENARIO_LIST_TYPE);
        } catch (Exception e) {
            throw new RuntimeException("Failed to parse scenarios JSON: " + e.getMessage(), e);
        }

        Map<String, ScenarioDescription> descBy = indexByScenarioId(gmsDescriptionService.loadCached(reportId));

        List<ScenarioListResponse.ScenarioItem> items = new ArrayList<>(rawScenarios.size());
        for (Map<String, Object> scenario : rawScenarios) {
            String scenarioId = asString(scenario.get("scenarioId"));
            List<ScenarioListResponse.StepView> steps = mergeAndProjectSteps(scenario);
            ScenarioDescription desc = descBy.get(scenarioId);
            items.add(ScenarioListResponse.ScenarioItem.builder()
                    .scenarioId(scenarioId)
                    .title(asString(scenario.get("title")))
                    .stepCount(steps.size())
                    .steps(steps)
                    .summary(desc == null ? null : desc.summary())
                    .stepDescriptions(desc == null ? null : desc.stepDescriptions())
                    .build());
        }

        boolean descriptionsReady = !descBy.isEmpty() && descBy.size() >= items.size();

        return ScenarioListResponse.builder()
                .reportId(reportId)
                .status(state.getStatus())
                .scenarioCount(items.size())
                .scenarios(items)
                .descriptionsReady(descriptionsReady)
                .build();
    }

    /** preconditions + steps 를 순서대로 합쳐 type 별 핵심 값만 추출한 StepView 리스트 반환. */
    private List<ScenarioListResponse.StepView> mergeAndProjectSteps(Map<String, Object> scenario) {
        List<ScenarioListResponse.StepView> result = new ArrayList<>();
        appendProjected(result, scenario.get("preconditions"));
        appendProjected(result, scenario.get("steps"));
        return result;
    }

    @SuppressWarnings("unchecked")
    private void appendProjected(List<ScenarioListResponse.StepView> sink, Object stepList) {
        if (!(stepList instanceof List<?> list)) return;
        for (Object o : list) {
            if (o instanceof Map<?, ?> m) {
                sink.add(projectStep((Map<String, Object>) m));
            }
        }
    }

    private ScenarioListResponse.StepView projectStep(Map<String, Object> step) {
        String type = asString(step.get("type"));
        ScenarioListResponse.StepView.StepViewBuilder b = ScenarioListResponse.StepView.builder()
                .type(type);

        if (type == null) return b.build();

        switch (type) {
            case "goto" -> b.url(asString(step.get("url")));
            case "fill", "select" -> {
                Object input = step.get("input");
                if (input instanceof Map<?, ?> in) {
                    Object v = in.get("valueTemplate");
                    if (v == null) v = in.get("value");
                    b.value(asString(v));
                }
            }
            case "press" -> b.key(asString(step.get("key")));
            case "waitFor" -> {
                Object waitFor = step.get("waitFor");
                if (waitFor instanceof Map<?, ?> w) {
                    b.kind(asString(w.get("kind")));
                }
            }
            case "capture" -> {
                Object capture = step.get("capture");
                if (capture instanceof Map<?, ?> c) {
                    b.kind(asString(c.get("kind")));
                }
            }
            case "expect" -> {
                Object assertion = step.get("assertion");
                if (assertion instanceof Map<?, ?> a) {
                    b.matcher(asString(a.get("matcher")));
                    b.value(asString(a.get("value")));
                }
            }
            // click / check / uncheck / scroll / scrollToElement 는 type 만 노출
            default -> { /* no extra fields */ }
        }

        return b.build();
    }

    private String asString(Object v) {
        return v == null ? null : v.toString();
    }

    private Map<String, ScenarioDescription> indexByScenarioId(List<ScenarioDescription> descriptions) {
        Map<String, ScenarioDescription> out = new HashMap<>();
        if (descriptions == null) return out;
        for (ScenarioDescription d : descriptions) {
            if (d != null && d.scenarioId() != null) out.put(d.scenarioId(), d);
        }
        return out;
    }
}
