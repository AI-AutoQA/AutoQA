package com.autoqa.backend.domain.qa.service;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

import org.springframework.core.io.Resource;
import org.springframework.core.io.ResourceLoader;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import com.autoqa.backend.common.config.property.QaDemoProperties;
import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.infrastructure.aws.S3JsonClient;
import com.autoqa.backend.infrastructure.redis.QaPipelineDetailStage;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@Service
@RequiredArgsConstructor
public class QaDemoScenarioFixtureService {

    private static final String META_KEY_FORMAT = "qa:scenarios:%s:meta";
    private static final String SCENARIOS_KEY_FORMAT = "qa:scenarios:%s:scenarios";
    private static final long REDIS_TTL_HOURS = 24;

    private final QaDemoProperties properties;
    private final ResourceLoader resourceLoader;
    private final ObjectMapper objectMapper;
    private final StringRedisTemplate stringRedisTemplate;
    private final QaRedisStateService redisStateService;
    private final QaRedisPublisher redisPublisher;
    private final S3JsonClient s3JsonClient;

    public boolean isEnabled() {
        return properties.isEnabled();
    }

    public void scheduleScenarioGeneration(String reportId, String suiteS3Url, String analysisS3Url, Runnable onFixtureReady) {
        long modelLoadMs = Math.max(0L, properties.getModelLoadDelayMs());
        long scenarioGenMs = Math.max(0L, properties.getScenarioGenerateDelayMs());

        publishProgress(reportId, "SCENARIO_GENERATE_STARTED",
                "시나리오 생성을 시작했습니다.",
                Map.of("modelLoadDelayMs", modelLoadMs,
                        "scenarioGenerateDelayMs", scenarioGenMs,
                        "suiteS3Url", suiteS3Url));

        // 1단계: AI 모델 로드 중
        redisStateService.updateDetailStage(
                reportId,
                QaPipelineDetailStage.AI_SERVER_LOADING,
                "AI 모델을 로드하고 있습니다.",
                "ai-server");

        CompletableFuture.runAsync(() -> {
            try {
                sleepFor(modelLoadMs);

                // 2단계: 시나리오 생성 중
                redisStateService.updateDetailStage(
                        reportId,
                        QaPipelineDetailStage.SCENARIO_GENERATING,
                        "AI 서버에서 시나리오를 생성하고 있습니다.",
                        "ai-server");
                sleepFor(scenarioGenMs);

                writeFixtures(reportId, analysisS3Url);
                publishProgress(reportId, "SCENARIO_GENERATE_FIXTURE_READY",
                        "시나리오 생성 결과를 수신했습니다.",
                        Map.of("suiteS3Url", suiteS3Url));
                onFixtureReady.run();
            } catch (Exception e) {
                log.error("Scenario generation failed: reportId={}, reason={}",
                        reportId, e.getMessage(), e);
                redisStateService.markFailed(reportId, "SCENARIO_GENERATION: " + e.getMessage());
                publishProgress(reportId, "SCENARIO_GENERATE_FAILED",
                        "시나리오 생성에 실패했습니다: " + e.getMessage(),
                        Map.of("errorMessage", e.getMessage()));
            }
        });
    }

    private void sleepFor(long delayMs) {
        if (delayMs <= 0L) {
            return;
        }
        try {
            Thread.sleep(delayMs);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Scenario generation delay interrupted", e);
        }
    }

    private void writeFixtures(String reportId, String analysisS3Url) throws Exception {
        JsonNode meta = readJson(properties.getSuiteMetaPath());
        JsonNode scenarios = buildScenariosFromAnalysis(analysisS3Url);
        if (!meta.isObject()) {
            throw new IllegalStateException("Suite meta must be a JSON object");
        }
        if (!scenarios.isArray()) {
            throw new IllegalStateException("Scenarios must be a JSON array");
        }

        stringRedisTemplate.opsForValue().set(
                String.format(META_KEY_FORMAT, reportId),
                objectMapper.writeValueAsString(meta),
                REDIS_TTL_HOURS,
                TimeUnit.HOURS);
        stringRedisTemplate.opsForValue().set(
                String.format(SCENARIOS_KEY_FORMAT, reportId),
                objectMapper.writeValueAsString(scenarios),
                REDIS_TTL_HOURS,
                TimeUnit.HOURS);

        log.info("Scenario fixtures written: reportId={}, scenarioCount={}", reportId, scenarios.size());
    }

