package com.autoqa.backend.domain.qa.service;

import com.autoqa.backend.domain.qa.dto.request.ScenarioAddRequest;
import com.autoqa.backend.domain.qa.dto.response.ScenarioAddResponse;
import com.autoqa.backend.infrastructure.external.gms.GmsClient;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.Map;

/**
 * 사용자 자연어 → GMS → example.json 양식의 시나리오 → Redis 버퍼.
 * scenarioId 는 GMS 가 생성하지 않고 백엔드(GmsScenarioBufferService)가 부여한다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaScenarioPromptService {

    private final GmsClient gmsClient;
    private final GmsScenarioBufferService bufferService;
    private final ObjectMapper objectMapper;

    /**
     * GMS 출력 → category 필드 → scenarioId 카테고리 코드 매핑.
     */
    private static final Map<String, String> CATEGORY_CODE_MAP = Map.of(
        "smoke", "SMOKE",
        "regression", "REGRE",
        "e2e", "E2E",
        "authSensitive", "AUTHS",
        "user", "USER"
    );

    /**
     * scenarioId 카테고리 코드 → stepId prefix (preconditions 제외).
     */
    private static final Map<String, String> CATEGORY_STEP_PREFIX = Map.of(
        "SMOKE", "s",
        "REGRE", "r",
        "E2E", "e",
        "AUTHS", "a",
        "USER", "u"
    );

    private static final String SYSTEM_PROMPT = """
        너는 QA 자동화 시나리오를 JSON 으로 만드는 어시스턴트다.
        사용자의 자연어 설명을 받아 example.json 의 scenarios[i] 한 항목 형태로 JSON 을 1건 생성하라.
        JSON 외 다른 텍스트(설명, 마크다운, 코드블록, 따옴표 감쌈 등)는 절대 출력하지 마라.

        ━━━ 출력 스키마 (필수 키) ━━━
        {
          "title": string,                       // 한국어, 간결
          "description": string,                 // 한국어, 1~2 문장
          "category": "smoke" | "regression" | "e2e" | "authSensitive" | "user",
          "priority": "P0" | "P1" | "P2",
          "tags": [string, ...],                 // 예: ["@smoke", "@h1"]
          "data": {},                            // 빈 객체 권장
          "preconditions": [step, ...],          // 보통 첫 항목은 goto
          "steps": [step, ...],
          "reasoning": string                    // 사용자의 자연어 의도를 요약
        }

        중요:
        - "scenarioId" 키는 절대 출력하지 마라. 백엔드가 부여한다.

        ━━━ stepId 규칙 ━━━
        - preconditions 의 stepId 는 "pre-1", "pre-2", ...
        - steps 의 stepId 는 카테고리 prefix + 1부터 연속 정수:
            smoke→s, regression→r, e2e→e, authSensitive→a, user→u
          예) category=smoke 이면 "s1", "s2", "s3" ...

        ━━━ step.type 화이트리스트 (12종) ━━━
        goto, fill, click, expect, capture, scroll, scrollToElement, waitFor, select, check, uncheck, press

        각 type 의 필수 필드:
          goto:            { url, timeoutMs?, waitUntil? }
          fill:            { targetRef:{nodeId}, input:{valueTemplate}, timeoutMs?, expectedSignals? }
          click:           { targetRef:{nodeId}, expectedSignals?, timeoutMs? }
          expect:          { assertion:{matcher,...}, targetRef?, timeoutMs? }
          capture:         { targetRef:{nodeId}, capture:{kind, saveAs?}, timeoutMs? }
          scroll:          { scroll:{direction, pixels}, timeoutMs? }
          scrollToElement: { targetRef:{nodeId}, timeoutMs? }
          waitFor:         { targetRef?, waitFor:{kind, ms?}, timeoutMs? }
          select:          { targetRef:{nodeId}, input:{value}, timeoutMs? }
          check:           { targetRef:{nodeId}, timeoutMs? }
          uncheck:         { targetRef:{nodeId}, timeoutMs? }
          press:           { key, targetRef?, timeoutMs? }

        ━━━ matcher 화이트리스트 (expect.assertion.matcher) ━━━
        toHaveURL, toContainURL, toBeVisible, toBeHidden, toHaveText, toContainText,
        toHaveValue, toHaveAttribute, toHaveCountGreaterThan, toChangeFromStored,
        textOrAriaStateChanged, toHaveScrollYLessThanOrEqual, toSatisfyAny

        ━━━ expectedSignals 타입 화이트리스트 ━━━
        urlChanged, urlChangedOptional, networkRequest, popupOpened, popupUrlContains,
        domChanged, domChangedOptional, scrollChanged, elementVisible
        형식: [{"type":"urlChanged", "required": true}]

        ━━━ capture.kind 화이트리스트 ━━━
        text, innerText, textContent, value, attribute, aria, screenshot, url, scrollY, visible

        ━━━ targetRef.nodeId 규칙 (절대 위반 금지) ━━━
        - 사용자가 자연어로 nodeId 를 알 수 없으므로, **사용자 입력에 명시적 nodeId 가 없으면**
          targetRef 를 필요로 하는 모든 step 을 사용하지 마라:
            금지: click / fill / select / check / uncheck / scrollToElement / capture
            권장: goto / expect(matcher=toContainURL,toHaveURL) / waitFor(kind=timeout) /
                  scroll / press(targetRef 없이)
        - capture step 은 qa-step-contract 상 targetRef 가 필수다. 따라서 nodeId 없이는
          kind=url 이나 kind=scrollY 라 해도 capture step 자체를 만들지 마라.
          URL 변경 검증은 expect + toContainURL 로 대체하라.
        - 부득이 element-scoped step 을 써야 하면 사용자 입력에서 직접 명시된 nodeId 만
          그대로 적어라. 임의로 만들어내지 마라.

        ━━━ 기타 ━━━
        - goto 의 url 은 path-only ("/...")로 통일. 절대 URL 금지.
        - goto step 에는 expectedSignals 를 붙이지 마라 (qa-step-contract 의 optionalFields 에 없음).
        - timeoutMs 는 합리적 기본값 (5000~15000) 권장.
        - "name" 필드는 step type 명시 ("goto step", "expect step" 등). 선택.
        - tags 는 카테고리에 맞춰 1~3개. 예: smoke 라면 ["@smoke"].
        - 스텝 개수는 preconditions+steps 합쳐 최소 1, 최대 12.
        """;

    public ScenarioAddResponse addScenario(String reportId, ScenarioAddRequest req) {
        log.info("GMS scenario add - reportId={}, promptLen={}", reportId, req.getUserPrompt().length());

        String json = gmsClient.chatJson(SYSTEM_PROMPT, req.getUserPrompt());

        JsonNode parsed;
        try {
            parsed = objectMapper.readTree(json);
        } catch (Exception e) {
            log.error("GMS 응답 파싱 실패: reportId={}, raw={}", reportId, json, e);
            throw new IllegalStateException("GMS 응답을 JSON 으로 파싱할 수 없습니다: " + e.getMessage(), e);
        }

        if (!(parsed instanceof ObjectNode obj)) {
            throw new IllegalStateException("GMS 응답이 JSON object 가 아닙니다. raw=" + json);
        }

        String category = obj.path("category").asText("user");
        String categoryCode = CATEGORY_CODE_MAP.getOrDefault(category, "USER");

        validateScenarioShape(obj, json);
        ensureStepIdConvention(obj, categoryCode);
        obj.remove("scenarioId"); // GMS 가 임의로 넣었으면 제거

        String scenarioId = bufferService.appendScenario(reportId, categoryCode, obj);

        return ScenarioAddResponse.builder()
            .scenarioId(scenarioId)
            .status("READY")
            .build();
    }

    private void validateScenarioShape(ObjectNode obj, String rawJson) {
        if (!obj.hasNonNull("title")) {
            throw new IllegalStateException("GMS 응답에 title 이 없습니다. raw=" + rawJson);
        }
        boolean hasPre = obj.path("preconditions").isArray() && obj.path("preconditions").size() > 0;
        boolean hasSteps = obj.path("steps").isArray() && obj.path("steps").size() > 0;
        if (!hasPre && !hasSteps) {
            throw new IllegalStateException("GMS 응답에 preconditions/steps 둘 다 비어 있습니다. raw=" + rawJson);
        }
    }

    /**
     * GMS 가 stepId 를 다르게 매겼으면 카테고리 prefix 규칙으로 강제 정렬.
     */
    private void ensureStepIdConvention(ObjectNode obj, String categoryCode) {
        String prefix = CATEGORY_STEP_PREFIX.getOrDefault(categoryCode, "u");
        renumber(obj, "preconditions", "pre-");
        renumber(obj, "steps", prefix);
    }

    private void renumber(ObjectNode obj, String arrayField, String prefix) {
        JsonNode arr = obj.get(arrayField);
        if (arr == null || !arr.isArray()) return;
        int i = 1;
        for (JsonNode step : arr) {
            if (step instanceof ObjectNode so) {
                String newId = prefix.equals("pre-") ? "pre-" + i : prefix + i;
                so.put("stepId", newId);
            }
            i++;
        }
    }
}
