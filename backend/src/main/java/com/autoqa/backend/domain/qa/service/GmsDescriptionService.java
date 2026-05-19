package com.autoqa.backend.domain.qa.service;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.response.ScenarioDescription;
import com.autoqa.backend.infrastructure.external.gms.GmsClient;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 시나리오를 GMS(GPT-5-mini)에 보내 사람이 이해할 수 있는 자연어로 풀어쓰는 서비스.
 * <p>
 * 토큰 절감을 위해 시나리오 JSON 을 슬림화(핵심 필드만 추출)해서 전달.
 * 시나리오 단위 병렬 호출 (동시 5개 제한).
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class GmsDescriptionService {

    private static final int CONCURRENCY = 30;
    private static final long PER_CALL_TIMEOUT_SEC = 30;
    private static final long DESCRIPTIONS_TTL_HOURS = 24;
    private static final String SCENARIOS_KEY_FORMAT    = "qa:scenarios:%s:scenarios";
    private static final String DESCRIPTIONS_KEY_FORMAT = "qa:scenarios:%s:descriptions";

    private static final TypeReference<List<ScenarioDescription>> DESC_LIST_TYPE = new TypeReference<>() {};

    private static final String SYSTEM_PROMPT = """
            QA 시나리오 JSON 을 한국어 자연어로 변환. 다음 JSON 만 반환:
            {"summary":"<시나리오 요약>","stepDescriptions":["<step1>","<step2>",...]}

            규칙:
            - 한국어 존댓말. summary 는 "이 시나리오는"으로 시작.
            - stepDescriptions 길이 = preconditions + steps 개수 (정확히 일치).
            - title 에 따옴표로 강조된 텍스트가 있으면 요소 이름으로 사용.
            - step type 별 표현:
              goto → "<URL>로 이동합니다"
              waitFor → "요소가 표시될 때까지 기다립니다"
              scrollToElement → "요소 위치로 스크롤합니다"
              click → "<요소>를 클릭합니다"
              fill → "<요소>에 <값>을 입력합니다"
              press → "<key> 키를 누릅니다"
              expect → matcher 에 따라 "...인지 확인합니다"
                  toBeVisible: "요소가 보이는지"
                  toContainURL/toHaveURL: "URL 이 <value> 를 포함하는지"
                  toContainText/toHaveText: "텍스트가 <value> 인지"
                  toHaveValue: "값이 <value> 인지"
            - 기술 용어 (nodeId, targetRef, matcher 등) 노출 금지.
            """;

    private final GmsClient gmsClient;
    private final ObjectMapper objectMapper;
    private final StringRedisTemplate stringRedisTemplate;
    private final SimpMessagingTemplate messagingTemplate;
    private final ExecutorService executor = Executors.newFixedThreadPool(CONCURRENCY);

    /**
     * 비동기 가공 — 호출자에게 즉시 리턴하고 별도 스레드에서 GMS 호출 + Redis 저장.
     * 완료/실패 시 /topic/qa/report/{reportId}/scenarios-description 으로 WS 발행.
     * 프론트는 그 이벤트 받고 /scenarios-preview 재호출.
     */
    public void describeAndCacheAsync(String reportId) {
        CompletableFuture.runAsync(() -> {
            long t0 = System.currentTimeMillis();
            try {
                List<ScenarioDescription> result = describeAndCache(reportId);
                int failed = (int) result.stream().filter(d -> d.error() != null).count();
                long elapsed = System.currentTimeMillis() - t0;
                publishReady(reportId, result.size(), failed, elapsed);
                log.info("describeAndCacheAsync done: reportId={}, total={}, failed={}, elapsed={}ms",
                        reportId, result.size(), failed, elapsed);
            } catch (Exception e) {
                long elapsed = System.currentTimeMillis() - t0;
                log.error("describeAndCacheAsync failed: reportId={}, elapsed={}ms, reason={}",
                        reportId, elapsed, e.getMessage(), e);
                publishFailed(reportId, e.getMessage(), elapsed);
            }
        }, executor);
    }

    private void publishReady(String reportId, int total, int failed, long elapsedMs) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("eventType", "SCENARIO_DESCRIPTION_READY");
        payload.put("reportId", reportId);
        payload.put("total", total);
        payload.put("failed", failed);
        payload.put("elapsedMs", elapsedMs);
        messagingTemplate.convertAndSend("/topic/qa/report/" + reportId + "/scenarios-description", (Object) payload);
    }

    private void publishFailed(String reportId, String reason, long elapsedMs) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("eventType", "SCENARIO_DESCRIPTION_FAILED");
        payload.put("reportId", reportId);
        payload.put("reason", reason);
        payload.put("elapsedMs", elapsedMs);
        messagingTemplate.convertAndSend("/topic/qa/report/" + reportId + "/scenarios-description", (Object) payload);
    }

    /**
     * Redis 에 저장된 시나리오를 로드 → GMS 자연어 가공 → Redis 캐시 저장.
     * GMS 호출 실패 시 캐시 저장 안 함 (해당 시나리오의 description 은 null).
     */
    public List<ScenarioDescription> describeAndCache(String reportId) {
        String scenariosJson = stringRedisTemplate.opsForValue()
                .get(String.format(SCENARIOS_KEY_FORMAT, reportId));
        if (scenariosJson == null || scenariosJson.isBlank()) {
            log.warn("describeAndCache skipped — no scenarios in Redis: reportId={}", reportId);
            return List.of();
        }
        JsonNode scenarios;
        try {
            scenarios = objectMapper.readTree(scenariosJson);
        } catch (Exception e) {
            log.warn("describeAndCache skipped — scenarios JSON parse failed: reportId={}, reason={}",
                    reportId, e.getMessage());
            return List.of();
        }
        List<ScenarioDescription> descriptions = describeAll(scenarios);
        cache(reportId, descriptions);
        long failed = descriptions.stream().filter(d -> d.error() != null).count();
        log.info("describeAndCache done: reportId={}, total={}, failed={}", reportId, descriptions.size(), failed);
        return descriptions;
    }

    /** Redis 의 description 캐시 조회. 없으면 빈 리스트. */
    public List<ScenarioDescription> loadCached(String reportId) {
        String json = stringRedisTemplate.opsForValue()
                .get(String.format(DESCRIPTIONS_KEY_FORMAT, reportId));
        if (json == null || json.isBlank()) return Collections.emptyList();
        try {
            return objectMapper.readValue(json, DESC_LIST_TYPE);
        } catch (Exception e) {
            log.debug("description cache parse failed: reportId={}, reason={}", reportId, e.getMessage());
            return Collections.emptyList();
        }
    }

    public boolean hasCached(String reportId) {
        String json = stringRedisTemplate.opsForValue()
                .get(String.format(DESCRIPTIONS_KEY_FORMAT, reportId));
        return json != null && !json.isBlank();
    }

    /** 특정 scenarioId 의 description 만 제거하고 다시 저장. 시나리오 삭제 동기화에 사용. */
    public void removeFromCache(String reportId, String scenarioId) {
        List<ScenarioDescription> cached = new ArrayList<>(loadCached(reportId));
        if (cached.isEmpty()) return;
        boolean removed = cached.removeIf(d -> scenarioId != null && scenarioId.equals(d.scenarioId()));
        if (removed) cache(reportId, cached);
    }

    private void cache(String reportId, List<ScenarioDescription> descriptions) {
        try {
            String json = objectMapper.writeValueAsString(descriptions);
            stringRedisTemplate.opsForValue().set(
                    String.format(DESCRIPTIONS_KEY_FORMAT, reportId),
                    json,
                    DESCRIPTIONS_TTL_HOURS,
                    TimeUnit.HOURS);
        } catch (Exception e) {
            log.warn("description cache write failed: reportId={}, reason={}", reportId, e.getMessage());
        }
    }

    public List<ScenarioDescription> describeAll(JsonNode scenarios) {
        if (scenarios == null || !scenarios.isArray() || scenarios.isEmpty()) {
            return List.of();
        }
        List<CompletableFuture<ScenarioDescription>> futures = new ArrayList<>();
        for (JsonNode scenario : scenarios) {
            futures.add(CompletableFuture.supplyAsync(() -> describeOne(scenario), executor));
        }
        List<ScenarioDescription> out = new ArrayList<>();
        for (CompletableFuture<ScenarioDescription> f : futures) {
            try {
                out.add(f.get(PER_CALL_TIMEOUT_SEC, TimeUnit.SECONDS));
            } catch (Exception e) {
                out.add(ScenarioDescription.fail("(unknown)", "GMS describe timeout: " + e.getMessage()));
            }
        }
        return out;
    }

    public ScenarioDescription describeOne(JsonNode scenario) {
        String scenarioId = textOrFallback(scenario.path("scenarioId"), "(unknown)");
        String slim;
        try {
            slim = objectMapper.writeValueAsString(slimify(scenario));
        } catch (Exception e) {
            return ScenarioDescription.fail(scenarioId, "slim serialize failed: " + e.getMessage());
        }
        log.debug("GMS describe scenario {} (slim {} bytes)", scenarioId, slim.length());

        String content;
        try {
            content = gmsClient.chatJson(SYSTEM_PROMPT, slim);
        } catch (Exception e) {
            return ScenarioDescription.fail(scenarioId, "GMS call failed: " + e.getMessage());
        }

        try {
            JsonNode root = objectMapper.readTree(content);
            String summary = textOrFallback(root.path("summary"), null);
            List<String> stepDescriptions = new ArrayList<>();
            JsonNode arr = root.path("stepDescriptions");
            if (arr.isArray()) {
                for (JsonNode s : arr) stepDescriptions.add(s.asText(""));
            }
            if (summary == null || stepDescriptions.isEmpty()) {
                return ScenarioDescription.fail(scenarioId, "GMS response missing summary or stepDescriptions");
            }
            return ScenarioDescription.ok(scenarioId, summary, stepDescriptions);
        } catch (Exception e) {
            return ScenarioDescription.fail(scenarioId, "GMS response parse failed: " + e.getMessage());
        }
    }

    /**
     * 시나리오에서 GMS 의도 파악에 필요한 핵심 필드만 추출. nodeId / tags / 메타 제거.
     * GMS 는 title 의 따옴표 강조 텍스트 ('로그인' 등) 로 요소 의도를 파악한다.
     */
    private Map<String, Object> slimify(JsonNode scenario) {
        Map<String, Object> out = new LinkedHashMap<>();
        putIfPresent(out, "title", scenario.path("title"));
        // data 는 fill step 의 변수 참조 (${data.keyword}) 가 의미 있을 때만 유지
        JsonNode data = scenario.path("data");
        if (data.isObject() && data.size() > 0) {
            putIfPresent(out, "data", data);
        }
        out.put("preconditions", slimifySteps(scenario.path("preconditions")));
        out.put("steps", slimifySteps(scenario.path("steps")));
        return out;
    }

    /** step 에서 GMS 가 자연어 생성에 정말 필요한 필드만 — nodeId 같은 식별자는 제거. */
    private List<Map<String, Object>> slimifySteps(JsonNode steps) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (!steps.isArray()) return out;
        for (JsonNode step : steps) {
            Map<String, Object> s = new LinkedHashMap<>();
            putIfPresent(s, "type", step.path("type"));
            putIfPresent(s, "url", step.path("url"));
            putIfPresent(s, "key", step.path("key"));
            // input.value 는 자연어 설명에 노출됨
            JsonNode input = step.path("input");
            if (input.isObject()) {
                JsonNode v = input.path("valueTemplate");
                if (v.isMissingNode() || v.isNull()) v = input.path("value");
                if (!v.isMissingNode() && !v.isNull()) s.put("value", v.asText());
            }
            // expect: matcher + value 만 (targetRef nodeId 등 제외)
            JsonNode assertion = step.path("assertion");
            if (assertion.isObject()) {
                Map<String, Object> a = new LinkedHashMap<>();
                putIfPresent(a, "matcher", assertion.path("matcher"));
                JsonNode v = assertion.path("value");
                if (v.isValueNode() && !v.isNull()) a.put("value", v.asText());
                if (!a.isEmpty()) s.put("assertion", a);
            }
            // action: capability 명만
            String cap = textOrFallback(step.path("actionRef").path("capability"), null);
            if (cap != null) s.put("capability", cap);
            // scroll: direction + pixels
            JsonNode scroll = step.path("scroll");
            if (scroll.isObject()) {
                Map<String, Object> sc = new LinkedHashMap<>();
                putIfPresent(sc, "direction", scroll.path("direction"));
                putIfPresent(sc, "pixels", scroll.path("pixels"));
                if (!sc.isEmpty()) s.put("scroll", sc);
            }
            out.add(s);
        }
        return out;
    }

    private void putIfPresent(Map<String, Object> map, String key, JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) return;
        if (node.isValueNode()) {
            if (node.isTextual() && node.asText().isEmpty()) return;
            map.put(key, node.isNumber() ? node.numberValue() : node.isBoolean() ? node.booleanValue() : node.asText());
        } else if (node.isArray() || node.isObject()) {
            try {
                map.put(key, objectMapper.convertValue(node, Object.class));
            } catch (Exception ignore) {}
        }
    }

    private String textOrFallback(JsonNode node, String fallback) {
        if (node == null || node.isMissingNode() || node.isNull()) return fallback;
        String s = node.asText();
        return s == null || s.isBlank() ? fallback : s;
    }

    @PreDestroy
    void shutdown() {
        executor.shutdown();
    }
}