    private JsonNode buildScenariosFromAnalysis(String analysisS3Url) throws Exception {
        if (analysisS3Url == null || analysisS3Url.isBlank()) {
            log.warn("analysisS3Url is missing. Falling back to prepared scenarios.");
            return readJson(properties.getScenariosPath());
        }

        JsonNode analysisReport = s3JsonClient.downloadJson(analysisS3Url);
        ArrayNode elements = analysisReport.withArray("elements");
        if (elements.isEmpty()) {
            log.warn("Analysis report has no elements. Falling back to prepared scenarios: {}", analysisS3Url);
            return readJson(properties.getScenariosPath());
        }

        ArrayNode scenarios = objectMapper.createArrayNode();
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-001", "/", "홈 화면 주요 요소 표시 확인", "홈 화면의 핵심 UI 요소가 정상적으로 표시되는지 확인합니다.", elements, 0);
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-002", "/login", "로그인 화면 주요 요소 표시 확인", "로그인 화면의 핵심 UI 요소가 정상적으로 표시되는지 확인합니다.", elements, 0);
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-003", "/forgot-id", "아이디 찾기 화면 주요 요소 표시 확인", "아이디 찾기 화면의 핵심 UI 요소가 정상적으로 표시되는지 확인합니다.", elements, 0);
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-004", "/signup", "회원가입 화면 주요 요소 표시 확인", "회원가입 화면의 핵심 UI 요소가 정상적으로 표시되는지 확인합니다.", elements, 0);
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-005", "/login", "로그인 화면 보조 요소 표시 확인", "로그인 화면의 보조 UI 요소가 정상적으로 표시되는지 확인합니다.", elements, 1);
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-006", "/signup", "회원가입 화면 보조 요소 표시 확인", "회원가입 화면의 보조 UI 요소가 정상적으로 표시되는지 확인합니다.", elements, 1);
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-007", "/forgot-password", "비밀번호 찾기 화면 주요 요소 표시 확인", "비밀번호 찾기 화면의 핵심 UI 요소가 정상적으로 표시되는지 확인합니다.", elements, 0);
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-008", "/login", "로그인 입력 영역 표시 확인", "로그인 폼의 입력 관련 요소가 정상적으로 표시되는지 확인합니다.", elements, 2);
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-009", "/signup", "회원가입 입력 영역 표시 확인", "회원가입 폼의 입력 관련 요소가 정상적으로 표시되는지 확인합니다.", elements, 2);
        addSignupFailureScenario(scenarios, elements);
        return scenarios;
    }

    private void addVisibilityScenario(ArrayNode scenarios, String scenarioId, String path, String title,
                                       String description, ArrayNode elements, int preferredIndex) {
        JsonNode element = pickElement(elements, path, preferredIndex);
        ObjectNode scenario = baseScenario(scenarioId, title, description, path, "visibility");
        ArrayNode steps = scenario.putArray("steps");
        if (element != null) {
            steps.add(waitForVisibleStep("s1", element, title));
            steps.add(expectVisibleStep("s2", element, title + " assertion"));
            scenario.put("reasoning", "현재 페이지 분석 결과의 nodeId를 기준으로 주요 요소 노출을 검증합니다.");
        } else {
            steps.add(expectUrlStep("s1", path, title + " route assertion"));
            scenario.put("reasoning", "분석 결과에서 대상 요소를 찾지 못해 URL 도달 여부를 대체 검증합니다.");
        }
        scenarios.add(scenario);
    }

    private JsonNode pickElement(ArrayNode elements, String path, int preferredIndex) {
        List<JsonNode> matches = new ArrayList<>();
        for (JsonNode element : elements) {
            String nodeId = text(element, "qualifiedId", "id", "nodeId");
            if (nodeId == null || nodeId.isBlank()) {
                continue;
            }
            String pagePath = normalizePath(text(element, "pageUrl"));
            if (!path.equals(pagePath)) {
                continue;
            }
            matches.add(element);
        }
        matches.sort(Comparator
                .comparingInt((JsonNode node) -> scoreNode(node)).reversed()
                .thenComparing(node -> text(node, "qualifiedId", "id", "nodeId"), Comparator.nullsLast(String::compareTo)));
        if (matches.isEmpty()) {
            return null;
        }
        return matches.get(Math.min(Math.max(0, preferredIndex), matches.size() - 1));
    }

    private int scoreNode(JsonNode node) {
        String category = lower(text(node, "category"));
        String tag = lower(text(node, "tag", "tagName"));
        String role = lower(text(node, "role"));
        String label = text(node, "text", "label", "accessibleName");
        int score = 0;
        if (List.of("button", "input", "link", "nav", "login", "primary_cta", "form_submit").contains(category)) score += 40;
        if (List.of("button", "input", "a").contains(tag)) score += 30;
        if (List.of("button", "link", "textbox").contains(role)) score += 20;
        if (label != null && !label.isBlank()) score += Math.min(20, label.length());
        return score;
    }

