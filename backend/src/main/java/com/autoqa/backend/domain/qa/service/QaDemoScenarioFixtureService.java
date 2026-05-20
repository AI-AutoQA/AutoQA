package com.autoqa.backend.domain.qa.service;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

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
        // classpath 리소스 대신 코드에서 inline 생성 — 배포 JAR 누락 이슈 차단
        JsonNode meta = buildSuiteMeta();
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
            log.warn("analysisS3Url is missing. Returning empty scenario array.");
            return objectMapper.createArrayNode();
        }

        JsonNode analysisReport = s3JsonClient.downloadJson(analysisS3Url);
        ArrayNode elements = analysisReport.withArray("elements");
        if (elements.isEmpty()) {
            log.warn("Analysis report has no elements. Returning empty scenario array: {}", analysisS3Url);
            return objectMapper.createArrayNode();
        }

        ArrayNode scenarios = objectMapper.createArrayNode();

        // 1) 랜딩 페이지 visibility
        addVisibilityScenario(scenarios, "AUTOQA-SMOKE-001", "/",
                "랜딩 화면 핵심 요소 표시 확인",
                "사이트 진입 시 랜딩 화면의 주요 UI 요소가 정상적으로 표시되는지 확인합니다.",
                elements, 0);

        // 2) 랜딩 → 회원가입 (navigation)
        addNavigationScenario(scenarios, "AUTOQA-NAV-002", "/", "/signup",
                "랜딩 → 회원가입 화면 진입",
                "랜딩 화면의 회원가입 진입 트리거를 클릭해 회원가입 페이지로 이동하는지 확인합니다.",
                elements);

        // 3) 랜딩 → 로그인 (navigation)
        addNavigationScenario(scenarios, "AUTOQA-NAV-003", "/", "/login",
                "랜딩 → 로그인 화면 진입",
                "랜딩 화면의 로그인 진입 트리거를 클릭해 로그인 페이지로 이동하는지 확인합니다.",
                elements);

        // 4) 회원가입 폼 visibility
        addVisibilityScenario(scenarios, "AUTOQA-VIS-004", "/signup",
                "회원가입 폼 입력 영역 표시",
                "회원가입 페이지의 폼 입력 영역이 정상적으로 표시되는지 확인합니다.",
                elements, 2);

        // 5) 로그인 폼 visibility
        addVisibilityScenario(scenarios, "AUTOQA-VIS-005", "/login",
                "로그인 폼 입력 영역 표시",
                "로그인 페이지의 폼 입력 영역이 정상적으로 표시되는지 확인합니다.",
                elements, 2);

        // 6) 로그인 → 아이디 찾기 (navigation)
        addNavigationScenario(scenarios, "AUTOQA-NAV-006", "/login", "/forgot-id",
                "로그인 → 아이디 찾기 진입",
                "로그인 화면의 아이디 찾기 링크를 클릭해 해당 페이지로 이동하는지 확인합니다.",
                elements);

        // 7) 아이디 찾기 폼 visibility
        addVisibilityScenario(scenarios, "AUTOQA-VIS-007", "/forgot-id",
                "아이디 찾기 폼 표시",
                "아이디 찾기 페이지의 폼 영역이 정상적으로 표시되는지 확인합니다.",
                elements, 0);

        // 8) 로그인 흐름 (성공 — credentials 사용)
        addAuthFlowScenario(scenarios, "AUTOQA-AUTH-008",
                "로그인 흐름 정상 동작 확인",
                "로그인 페이지에서 자격증명을 입력하고 메인 페이지로 진입하는지 확인합니다.",
                elements, false);

        // 9) 로그인 후 메인 화면 visibility
        addAuthFlowScenario(scenarios, "AUTOQA-MAIN-009",
                "로그인 후 메인 화면 표시",
                "로그인 성공 후 메인 페이지의 핵심 영역이 정상적으로 표시되는지 확인합니다.",
                elements, true);

        // 10) 회원가입 실패 (의도된 실패 — 비활성화 정책 검증)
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

    /**
     * 회원가입 실패 시나리오 (의도된 실패 — 비활성화 정책 검증).
     * 인증요청 후 메인 페이지 도달을 기대하지만, 비활성화 상태에서는 URL이 그대로라 실패로 기록.
     */
    private void addSignupFailureScenario(ArrayNode scenarios, ArrayNode elements) {
        ObjectNode scenario = baseScenario(
                "AUTOQA-FAIL-010",
                "회원가입 절차 실행 후 완료 여부 확인",
                "회원가입 페이지에서 정보 입력 후 인증을 요청합니다. "
                        + "정상 동작 시 메인 화면으로 진입해야 하며, 회원가입 비활성화 정책일 경우 "
                        + "'회원가입이 비활성화되어 있습니다' 안내가 노출되어 실패로 기록됩니다.",
                "/signup",
                "signup-failure");
        ArrayNode steps = scenario.putArray("steps");

        List<JsonNode> inputs = pickInputElements(elements, "/signup");
        String[] values = {"qa-signup@example.com", "qa_signup_user", "Testpass1234", "Testpass1234"};
        int fillCount = Math.min(inputs.size(), values.length);
        for (int i = 0; i < fillCount; i++) {
            steps.add(fillStep("s" + (i + 1), inputs.get(i), values[i], "회원가입 정보 입력 " + (i + 1)));
        }

        JsonNode submit = pickSubmitElement(elements, "/signup");
        int nextStep = fillCount + 1;
        if (submit != null) {
            steps.add(clickStep("s" + nextStep++, submit, "인증요청 / 회원가입 제출 버튼 클릭"));
        }
        steps.add(expectUrlStep("s" + nextStep, "/main", "가입 완료 후 메인 화면 이동 확인 (비활성화 정책이면 실패)"));
        scenario.put("reasoning",
                "회원가입 비활성화 정책 검증용 시나리오. 정상이면 /main 도달하지만 차단 정책 활성 시 URL이 /signup 그대로라 실패 기록.");
        scenarios.add(scenario);
    }

    /**
     * sourcePath 페이지에서 targetPath 페이지로 가는 navigation 시나리오.
     * 트리거 element (anchor href 또는 button) 찾아서 click 후 URL 변경 검증.
     */
    private void addNavigationScenario(ArrayNode scenarios, String scenarioId,
                                       String sourcePath, String targetPath,
                                       String title, String description, ArrayNode elements) {
        JsonNode trigger = pickNavigationElement(elements, sourcePath, targetPath);

        ObjectNode scenario = baseScenario(scenarioId, title, description, sourcePath, "navigation");
        ArrayNode steps = scenario.putArray("steps");

        if (trigger != null) {
            steps.add(waitForVisibleStep("s1", trigger, "이동 트리거 요소 대기"));
            steps.add(clickStep("s2", trigger, sourcePath + " → " + targetPath + " 이동 클릭"));
            steps.add(expectUrlStep("s3", targetPath, targetPath + " 도달 확인"));
            scenario.put("reasoning", sourcePath + " 페이지의 navigation 트리거를 클릭해 " + targetPath + " 로 이동하는지 검증합니다.");
        } else {
            // fallback — trigger element 못 찾으면 URL 도달 여부만 검증
            steps.add(expectUrlStep("s1", sourcePath, sourcePath + " 도달 확인"));
            scenario.put("reasoning", "분석 결과에서 이동 트리거 요소를 찾지 못해 페이지 도달 여부만 검증합니다.");
        }
        scenarios.add(scenario);
    }

    /**
     * sourcePath 페이지에서 targetPath 로 가는 trigger element 선정.
     * 1) anchor href 가 targetPath 포함하는 element 우선
     * 2) 없으면 page 내 점수 높은 button/link
     */
    private JsonNode pickNavigationElement(ArrayNode elements, String sourcePath, String targetPath) {
        List<JsonNode> hrefMatches = new ArrayList<>();
        List<JsonNode> labelMatches = new ArrayList<>();
        for (JsonNode element : elements) {
            if (!sourcePath.equals(normalizePath(text(element, "pageUrl")))) {
                continue;
            }
            String href = text(element, "href");
            if (href != null && href.contains(targetPath)) {
                hrefMatches.add(element);
                continue;
            }
            // label 에 path 키워드 (signup/login/forgot) 가 들어가면 후순위 후보
            String label = lower(text(element, "text", "label", "accessibleName"));
            String pathKeyword = targetPath.replaceAll("^/+", "");
            if (pathKeyword.length() > 2 && label.contains(pathKeyword)) {
                labelMatches.add(element);
            }
        }
        if (!hrefMatches.isEmpty()) {
            hrefMatches.sort(Comparator.comparingInt((JsonNode n) -> scoreNode(n)).reversed());
            return hrefMatches.get(0);
        }
        if (!labelMatches.isEmpty()) {
            labelMatches.sort(Comparator.comparingInt((JsonNode n) -> scoreNode(n)).reversed());
            return labelMatches.get(0);
        }
        return null;
    }

    /**
     * 로그인 흐름 시나리오. /login 에서 credentials 입력 → 로그인 → /main 도달.
     * withMainCheck=true 면 /main 의 핵심 element 표시까지 검증 (storage state 가 적용된 실행).
     * fill value 에 ${credential.username} / ${credential.password} 사용 — worker 가 SM 에서 fetch 한 값으로 치환.
     */
    private void addAuthFlowScenario(ArrayNode scenarios, String scenarioId,
                                     String title, String description,
                                     ArrayNode elements, boolean withMainCheck) {
        ObjectNode scenario = baseScenario(scenarioId, title, description, "/login", "auth-flow");
        // runScenarioSuite 가 authMode=authenticated 인 시나리오에만 credentials 주입 (runScenarioSuite.js:140-148).
        // ${credential.username/password} 치환을 위해 명시적으로 set.
        scenario.put("authMode", "authenticated");
        ArrayNode steps = scenario.putArray("steps");

        List<JsonNode> inputs = pickInputElements(elements, "/login");
        JsonNode submit = pickSubmitElement(elements, "/login");

        int stepIdx = 1;
        if (inputs.size() >= 1) {
            steps.add(fillStep("s" + stepIdx++, inputs.get(0),
                    "${credential.username}", "사용자 아이디/이메일 입력"));
        }
        if (inputs.size() >= 2) {
            steps.add(fillStep("s" + stepIdx++, inputs.get(1),
                    "${credential.password}", "사용자 비밀번호 입력"));
        }
        if (submit != null) {
            steps.add(clickStep("s" + stepIdx++, submit, "로그인 버튼 클릭"));
        }
        steps.add(expectUrlStep("s" + stepIdx++, "/main", "로그인 후 메인 페이지 도달 확인"));

        if (withMainCheck) {
            // click(urlChangedOptional) 후 activePath = UNKNOWN.
            // 새 nodeId 사용 전 명시적 goto 로 page context 를 /main 으로 재설정해야
            // validator 의 "navigation-capable click 후 nodeId 재사용 금지" 규칙 통과.
            ObjectNode mainGoto = objectMapper.createObjectNode();
            mainGoto.put("stepId", "s" + stepIdx++);
            mainGoto.put("type", "goto");
            mainGoto.put("url", "/main");
            mainGoto.put("timeoutMs", 15000);
            mainGoto.put("name", "메인 페이지 진입 (page context 재설정)");
            mainGoto.put("waitUntil", "domcontentloaded");
            steps.add(mainGoto);

            JsonNode mainElement = pickElement(elements, "/main", 0);
            if (mainElement != null) {
                steps.add(waitForVisibleStep("s" + stepIdx++, mainElement,
                        "메인 화면 핵심 요소 대기"));
                steps.add(expectVisibleStep("s" + stepIdx++, mainElement,
                        "메인 화면 핵심 요소 표시 확인"));
                scenario.put("reasoning",
                        "로그인 후 메인 페이지 도달 + 핵심 영역 표시까지 검증합니다. credentials 는 Secrets Manager 에서 fetch.");
            } else {
                scenario.put("reasoning",
                        "로그인 후 메인 페이지 도달까지 검증합니다. (분석 결과에 /main 요소가 없어 visibility 검증 생략)");
            }
        } else {
            scenario.put("reasoning",
                    "로그인 자격증명 입력 후 메인 페이지 진입을 검증합니다. credentials 는 Secrets Manager 에서 fetch 하여 치환.");
        }
        scenarios.add(scenario);
    }

    private List<JsonNode> pickInputElements(ArrayNode elements, String path) {
        List<JsonNode> matches = new ArrayList<>();
        java.util.Set<String> seenLocators = new java.util.HashSet<>();
        for (JsonNode element : elements) {
            if (!path.equals(normalizePath(text(element, "pageUrl")))) {
                continue;
            }
            String tag = lower(text(element, "tag", "tagName"));
            String role = lower(text(element, "role"));
            String category = lower(text(element, "category"));
            boolean isInputLike = "input".equals(tag) || "textarea".equals(tag)
                    || "textbox".equals(role) || "input".equals(category);
            if (!isInputLike) {
                continue;
            }
            // 같은 URL 의 anon/auth crawl 양쪽이 보고되어 element 가 중복됨 → locator css selector 로 dedupe
            String locatorKey = firstCssLocator(element);
            if (locatorKey != null && !seenLocators.add(locatorKey)) {
                continue;
            }
            matches.add(element);
        }
        // password input 은 항상 username 뒤로 보냄 → fixture 가 inputs[0]=username, inputs[1]=password 로 안전하게 매핑
        matches.sort(Comparator
                .comparingInt((JsonNode node) -> isPasswordInputElement(node) ? 1 : 0)
                .thenComparingInt((JsonNode node) -> verticalPosition(node))
                .thenComparing(node -> text(node, "qualifiedId", "id", "nodeId"), Comparator.nullsLast(String::compareTo)));
        return matches;
    }

    private String firstCssLocator(JsonNode element) {
        JsonNode locators = element.path("locators");
        if (!locators.isArray()) return null;
        for (JsonNode loc : locators) {
            String strategy = lower(text(loc, "strategy"));
            String value = text(loc, "value");
            if (value != null && ("css".equals(strategy) || strategy.isEmpty())) {
                return value;
            }
        }
        return null;
    }

    // analyzer 는 input[type=password] 에 candidate.inputType="password" 를 부여 (compactOutput.js#L1090)
    private boolean isPasswordInputElement(JsonNode element) {
        String inputType = lower(text(element, "inputType", "type"));
        if ("password".equals(inputType)) return true;
        String label = lower(text(element, "text", "label", "accessibleName", "ariaLabel"));
        return label.contains("비밀번호") || (label.contains("password") && !label.contains("forgot"));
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

    // demo-suite-meta.json 의 정적 내용을 코드로 직접 빌드 — JAR 리소스 누락 이슈 차단
    private JsonNode buildSuiteMeta() {
        ObjectNode meta = objectMapper.createObjectNode();
        meta.put("reportVersion", "2.0");
        meta.put("suiteId", "autoqa-smoke-suite");
        meta.put("suiteName", "AutoQA smoke suite");
        meta.put("baseURL", "https://www.autoqa.site");
        ObjectNode env = meta.putObject("environment");
        env.put("baseURL", "https://www.autoqa.site");
        env.put("locale", "ko-KR");
        ObjectNode viewport = env.putObject("viewport");
        viewport.put("width", 1920);
        viewport.put("height", 1080);
        ObjectNode defaults = meta.putObject("defaults");
        ObjectNode policy = defaults.putObject("executionPolicy");
        policy.put("timeoutMs", 30000);
        policy.put("maxStepRetries", 0);
        meta.put("scenario_count", 10);
        meta.put("model_used", "scenario-generator");
        meta.put("fallback", true);
        return meta;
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
