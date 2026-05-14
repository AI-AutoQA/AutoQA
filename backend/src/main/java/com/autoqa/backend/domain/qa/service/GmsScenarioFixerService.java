package com.autoqa.backend.domain.qa.service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import com.autoqa.backend.common.config.property.GmsProperties;
import com.autoqa.backend.infrastructure.aws.S3JsonClient;
import com.autoqa.backend.infrastructure.external.gms.GmsClient;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 시나리오 검증 실패 시 GMS 로 보정하는 서비스 (3차 시도 전용).
 * <p>
 * 1·2차 시도는 AI worker 재호출 ({@link QaScenarioRetryService}). 3차는 비용/시간 절감을 위해
 * AI worker 호출 대신 백엔드가 직접 GMS 에 "실패한 시나리오 + 검증 에러 + 사용 가능한 element 후보"
 * 를 전달해서 보정본을 받아 Redis 의 {@code qa:scenarios:{reportId}:scenarios} 를 덮어쓴다.
 * 그 후 호출자가 재검증한다.
 * <p>
 * 토큰 최적화:
 *   - 시나리오 단위 에러 (정규식 {@code [scenario {id}]}) 에서 scenarioId 추출 → 실패한 것만 GMS 에 보냄.
 *   - 시나리오마다 병렬 호출.
 *   - response_format json_object 강제 → 출력 토큰 최소.
 *   - element 후보는 시나리오에 등장하는 nodeId + 같은 role 의 후보 element 만 (페이지 전체 X).
 *     → 페이지가 500 elements 여도 시나리오당 ~30개로 압축.
 * <p>
 * nodeId 정확도:
 *   - validator 와 동일한 source ({@code state.analysisS3Url}) 의 elements 를 슬림화해서 전달.
 *   - 시스템 프롬프트에서 "available_elements 안의 nodeId 만 선택" 강제 → GMS 가 추측 nodeId 생성 차단.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class GmsScenarioFixerService {

    private static final int CONCURRENCY = 10;
    private static final long PER_CALL_TIMEOUT_SEC = 60;
    private static final String SCENARIOS_KEY_FORMAT = "qa:scenarios:%s:scenarios";

    private static final Pattern SCENARIO_ID_PATTERN = Pattern.compile("\\[scenario ([^\\]]+)\\]");

    /** 시나리오 1개당 GMS 에 전달할 element 후보의 최대 수. */
    private static final int MAX_ELEMENTS_PER_SCENARIO = 30;
    /** 시나리오에 등장한 actionType 마다 추가로 포함할 후보 element 수. */
    private static final int CANDIDATES_PER_ACTION = 8;

    /**
     * step.type → element.actionType 후보군.
     * 시나리오의 nodeId 가 elementMap 에 없는 경우 (잘못된 nodeId) 에도 step type 만으로
     * 적절한 후보 element 를 모아 GMS 에 전달하기 위함.
     */
    private static final Map<String, List<String>> STEP_TYPE_TO_ACTIONS = Map.of(
            "click", List.of("click", "navigate", "toggle"),
            "fill", List.of("fill"),
            "press", List.of("fill"),
            "check", List.of("toggle"),
            "select", List.of("toggle")
    );

    private static final String SYSTEM_PROMPT = """
            QA 시나리오 JSON 한 개와 검증 에러 목록, 그 시나리오의 페이지에서 사용 가능한
            element 목록 (available_elements) 을 받는다.
            에러를 모두 해결한 시나리오 JSON 객체 하나만 그대로 반환한다.

            절대 규칙:
            - 에러 목록에 명시된 step / 필드는 반드시 수정. 이게 이 작업의 목적이다.
              예: 에러가 'step[s1] targetRef.nodeId "X" does not exist' 면 그 step 의 targetRef.nodeId 를 반드시 교체.
              에러를 무시하고 원본 nodeId 를 그대로 두는 것은 실패다.
            - 동시에, 에러 목록에 지목되지 않은 step / 필드는 원본 그대로 둘 것.
              에러와 무관한 step 에 새 필드 (targetRef 등) 를 추가하지 말 것.
            - targetRef.nodeId 를 교체할 때는 반드시 available_elements 안의 nodeId 중에서만 선택.
              available_elements 에 없는 nodeId 를 추측해서 만들지 말 것.
            - 의미상 정확히 맞는 element 가 없으면 step 을 삭제하지 말고, available_elements 중에서
              role/text/category/purpose 가 가장 유사한 element 의 nodeId 를 선택.

            출력 규칙:
            - 출력은 단일 JSON 객체 (시나리오 본체). 다른 설명/주석/배열/래퍼 금지.
            - 원본의 scenarioId, title 은 유지 (수정 금지).

            필드 보정 규칙:
            - 누락된 필수 필드 (scenarioId, title 등) 가 있으면 의미 있는 값으로 채운다.
            - step type 별 필수 필드:
              goto: url
              click / fill: targetRef
              fill: input.value
              expect: assertion.matcher + assertion.value
            - expect step 의 targetRef 규칙:
              - matcher 가 toContainURL / toHaveURL: targetRef 두지 말 것 (페이지 URL 검증이라 element 불필요).
                assertion 에 targetRef 가 이미 있어도 제거.
              - matcher 가 toBeVisible / toContainText / toHaveText / toHaveValue: assertion.targetRef 필수.
            - navigation-capable step (expectedSignals 에 urlChanged 포함, 또는 goto) 이후의 step 은
              이전 페이지의 nodeId 재사용 금지. 페이지 이동 후엔 새 페이지의 element 만 참조 가능
              (이전 페이지 element 가 available_elements 에 있어도 사용 X).
            - timeoutMs 는 양수 (<=120000).
            - data.*, captured.* 참조 (${data.x} 등) 를 사용하면 그 키가 data 객체 또는
              이전 step 의 captured 에 존재해야 한다.
            - 원본 시나리오 의도를 최대한 보존. 에러 해결에 꼭 필요한 부분만 수정.

            available_elements 의 필드 (Playwright analyzer 출력):
              - nodeId: 식별자 (이 값만 시나리오 targetRef.nodeId 에 쓸 수 있음)
              - category: 의미 분류 (link / button / input / tab / login / search / heading / checkbox / nav)
              - actionType: 가능한 동작 (navigate / click / fill / assert / toggle)
              - tag, text, purpose, href: 의미 단서
            매칭 가이드: step.type=click 은 actionType=click 또는 navigate, step.type=fill/press 는
            actionType=fill 인 element 가 1순위 후보.

            예시 (패턴 참고용 — 실제 입력의 nodeId/필드 값은 다름):
            입력:
            {"scenario":{"scenarioId":"ex1","title":"검색 흐름","steps":[
              {"type":"fill","targetRef":{"nodeId":"p001:node-NONEXIST"},"input":{"valueTemplate":"${data.q}"},"stepId":"s1"},
              {"type":"press","targetRef":{"nodeId":"p001:node-NONEXIST"},"key":"Enter","stepId":"s2"},
              {"type":"expect","assertion":{"matcher":"toContainText","value":"${data.q}"},"stepId":"s3"}
            ]},
            "errors":[
              "[scenario ex1] step[s1] targetRef.nodeId \\"p001:node-NONEXIST\\" does not exist in element map",
              "[scenario ex1] step[s2] targetRef.nodeId \\"p001:node-NONEXIST\\" does not exist in element map"
            ],
            "available_elements":[
              {"nodeId":"p001:node-42","category":"search","actionType":"fill","tag":"input","text":"검색"},
              {"nodeId":"p001:node-7","category":"button","actionType":"click","text":"검색버튼"}
            ]}
            출력:
            {"scenarioId":"ex1","title":"검색 흐름","steps":[
              {"type":"fill","targetRef":{"nodeId":"p001:node-42"},"input":{"valueTemplate":"${data.q}"},"stepId":"s1"},
              {"type":"press","targetRef":{"nodeId":"p001:node-42"},"key":"Enter","stepId":"s2"},
              {"type":"expect","assertion":{"matcher":"toContainText","value":"${data.q}"},"stepId":"s3"}
            ]}
            → 핵심: errored step 의 nodeId 가 의미상 맞는 후보로 교체 (fill/press → actionType=fill).
              expect step 의 matcher 는 toContainText 라 targetRef 를 새로 만들지 않고 원본 그대로.
            """;

    private final GmsClient gmsClient;
    private final GmsProperties gmsProperties;
    private final ObjectMapper objectMapper;
    private final StringRedisTemplate stringRedisTemplate;
    private final S3JsonClient s3JsonClient;
    private final QaRedisStateService redisStateService;
    private final ExecutorService executor = Executors.newFixedThreadPool(CONCURRENCY);

    /**
     * Redis 의 시나리오 배열을 보정해서 덮어쓴다.
     * <p>
     * 동작:
     *   1. validation errors 에서 scenarioId 단위로 그룹핑.
     *   2. analysisReport (validator 와 동일 source) 다운로드 → element 슬림화.
     *   3. 각 실패 시나리오에 대해 GMS 보정 호출 (병렬). 시나리오마다 관련 element 후보만 전달.
     *   4. 보정 성공한 시나리오는 원본 배열에서 교체, 나머지는 그대로 유지.
     *   5. Redis 덮어쓰기.
     *
     * @throws IllegalStateException scenarioId 단위로 그룹핑 가능한 에러가 하나도 없을 때 (suite-level only).
     */
    public void fixInRedis(String reportId, List<String> validationErrors) {
        Map<String, List<String>> errorsByScenario = groupErrorsByScenario(validationErrors);
        if (errorsByScenario.isEmpty()) {
            throw new IllegalStateException(
                    "GMS fix not applicable — no scenario-level errors in validation result");
        }

        String key = String.format(SCENARIOS_KEY_FORMAT, reportId);
        String scenariosJson = stringRedisTemplate.opsForValue().get(key);
        if (scenariosJson == null || scenariosJson.isBlank()) {
            throw new IllegalStateException("Scenarios not found in Redis: " + key);
        }

        JsonNode parsed;
        try {
            parsed = objectMapper.readTree(scenariosJson);
        } catch (Exception e) {
            throw new IllegalStateException("Scenarios JSON parse failed: " + e.getMessage(), e);
        }
        if (!(parsed instanceof ArrayNode original)) {
            throw new IllegalStateException("Scenarios JSON is not an array: " + key);
        }

        // analysisReport (validator 와 동일 source) → element 슬림화. 한 번만 로드해서 모든 시나리오에 재사용.
        List<Map<String, Object>> allElements = loadSlimElements(reportId);

        Map<String, JsonNode> fixed = new ConcurrentHashMap<>();
        List<CompletableFuture<Void>> futures = new ArrayList<>();
        for (JsonNode scenario : original) {
            String scenarioId = scenario.path("scenarioId").asText(null);
            if (scenarioId == null || !errorsByScenario.containsKey(scenarioId)) continue;
            List<String> scenarioErrors = errorsByScenario.get(scenarioId);
            futures.add(CompletableFuture.runAsync(() -> {
                List<Map<String, Object>> relevant = pickRelevantElements(scenario, allElements);
                JsonNode out = fixOne(scenarioId, scenario, scenarioErrors, relevant);
                if (out != null) fixed.put(scenarioId, out);
            }, executor));
        }

        for (CompletableFuture<Void> f : futures) {
            try {
                f.get(PER_CALL_TIMEOUT_SEC, TimeUnit.SECONDS);
            } catch (Exception e) {
                log.warn("GMS fix task failed/timed out: reportId={}, reason={}", reportId, e.getMessage());
            }
        }

        if (fixed.isEmpty()) {
            throw new IllegalStateException("GMS fix produced no usable result for any scenario");
        }

        ArrayNode merged = mergeFixed(original, fixed);
        try {
            stringRedisTemplate.opsForValue().set(key, objectMapper.writeValueAsString(merged));
        } catch (Exception e) {
            throw new IllegalStateException("Failed to write fixed scenarios to Redis: " + e.getMessage(), e);
        }

        log.info("GMS scenario fix applied: reportId={}, fixedCount={}, totalFailed={}, elementsCount={}",
                reportId, fixed.size(), errorsByScenario.size(), allElements.size());
    }

    // ── analysisReport → 슬림 element 리스트 ────────────────────────────────────

    /**
     * analysisReport (Playwright analyzer 결과) 를 S3 에서 다운로드 → elements 배열 슬림화.
     * validator 가 elementMap 만들 때와 동일한 source. 그래서 fix 후 재검증에서 nodeId 가 일관되게 매칭됨.
     * <p>
     * 실패해도 빈 리스트 반환 (GMS 가 nodeId 제약 없이 보정 시도 — fallback). 정상 환경에선 거의 항상 로드 성공.
     */
    private List<Map<String, Object>> loadSlimElements(String reportId) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null || state.getAnalysisS3Url() == null) {
            log.warn("analysisS3Url missing — proceeding without element map: reportId={}", reportId);
            return List.of();
        }
        try {
            JsonNode report = s3JsonClient.downloadJson(state.getAnalysisS3Url());
            JsonNode elements = report.path("elements");
            if (!elements.isArray()) return List.of();
            List<Map<String, Object>> out = new ArrayList<>();
            for (JsonNode el : elements) {
                Map<String, Object> slim = slimifyElement(el);
                if (slim.containsKey("nodeId")) out.add(slim);
            }
            log.info("Slim elements loaded for GMS fix: reportId={}, count={}", reportId, out.size());
            return out;
        } catch (Exception e) {
            log.warn("Failed to load analysisReport — proceeding without element map: reportId={}, reason={}",
                    reportId, e.getMessage());
            return List.of();
        }
    }

    /** element 에서 식별/매칭에 필요한 필드만 추출. 좌표/스타일/xpath 등 무거운 필드 제거.
     *  Playwright analyzer 결과의 실제 필드명 기준 (category / actionType / purpose / tag / href). */
    private Map<String, Object> slimifyElement(JsonNode el) {
        Map<String, Object> out = new LinkedHashMap<>();
        String nodeId = firstNonBlank(
                textOrNull(el.path("qualifiedId")),
                textOrNull(el.path("id")),
                textOrNull(el.path("nodeId"))
        );
        if (nodeId != null) out.put("nodeId", nodeId);
        putIf(out, "category", textOrNull(el.path("category")));
        putIf(out, "actionType", textOrNull(el.path("actionType")));
        putIf(out, "tag", textOrNull(el.path("tag")));
        putIf(out, "text", textOrNull(el.path("text")));
        putIf(out, "purpose", textOrNull(el.path("purpose")));
        putIf(out, "href", textOrNull(el.path("href")));
        // role / ariaLabel 은 일부 element 에만 있어서 있으면 보존
        putIf(out, "role", textOrNull(el.path("role")));
        putIf(out, "ariaLabel", textOrNull(el.path("ariaLabel")));
        putIf(out, "page", firstNonBlank(
                textOrNull(el.path("url")),
                textOrNull(el.path("pageUrl"))
        ));
        return out;
    }

    // ── 시나리오 컨텍스트 기반 element 필터링 ──────────────────────────────────

    /**
     * 시나리오 fix 시 GMS 에 전달할 element 후보 선정.
     * <p>
     * 1) 시나리오의 step 들에 등장하는 nodeId 의 element (있다면 — 잘못된 nodeId 는 매칭 실패).
     * 2) 매칭된 element 의 actionType + 시나리오 step.type 에서 추정한 actionType 후보군.
     *    → invalid nodeId (예: WRONG999) 만 있는 시나리오라도 step type 으로 fallback 후보 확보.
     * 3) 각 actionType 별로 {@link #CANDIDATES_PER_ACTION} 개씩 추가.
     * 4) 전체 {@link #MAX_ELEMENTS_PER_SCENARIO} 로 cap.
     */
    private List<Map<String, Object>> pickRelevantElements(JsonNode scenario,
                                                           List<Map<String, Object>> allElements) {
        if (allElements.isEmpty()) return List.of();

        Map<String, Map<String, Object>> byNodeId = new LinkedHashMap<>();
        for (Map<String, Object> el : allElements) {
            Object id = el.get("nodeId");
            if (id != null) byNodeId.putIfAbsent(id.toString(), el);
        }

        Set<String> usedNodeIds = new LinkedHashSet<>();
        Set<String> stepTypes = new LinkedHashSet<>();
        collectStepInfo(scenario.path("preconditions"), usedNodeIds, stepTypes);
        collectStepInfo(scenario.path("steps"), usedNodeIds, stepTypes);

        Set<String> selectedIds = new LinkedHashSet<>();
        Set<String> actionsSeen = new LinkedHashSet<>();

        for (String id : usedNodeIds) {
            Map<String, Object> el = byNodeId.get(id);
            if (el == null) continue;
            selectedIds.add(id);
            Object action = el.get("actionType");
            if (action != null) actionsSeen.add(action.toString());
        }

        // step type 기반 actionType fallback — invalid nodeId 만 있는 시나리오에서도 후보 확보
        for (String stepType : stepTypes) {
            List<String> mapped = STEP_TYPE_TO_ACTIONS.get(stepType);
            if (mapped != null) actionsSeen.addAll(mapped);
        }

        for (String action : actionsSeen) {
            int added = 0;
            for (Map<String, Object> el : allElements) {
                if (added >= CANDIDATES_PER_ACTION) break;
                Object idObj = el.get("nodeId");
                if (idObj == null) continue;
                String id = idObj.toString();
                if (selectedIds.contains(id)) continue;
                if (action.equals(el.get("actionType"))) {
                    selectedIds.add(id);
                    added++;
                }
            }
        }

        List<Map<String, Object>> out = new ArrayList<>();
        for (String id : selectedIds) {
            if (out.size() >= MAX_ELEMENTS_PER_SCENARIO) break;
            Map<String, Object> el = byNodeId.get(id);
            if (el != null) out.add(el);
        }
        return out;
    }

    private void collectStepInfo(JsonNode arr, Set<String> nodeIds, Set<String> stepTypes) {
        if (!arr.isArray()) return;
        for (JsonNode step : arr) {
            String type = textOrNull(step.path("type"));
            if (type != null) stepTypes.add(type);
            String id1 = textOrNull(step.path("targetRef").path("nodeId"));
            if (id1 != null) nodeIds.add(id1);
            String id2 = textOrNull(step.path("assertion").path("targetRef").path("nodeId"));
            if (id2 != null) nodeIds.add(id2);
        }
    }

    // ── GMS 호출 ─────────────────────────────────────────────────────────────

    private JsonNode fixOne(String scenarioId,
                            JsonNode scenario,
                            List<String> scenarioErrors,
                            List<Map<String, Object>> availableElements) {
        Map<String, Object> userInput = new LinkedHashMap<>();
        userInput.put("scenario", scenario);
        userInput.put("errors", scenarioErrors);
        userInput.put("available_elements", availableElements);

        String userPrompt;
        try {
            userPrompt = objectMapper.writeValueAsString(userInput);
        } catch (Exception e) {
            log.warn("GMS fix input serialize failed: scenarioId={}, reason={}", scenarioId, e.getMessage());
            return null;
        }

        String content;
        try {
            // temperature 는 default (null → 1.0). gpt-5 계열은 비-default temperature 거부 (400 Bad Request).
            content = gmsClient.chatJson(SYSTEM_PROMPT, userPrompt, gmsProperties.getFixModel(), null);
        } catch (Exception e) {
            log.warn("GMS fix call failed: scenarioId={}, reason={}", scenarioId, e.getMessage());
            return null;
        }

        JsonNode out;
        try {
            out = objectMapper.readTree(content);
        } catch (Exception e) {
            log.warn("GMS fix response parse failed: scenarioId={}, reason={}", scenarioId, e.getMessage());
            return null;
        }
        if (!out.isObject()) {
            log.warn("GMS fix response is not an object: scenarioId={}", scenarioId);
            return null;
        }
        // 원본 scenarioId 보존 — GMS 가 실수로 바꿔도 강제 복원
        ((ObjectNode) out).put("scenarioId", scenarioId);
        return out;
    }

    private Map<String, List<String>> groupErrorsByScenario(List<String> errors) {
        Map<String, List<String>> map = new LinkedHashMap<>();
        if (errors == null) return map;
        for (String e : errors) {
            if (e == null) continue;
            Matcher m = SCENARIO_ID_PATTERN.matcher(e);
            if (m.find()) {
                map.computeIfAbsent(m.group(1), k -> new ArrayList<>()).add(e);
            }
        }
        return map;
    }

    private ArrayNode mergeFixed(ArrayNode original, Map<String, JsonNode> fixed) {
        ArrayNode merged = objectMapper.createArrayNode();
        for (JsonNode scenario : original) {
            String id = scenario.path("scenarioId").asText(null);
            if (id != null && fixed.containsKey(id)) {
                merged.add(fixed.get(id));
            } else {
                merged.add(scenario);
            }
        }
        return merged;
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    private void putIf(Map<String, Object> map, String key, String value) {
        if (value != null && !value.isBlank()) map.put(key, value);
    }

    private String textOrNull(JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) return null;
        if (!node.isValueNode()) return null;
        String s = node.asText();
        return s.isBlank() ? null : s;
    }

    private String firstNonBlank(String... values) {
        for (String v : values) if (v != null && !v.isBlank()) return v;
        return null;
    }

    @PreDestroy
    void shutdown() {
        executor.shutdown();
    }
}