    private ObjectNode baseScenario(String scenarioId, String title, String description, String path, String tag) {
        ObjectNode scenario = objectMapper.createObjectNode();
        scenario.put("scenarioId", scenarioId);
        scenario.put("title", title);
        scenario.put("description", description);
        scenario.put("category", "smoke");
        scenario.put("priority", "P0");
        ArrayNode tags = scenario.putArray("tags");
        tags.add("@smoke");
        tags.add("@" + tag);
        scenario.set("data", objectMapper.createObjectNode());
        ArrayNode preconditions = scenario.putArray("preconditions");
        ObjectNode gotoStep = preconditions.addObject();
        gotoStep.put("stepId", "pre-1");
        gotoStep.put("type", "goto");
        gotoStep.put("url", path);
        gotoStep.put("timeoutMs", 30000);
        gotoStep.put("name", "open " + path);
        gotoStep.put("waitUntil", "domcontentloaded");
        return scenario;
    }

    private ObjectNode waitForVisibleStep(String stepId, JsonNode element, String name) {
        ObjectNode step = objectMapper.createObjectNode();
        step.put("stepId", stepId);
        step.put("type", "waitFor");
        step.put("timeoutMs", 6000);
        step.put("name", name);
        step.set("targetRef", targetRef(element));
        ObjectNode waitFor = step.putObject("waitFor");
        waitFor.put("kind", "visible");
        ObjectNode resolution = step.putObject("resolution");
        resolution.put("preferred", "analysisRef");
        resolution.put("strict", false);
        return step;
    }

    private ObjectNode expectVisibleStep(String stepId, JsonNode element, String name) {
        ObjectNode step = objectMapper.createObjectNode();
        step.put("stepId", stepId);
        step.put("type", "expect");
        step.put("timeoutMs", 6000);
        step.put("name", name);
        ObjectNode assertion = step.putObject("assertion");
        assertion.put("matcher", "toBeVisible");
        assertion.set("targetRef", targetRef(element));
        return step;
    }

    private ObjectNode fillStep(String stepId, JsonNode element, String value, String name) {
        ObjectNode step = objectMapper.createObjectNode();
        step.put("stepId", stepId);
        step.put("type", "fill");
        step.put("timeoutMs", 6000);
        step.put("name", name);
        step.set("targetRef", targetRef(element));
        ObjectNode input = step.putObject("input");
        input.put("value", value);
        ObjectNode resolution = step.putObject("resolution");
        resolution.put("preferred", "analysisRef");
        resolution.put("strict", false);
        return step;
    }

    private ObjectNode clickStep(String stepId, JsonNode element, String name) {
        ObjectNode step = objectMapper.createObjectNode();
        step.put("stepId", stepId);
        step.put("type", "click");
        step.put("timeoutMs", 6000);
        step.put("name", name);
        step.set("targetRef", targetRef(element));
        ObjectNode resolution = step.putObject("resolution");
        resolution.put("preferred", "analysisRef");
        resolution.put("strict", false);
        ArrayNode signals = step.putArray("expectedSignals");
        ObjectNode signal = signals.addObject();
        signal.put("type", "urlChangedOptional");
        signal.put("required", false);
        return step;
    }

    private ObjectNode expectUrlStep(String stepId, String path, String name) {
        ObjectNode step = objectMapper.createObjectNode();
        step.put("stepId", stepId);
        step.put("type", "expect");
        step.put("timeoutMs", 5000);
        step.put("name", name);
        ObjectNode assertion = step.putObject("assertion");
        assertion.put("matcher", "toContainURL");
        assertion.put("value", path);
        return step;
    }

    private ObjectNode targetRef(JsonNode element) {
        ObjectNode targetRef = objectMapper.createObjectNode();
        targetRef.put("nodeId", text(element, "qualifiedId", "id", "nodeId"));
        return targetRef;
    }

