package com.autoqa.backend.domain.qa.validation;

import java.net.URI;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import com.autoqa.backend.infrastructure.aws.S3JsonClient;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * AI 가 생성한 시나리오 suite 의 유효성 검증.
 * <p>
 * 입력:
 *   - Redis qa:scenarios:{reportId}:meta + :scenarios → suite 본체
 *   - S3 analysisS3Url → final-report.json (nodeId 교차검증용)
 * <p>
 * 본 클래스는 playwright/src/core/qa/validator.js 의 검증 규칙을 Java 로 옮긴 것.
 * 두 구현은 동일한 결과를 내야 하며, 규칙 변경 시 양쪽 동시 수정.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaSuiteValidationService {

    private static final String SCENARIOS_KEY_FORMAT = "qa:scenarios:%s:scenarios";
    private static final String META_KEY_FORMAT     = "qa:scenarios:%s:meta";

    private static final int MAX_TIMEOUT_MS = 120_000;
    private static final int MAX_WAIT_FOR_TIMEOUT_MS = 60_000;
    private static final String UNKNOWN_ACTIVE_PATH = "__unknown_after_url_changed__";

    private static final Pattern VAR_REF_RE = Pattern.compile("\\$\\{[^}]+\\}");
    private static final List<String> VALID_NAMESPACES = List.of("data.", "credential.", "captured.", "runtime.");
    private static final Set<String> SCROLL_DIRECTIONS = Set.of("up", "down", "left", "right");

    private final ObjectMapper objectMapper;
    private final StringRedisTemplate stringRedisTemplate;
    private final QaRedisStateService redisStateService;
    private final S3JsonClient s3JsonClient;
    private final ValidationRules rules;

    public SuiteValidationResult validate(String reportId) {
        SuiteValidationResult result = new SuiteValidationResult();

        JsonNode suite;
        try {
            suite = assembleSuite(reportId);
        } catch (Exception e) {
            log.warn("Suite assembly failed: reportId={}, reason={}", reportId, e.getMessage());
            result.addError("[suite] failed to assemble suite from Redis: " + e.getMessage());
            return result;
        }
        if (suite == null) {
            result.addError("[suite] no AI scenario result in Redis");
            return result;
        }

        JsonNode analysisReport = loadAnalysisReport(reportId, result);
        validateSuite(suite, analysisReport, result);
        return result;
    }

    // ── Suite assembly ──────────────────────────────────────────────────────

    private JsonNode assembleSuite(String reportId) throws Exception {
        String metaJson = stringRedisTemplate.opsForValue().get(String.format(META_KEY_FORMAT, reportId));
        String scenariosJson = stringRedisTemplate.opsForValue().get(String.format(SCENARIOS_KEY_FORMAT, reportId));
        if (metaJson == null && scenariosJson == null) return null;

        ObjectNode suite = objectMapper.createObjectNode();
        if (metaJson != null) {
            JsonNode meta = objectMapper.readTree(metaJson);
            if (meta.isObject()) {
                meta.fields().forEachRemaining(e -> suite.set(e.getKey(), e.getValue()));
            }
        }
        if (scenariosJson != null) {
            JsonNode scenarios = objectMapper.readTree(scenariosJson);
            suite.set("scenarios", scenarios);
        }
        return suite;
    }

    private JsonNode loadAnalysisReport(String reportId, SuiteValidationResult result) {
        QaPipelineState state = redisStateService.get(reportId);
        if (state == null || state.getAnalysisS3Url() == null) {
            result.addError("[suite] analysisS3Url missing on pipeline state; cannot run nodeId checks");
            return null;
        }
        try {
            return s3JsonClient.downloadJson(state.getAnalysisS3Url());
        } catch (Exception e) {
            result.addError("[suite] failed to download analysis report from S3: " + e.getMessage());
            return null;
        }
    }

    // ── validator.js: validateSuite ─────────────────────────────────────────

    private void validateSuite(JsonNode suite, JsonNode analysisReport, SuiteValidationResult result) {
        Map<String, JsonNode> elementMap = buildAnalysisElementMap(analysisReport);

        if (isBlankString(suite.path("suiteId"))) {
            result.addError("[suite] Missing required field: suiteId");
        }
        if (!suite.has("scenarios")) {
            result.addError("[suite] Missing required field: scenarios");
        }
        if (isBlankString(suite.path("environment").path("baseURL")) && isBlankString(suite.path("baseURL"))) {
            result.addWarning("[suite] baseURL is not set (environment.baseURL or baseURL); relative goto URLs may fail");
        }

        JsonNode scenarios = suite.path("scenarios");
        if (!scenarios.isArray()) {
            result.addError("[suite] \"scenarios\" must be an array");
            return;
        }

        JsonNode defaults = suite.path("defaults").path("executionPolicy");
        if (defaults.has("maxStepRetries") && !defaults.path("maxStepRetries").isNumber()) {
            result.addError("[defaults] maxStepRetries must be a number");
        }
        if (defaults.has("timeoutMs")) {
            JsonNode t = defaults.path("timeoutMs");
            if (!t.isNumber() || t.asInt() <= 0) {
                result.addError("[defaults] timeoutMs must be a positive number");
            } else if (t.asInt() > MAX_TIMEOUT_MS) {
                result.addError("[defaults] timeoutMs must be <= " + MAX_TIMEOUT_MS);
            }
        }

        String baseURL = firstNonBlank(
                textOrNull(suite.path("environment").path("baseURL")),
                textOrNull(suite.path("baseURL")),
                analysisReport == null ? null : textOrNull(analysisReport.path("site").path("rootUrl"))
        );

        int si = 0;
        for (JsonNode scenario : scenarios) {
            String sctxBase = "[scenario " + (isBlankString(scenario.path("scenarioId"))
                    ? String.valueOf(si) : scenario.path("scenarioId").asText()) + "]";

            if (isBlankString(scenario.path("scenarioId"))) {
                result.addError(sctxBase + " Missing required field: scenarioId");
            }
            if (isBlankString(scenario.path("title"))) {
                result.addError(sctxBase + " Missing required field: title");
            }

            List<JsonNode> allSteps = new ArrayList<>();
            JsonNode preconditions = scenario.path("preconditions");
            if (preconditions.isArray()) preconditions.forEach(allSteps::add);
            JsonNode stepsNode = scenario.path("steps");
            if (stepsNode.isArray()) stepsNode.forEach(allSteps::add);
            if (allSteps.isEmpty()) {
                result.addWarning(sctxBase + " Has no steps or preconditions");
            }

            Set<String> dataKeys = new HashSet<>();
            JsonNode dataNode = scenario.path("data");
            if (dataNode.isObject()) dataNode.fieldNames().forEachRemaining(dataKeys::add);

            Set<String> capturedKeys = new HashSet<>();
            String activePath = null;
            String previousPopupStepCtx = null;

            int stpi = 0;
            for (JsonNode step : allSteps) {
                String ctx = sctxBase + " step[" + (isBlankString(step.path("stepId"))
                        ? String.valueOf(stpi) : step.path("stepId").asText()) + "]";
                validateStep(step, ctx, dataKeys, capturedKeys, result);
                validatePopupFollowup(step, ctx, previousPopupStepCtx, result);
                activePath = validateAnalysisTargetContext(step, ctx, activePath, baseURL, elementMap, result);
                previousPopupStepCtx = hasExpectedSignal(step, "popupOpened", "popupUrlContains") ? ctx : null;
                stpi++;
            }
            si++;
        }
    }

    // ── validator.js: validateStep ──────────────────────────────────────────

    private void validateStep(JsonNode step, String ctx, Set<String> dataKeys,
                              Set<String> capturedKeys, SuiteValidationResult result) {
        if (isBlankString(step.path("stepId"))) {
            result.addWarning(ctx + " Missing stepId");
        }
        String type = textOrNull(step.path("type"));
        if (type == null) {
            result.addError(ctx + " Missing required field: type");
            return;
        }
        if (!rules.getSupportedStepTypes().contains(type)) {
            result.addError(ctx + " Unsupported step type: \"" + type + "\". Supported: "
                    + String.join(", ", rules.getSupportedStepTypes()));
            return;
        }

        JsonNode contract = rules.stepContract(type);
        JsonNode required = contract.path("requiredFields");
        if (required.isArray()) {
            for (JsonNode f : required) {
                String field = f.asText();
                switch (field) {
                    case "targetRef":
                        if (!step.has("targetRef") || step.path("targetRef").isNull()) {
                            result.addError(ctx + " type=\"" + type + "\" requires targetRef");
                        }
                        break;
                    case "url":
                        if (isBlankString(step.path("url"))) {
                            result.addError(ctx + " type=\"goto\" requires url");
                        }
                        break;
                    case "input":
                        if (!step.has("input") || step.path("input").isNull()) {
                            result.addError(ctx + " type=\"" + type + "\" requires input");
                        }
                        break;
                    case "scroll":
                        if (!step.has("scroll") || step.path("scroll").isNull()) {
                            result.addError(ctx + " type=\"scroll\" requires scroll object");
                        }
                        break;
                    case "key":
                        if (isBlankString(step.path("key"))) {
                            result.addError(ctx + " type=\"press\" requires key");
                        }
                        break;
                    case "assertion":
                        if (!step.has("assertion") || step.path("assertion").isNull()) {
                            result.addError(ctx + " type=\"expect\" requires assertion");
                        }
                        break;
                    case "actionRef":
                        if (!step.has("actionRef") || step.path("actionRef").isNull()) {
                            result.addError(ctx + " type=\"action\" requires actionRef");
                        }
                        break;
                    case "flowRef":
                        if (isBlankString(step.path("flowRef"))) {
                            result.addError(ctx + " type=\"flow\" requires flowRef");
                        }
                        break;
                    default:
                        // unknown required field — ignore (defensive)
                }
            }
        }

        switch (type) {
            case "expect":
                validateAssertion(step.path("assertion"), ctx, capturedKeys, result);
                break;
            case "capture":
                validateCaptureStep(step, ctx, capturedKeys, result);
                break;
            case "scroll":
                validateScrollStep(step, ctx, result);
                break;
            case "goto":
                String url = textOrNull(step.path("url"));
                if (url != null && !url.startsWith("/") && !url.startsWith("http")) {
                    result.addWarning(ctx + " goto url \"" + url + "\" is neither relative nor absolute");
                }
                break;
            case "action":
                validateActionRef(step, ctx, result);
                break;
            default:
                break;
        }

        // timeoutMs
        if (step.has("timeoutMs")) {
            JsonNode t = step.path("timeoutMs");
            if (!t.isNumber() || t.asInt() <= 0) {
                result.addError(ctx + " timeoutMs must be a positive number");
            } else if (t.asInt() > MAX_TIMEOUT_MS) {
                result.addError(ctx + " timeoutMs must be <= " + MAX_TIMEOUT_MS);
            }
        }

        if ("waitFor".equals(type) && "timeout".equals(textOrNull(step.path("waitFor").path("kind")))) {
            JsonNode msNode = step.path("waitFor").path("ms");
            if (!msNode.isMissingNode() && !msNode.isNull()) {
                if (!msNode.isInt() || msNode.asInt() < 0 || msNode.asInt() > MAX_WAIT_FOR_TIMEOUT_MS) {
                    result.addError(ctx + " waitFor.ms must be an integer between 0 and " + MAX_WAIT_FOR_TIMEOUT_MS);
                }
            }
        }

        // expectedSignals
        JsonNode signals = step.path("expectedSignals");
        if (signals.isArray()) {
            for (JsonNode signal : signals) {
                String sType = textOrNull(signal.path("type"));
                if (sType == null) {
                    result.addError(ctx + " expectedSignal is missing \"type\"");
                } else if (!rules.getSupportedSignals().contains(sType)) {
                    result.addError(ctx + " Unsupported signal type: \"" + sType + "\". Supported: "
                            + String.join(", ", rules.getSupportedSignals()));
                }
            }
        }

        checkVariableRefs(step, ctx, dataKeys, capturedKeys, result);
    }

    private void validateCaptureStep(JsonNode step, String ctx, Set<String> capturedKeys, SuiteValidationResult result) {
        String saveAs = firstNonBlank(textOrNull(step.path("capture").path("saveAs")), textOrNull(step.path("saveAs")));
        if (saveAs == null) {
            result.addWarning(ctx + " capture step has no saveAs; value will be discarded");
        } else {
            capturedKeys.add(saveAs);
        }
        String kind = textOrNull(step.path("capture").path("kind"));
        if (kind == null) kind = "text";
        if (!rules.getSupportedCaptureKinds().contains(kind)) {
            result.addError(ctx + " Unsupported capture kind: \"" + kind + "\". Supported: "
                    + String.join(", ", rules.getSupportedCaptureKinds()));
        }
        if ("attribute".equals(kind) && isBlankString(step.path("capture").path("attributeName"))) {
            result.addError(ctx + " capture kind=attribute requires capture.attributeName");
        }
    }

    private void validateScrollStep(JsonNode step, String ctx, SuiteValidationResult result) {
        JsonNode scroll = step.path("scroll");
        if (scroll.has("pixels") && !scroll.path("pixels").isNumber()) {
            result.addError(ctx + " scroll.pixels must be a number");
        }
        String dir = textOrNull(scroll.path("direction"));
        if (dir != null && !SCROLL_DIRECTIONS.contains(dir)) {
            result.addError(ctx + " scroll.direction must be one of: up, down, left, right");
        }
    }

    private void validateAssertion(JsonNode assertion, String ctx, Set<String> capturedKeys, SuiteValidationResult result) {
        if (assertion.isMissingNode() || assertion.isNull()) return;
        String matcher = textOrNull(assertion.path("matcher"));
        if (matcher == null) {
            result.addError(ctx + " assertion is missing \"matcher\"");
            return;
        }
        if (!rules.getSupportedMatchers().contains(matcher)) {
            result.addError(ctx + " Unsupported matcher: \"" + matcher + "\". Supported: "
                    + String.join(", ", rules.getSupportedMatchers()));
            return;
        }

        JsonNode matcherDef = rules.matcher(matcher);
        JsonNode req = matcherDef.path("requiredFields");
        if (req.isArray()) {
            for (JsonNode f : req) {
                String field = f.asText();
                if (!assertion.has(field) || assertion.path(field).isNull()) {
                    result.addError(ctx + " matcher \"" + matcher + "\" requires field \"" + field + "\"");
                }
            }
        }

        if ("toChangeFromStored".equals(matcher)) {
            String storedKey = textOrNull(assertion.path("storedKey"));
            if (storedKey != null && !capturedKeys.contains(storedKey)) {
                result.addWarning(ctx + " matcher toChangeFromStored references storedKey \""
                        + storedKey + "\" which may not have been captured yet");
            }
        }
    }

    private void validateActionRef(JsonNode step, String ctx, SuiteValidationResult result) {
        JsonNode actionRef = step.path("actionRef");
        if (actionRef.isMissingNode() || actionRef.isNull()) return;
        String capability = textOrNull(actionRef.path("capability"));
        if (capability == null) {
            result.addError(ctx + " actionRef is missing \"capability\"");
            return;
        }
        JsonNode def = rules.capability(capability);
        if (def.isMissingNode() || def.isNull() || def.size() == 0) {
            result.addError(ctx + " Unsupported actionRef.capability: \"" + capability + "\". Supported: "
                    + String.join(", ", rules.getSupportedCapabilities()));
            return;
        }
        JsonNode req = def.path("requiredFields");
        if (req.isArray()) {
            for (JsonNode f : req) {
                String field = f.asText();
                if (!actionRef.has(field) || actionRef.path(field).isNull()) {
                    result.addError(ctx + " capability \"" + capability + "\" requires actionRef." + field);
                }
            }
        }
        if (def.path("targetRecommended").asBoolean(false)
                && !step.has("targetRef") && isBlankString(actionRef.path("selector"))) {
            result.addWarning(ctx + " capability \"" + capability
                    + "\" should usually include targetRef or actionRef.selector for stable execution");
        }
    }

    // ── validator.js: validateAnalysisTargetContext ─────────────────────────

    private String validateAnalysisTargetContext(JsonNode step, String ctx, String activePath,
                                                 String baseURL, Map<String, JsonNode> elementMap,
                                                 SuiteValidationResult result) {
        String type = textOrNull(step.path("type"));
        if ("goto".equals(type)) {
            String np = normalizePath(textOrNull(step.path("url")), baseURL);
            if (np != null) activePath = np;
        }

        String nodeId = firstNonBlank(
                textOrNull(step.path("targetRef").path("nodeId")),
                textOrNull(step.path("assertion").path("targetRef").path("nodeId"))
        );
        if (nodeId == null || elementMap == null) {
            return nextActivePath(step, activePath, null);
        }

        if (UNKNOWN_ACTIVE_PATH.equals(activePath)) {
            result.addError(ctx + " uses targetRef.nodeId \"" + nodeId
                    + "\" after a navigation-capable click before a new goto/page context is established. "
                    + "Do not reuse analysis nodeIds from the previous page after navigation.");
            return nextActivePath(step, activePath, null);
        }

        JsonNode node = elementMap.get(nodeId);
        if (node == null) {
            result.addError(ctx + " targetRef.nodeId \"" + nodeId + "\" does not exist in the loaded analysis report");
            return nextActivePath(step, activePath, null);
        }

        String nodePath = normalizePath(textOrNull(node.path("pageUrl")), baseURL);
        if (activePath != null && nodePath != null && !activePath.equals(nodePath)) {
            result.addError(ctx + " targetRef.nodeId \"" + nodeId
                    + "\" belongs to page \"" + nodePath + "\" but the scenario is on \"" + activePath
                    + "\". Add a goto to the node page or choose a node from the active page.");
        }

        if ("click".equals(type)) {
            validateClickTargetActionability(step, ctx, node, result);
        }

        return nextActivePath(step, activePath, node);
    }

    private void validateClickTargetActionability(JsonNode step, String ctx, JsonNode node, SuiteValidationResult result) {
        String tag = lower(textOrNull(node.path("tag")));
        if ("form".equals(tag)) {
            result.addError(ctx + " click target \"" + nodeLabel(node) + "\" is a form. "
                    + "Submit by pressing Enter in an input or clicking a concrete submit button instead.");
            return;
        }
        if (isActionableNode(node)) return;

        String descriptor = joinNonBlank(
                "/", textOrNull(node.path("category")), textOrNull(node.path("tag")), textOrNull(node.path("role"))
        );
        if (descriptor.isEmpty()) descriptor = "unknown target";
        String message = ctx + " click target \"" + nodeLabel(node) + "\" looks like a container ("
                + descriptor + ") rather than an actionable leaf element";

        if (expectsNavigationSignal(step)) {
            result.addError(message + "; navigation assertions should target a link/button, not a section container.");
        } else {
            result.addWarning(message);
        }
    }

    private String nextActivePath(JsonNode step, String activePath, JsonNode node) {
        String type = textOrNull(step.path("type"));
        if ("action".equals(type)) {
            if (isPopupLikeAction(step)) return activePath;
            if (isNavigationAction(step) || hasAnyExpectedSignal(step, "urlChanged", "urlChangedOptional")) {
                return UNKNOWN_ACTIVE_PATH;
            }
            return activePath;
        }
        if (!"click".equals(type)) return activePath;
        if (hasAnyExpectedSignal(step, "popupOpened", "popupUrlContains")) return activePath;
        if (hasAnyExpectedSignal(step, "urlChanged", "urlChangedOptional")) return UNKNOWN_ACTIVE_PATH;
        if (isHrefNavigationNode(node)) return UNKNOWN_ACTIVE_PATH;
        return activePath;
    }

    private boolean isPopupLikeAction(JsonNode step) {
        String cap = textOrNull(step.path("actionRef").path("capability"));
        return "common.openExternalLink".equals(cap) || "helpDocument.open".equals(cap);
    }

    private boolean isNavigationAction(JsonNode step) {
        return "common.submitSearch".equals(textOrNull(step.path("actionRef").path("capability")));
    }

    private void validatePopupFollowup(JsonNode step, String ctx, String previousPopupStepCtx, SuiteValidationResult result) {
        if (previousPopupStepCtx == null) return;
        if (!isCurrentPageUrlAssertion(step)) return;
        result.addError(ctx + " asserts current page URL immediately after popup navigation from "
                + previousPopupStepCtx + ". Use popupUrlContains/popupOpened on the click step instead of "
                + "toHaveURL/toContainURL on the current page.");
    }

    private boolean isCurrentPageUrlAssertion(JsonNode step) {
        if (!"expect".equals(textOrNull(step.path("type")))) return false;
        String matcher = textOrNull(step.path("assertion").path("matcher"));
        return "toHaveURL".equals(matcher) || "toContainURL".equals(matcher);
    }

    private boolean expectsNavigationSignal(JsonNode step) {
        return hasExpectedSignal(step, "urlChanged", "popupOpened", "popupUrlContains");
    }

    private boolean hasExpectedSignal(JsonNode step, String... types) {
        JsonNode signals = step.path("expectedSignals");
        if (!signals.isArray()) return false;
        Set<String> wanted = Set.of(types);
        for (JsonNode signal : signals) {
            String t = textOrNull(signal.path("type"));
            if (t == null) continue;
            if (!wanted.contains(t)) continue;
            JsonNode req = signal.path("required");
            // signal.required !== false → required absent or true counts
            if (req.isBoolean() && !req.asBoolean()) continue;
            return true;
        }
        return false;
    }

    private boolean hasAnyExpectedSignal(JsonNode step, String... types) {
        JsonNode signals = step.path("expectedSignals");
        if (!signals.isArray()) return false;
        Set<String> wanted = Set.of(types);
        for (JsonNode signal : signals) {
            String t = textOrNull(signal.path("type"));
            if (t != null && wanted.contains(t)) return true;
        }
        return false;
    }

    private boolean isHrefNavigationNode(JsonNode node) {
        if (node == null) return false;
        String target = firstNonBlank(textOrNull(node.path("href")), textOrNull(node.path("targetUrl")));
        if (target == null) return false;
        target = target.trim();
        if (target.isEmpty() || "#".equals(target)) return false;
        if (target.toLowerCase().startsWith("javascript:")) return false;
        return true;
    }

    private boolean isActionableNode(JsonNode node) {
        String tag = lower(textOrNull(node.path("tag")));
        String role = lower(textOrNull(node.path("role")));
        String category = lower(textOrNull(node.path("category")));

        if ("form".equals(tag)) return false;
        if (!isBlankString(node.path("href")) || !isBlankString(node.path("targetUrl"))) return true;
        if (tag != null && Set.of("a", "button", "input", "select", "textarea", "summary", "option").contains(tag)) return true;
        if (role != null && Set.of("button", "link", "menuitem", "tab", "checkbox", "radio", "switch", "option").contains(role)) return true;
        if (category != null && Set.of("button", "link", "tab", "input", "search", "login").contains(category)) return true;
        return false;
    }

    // ── Analysis element map ────────────────────────────────────────────────

    private Map<String, JsonNode> buildAnalysisElementMap(JsonNode analysisReport) {
        if (analysisReport == null) return null;
        JsonNode elements = analysisReport.path("elements");
        if (!elements.isArray()) return null;

        Map<String, JsonNode> map = new LinkedHashMap<>();
        Map<String, List<JsonNode>> aliases = new LinkedHashMap<>();

        for (JsonNode el : elements) {
            String primaryId = firstNonBlank(
                    textOrNull(el.path("qualifiedId")),
                    textOrNull(el.path("id")),
                    textOrNull(el.path("nodeId"))
            );
            if (primaryId != null) map.put(primaryId, el);

            for (String key : List.of("id", "nodeId", "sourceNodeId")) {
                String alias = textOrNull(el.path(key));
                if (alias == null || alias.equals(primaryId)) continue;
                aliases.computeIfAbsent(alias, k -> new ArrayList<>()).add(el);
            }
        }

        for (Map.Entry<String, List<JsonNode>> entry : aliases.entrySet()) {
            if (entry.getValue().size() == 1 && !map.containsKey(entry.getKey())) {
                map.put(entry.getKey(), entry.getValue().get(0));
            }
        }
        return map;
    }

    // ── Variable refs ───────────────────────────────────────────────────────

    private void checkVariableRefs(JsonNode step, String ctx, Set<String> dataKeys,
                                   Set<String> capturedKeys, SuiteValidationResult result) {
        List<String> templates = new ArrayList<>();
        addIfString(templates, step.path("input").path("valueTemplate"));
        addIfString(templates, step.path("input").path("value"));
        addIfString(templates, step.path("actionRef").path("query"));
        addIfString(templates, step.path("actionRef").path("value"));
        addIfString(templates, step.path("actionRef").path("alias"));
        addIfString(templates, step.path("actionRef").path("expectedDomain"));
        addIfString(templates, step.path("actionRef").path("urlContains"));

        for (String template : templates) {
            Matcher m = VAR_REF_RE.matcher(template);
            while (m.find()) {
                String ref = m.group();
                String inner = ref.substring(2, ref.length() - 1).trim();
                boolean hasNamespace = VALID_NAMESPACES.stream().anyMatch(inner::startsWith);
                if (!hasNamespace) {
                    if (!dataKeys.contains(inner)) {
                        result.addWarning(ctx + " Variable \"${" + inner
                                + "}\" is not declared in scenario.data and has no namespace prefix");
                    }
                } else if (inner.startsWith("captured.")) {
                    String key = inner.substring("captured.".length());
                    if (!capturedKeys.contains(key)) {
                        result.addWarning(ctx + " Variable \"${" + inner
                                + "}\" references captured key \"" + key + "\" which may not exist at this step");
                    }
                }
            }
        }
    }

    // ── path / utility helpers ──────────────────────────────────────────────

    private String normalizePath(String value, String baseURL) {
        if (value == null || value.isBlank()) return null;
        try {
            URI base = URI.create(baseURL == null || baseURL.isBlank() ? "http://autoqa.local" : baseURL);
            URI uri = base.resolve(value);
            return canonicalPath(uri.getPath());
        } catch (Exception e) {
            if (!value.startsWith("/")) return null;
            String stripped = value.split("[?#]")[0];
            return canonicalPath(stripped);
        }
    }

    private String canonicalPath(String pathname) {
        if (pathname == null || pathname.isEmpty()) return "/";
        String withoutTrailing = pathname.replaceAll("/+$", "");
        return withoutTrailing.isEmpty() ? "/" : withoutTrailing;
    }

    private String nodeLabel(JsonNode node) {
        return firstNonBlank(
                textOrNull(node.path("qualifiedId")),
                textOrNull(node.path("id")),
                textOrNull(node.path("nodeId")),
                ""
        );
    }

    private static String textOrNull(JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) return null;
        if (!node.isValueNode()) return null;
        String s = node.asText();
        return s == null || s.isEmpty() ? null : s;
    }

    private static boolean isBlankString(JsonNode node) {
        String s = textOrNull(node);
        return s == null || s.isBlank();
    }

    private static String firstNonBlank(String... values) {
        for (String v : values) {
            if (v != null && !v.isBlank()) return v;
        }
        return null;
    }

    private static String lower(String s) {
        return s == null ? null : s.toLowerCase();
    }

    private static String joinNonBlank(String sep, String... parts) {
        StringBuilder sb = new StringBuilder();
        for (String p : parts) {
            if (p == null || p.isBlank()) continue;
            if (sb.length() > 0) sb.append(sep);
            sb.append(p);
        }
        return sb.toString();
    }

    private static void addIfString(List<String> out, JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) return;
        if (node.isTextual()) out.add(node.asText());
    }
}