    private void addSignupFailureScenario(ArrayNode scenarios, ArrayNode elements) {
        ObjectNode scenario = baseScenario(
                "AUTOQA-SMOKE-010",
                "회원가입 절차 실행 후 완료 여부 확인",
                "회원가입 정보를 입력하고 제출했을 때 가입 완료 화면으로 이동하는지 확인합니다.",
                "/signup",
                "signup");
        ArrayNode steps = scenario.putArray("steps");

        List<JsonNode> inputs = pickInputElements(elements, "/signup");
        String[] values = {"qa_signup_user", "qa-signup@example.com", "Testpass1234", "Testpass1234"};
        int fillCount = Math.min(inputs.size(), values.length);
        for (int i = 0; i < fillCount; i++) {
            steps.add(fillStep("s" + (i + 1), inputs.get(i), values[i], "회원가입 정보 입력 " + (i + 1)));
        }

        JsonNode submit = pickSubmitElement(elements, "/signup");
        int nextStep = fillCount + 1;
        if (submit != null) {
            steps.add(clickStep("s" + nextStep++, submit, "회원가입 제출 버튼 클릭"));
        }
        steps.add(expectUrlStep("s" + nextStep, "/main", "가입 완료 후 메인 화면 이동 확인"));
        scenario.put("reasoning", "회원가입 플로우를 실제로 시도한 뒤 완료 URL에 도달하지 못하면 실패로 기록합니다.");
        scenarios.add(scenario);
    }

    private List<JsonNode> pickInputElements(ArrayNode elements, String path) {
        List<JsonNode> matches = new ArrayList<>();
        for (JsonNode element : elements) {
            if (!path.equals(normalizePath(text(element, "pageUrl")))) {
                continue;
            }
            String tag = lower(text(element, "tag", "tagName"));
            String role = lower(text(element, "role"));
            String category = lower(text(element, "category"));
            if ("input".equals(tag) || "textarea".equals(tag) || "textbox".equals(role) || "input".equals(category)) {
                matches.add(element);
            }
        }
        matches.sort(Comparator
                .comparingInt((JsonNode node) -> verticalPosition(node))
                .thenComparing(node -> text(node, "qualifiedId", "id", "nodeId"), Comparator.nullsLast(String::compareTo)));
        return matches;
    }

    private JsonNode pickSubmitElement(ArrayNode elements, String path) {
        List<JsonNode> matches = new ArrayList<>();
        for (JsonNode element : elements) {
            if (!path.equals(normalizePath(text(element, "pageUrl")))) {
                continue;
            }
            String tag = lower(text(element, "tag", "tagName"));
            String role = lower(text(element, "role"));
            String category = lower(text(element, "category"));
            String label = lower(text(element, "text", "label", "accessibleName"));
            boolean buttonLike = "button".equals(tag) || "button".equals(role)
                    || "button".equals(category) || "form_submit".equals(category) || "primary_cta".equals(category);
            boolean signupLike = label.contains("가입") || label.contains("시작") || label.contains("회원");
            if (buttonLike) {
                matches.add(element);
                if (signupLike) {
                    matches.add(element);
                }
            }
        }
        matches.sort(Comparator
                .comparingInt((JsonNode node) -> scoreNode(node)).reversed()
                .thenComparingInt(this::verticalPosition));
        return matches.isEmpty() ? null : matches.get(0);
    }

    private int verticalPosition(JsonNode node) {
        JsonNode bbox = node.path("bbox");
        if (bbox.isObject()) {
            JsonNode y = bbox.path("y");
            if (y.isNumber()) {
                return y.asInt();
            }
        }
        return Integer.MAX_VALUE;
    }

    private String normalizePath(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return null;
        }
        try {
            String path = java.net.URI.create(rawUrl).getPath();
            return (path == null || path.isBlank()) ? "/" : path;
        } catch (Exception ignored) {
            int queryIndex = rawUrl.indexOf('?');
            String path = queryIndex >= 0 ? rawUrl.substring(0, queryIndex) : rawUrl;
            return path.isBlank() ? "/" : path;
        }
    }

    private String text(JsonNode node, String... fields) {
        if (node == null) {
            return null;
        }
        for (String field : fields) {
            JsonNode value = node.path(field);
            if (value.isTextual() && !value.asText().isBlank()) {
                return value.asText();
            }
        }
        return null;
    }

    private String lower(String value) {
        return value == null ? "" : value.toLowerCase();
    }

    private JsonNode readJson(String location) throws Exception {
        Resource resource = resourceLoader.getResource(location);
        if (!resource.exists()) {
            throw new IllegalStateException("Scenario fixture not found: " + location);
        }
        String raw = resource.getContentAsString(StandardCharsets.UTF_8);
        return objectMapper.readTree(raw);
    }

    private void publishProgress(String reportId, String eventType, String message, Object data) {
        QaEvent event = QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .message(message)
                .data(data)
                .build();
        redisPublisher.publishReportScenarioGenerate(reportId, event);
    }
}
