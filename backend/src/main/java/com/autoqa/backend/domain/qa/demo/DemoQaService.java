package com.autoqa.backend.domain.qa.demo;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.ExecuteResultMessage;
import com.autoqa.backend.domain.qa.dto.response.ExecuteResponse;
import com.autoqa.backend.domain.qa.dto.response.PageDiscoverResponse;
import com.autoqa.backend.domain.qa.service.QaPipelineOrchestrator;
import com.autoqa.backend.infrastructure.aws.S3JsonClient;
import com.autoqa.backend.infrastructure.aws.S3UrlPresigner;
import com.autoqa.backend.infrastructure.redis.QaPipelineDetailStage;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.autoqa.backend.infrastructure.redis.RedisConfig;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

@Slf4j
@Service
@RequiredArgsConstructor
public class DemoQaService {

    private static final long TTL_HOURS = 24;
    private static final long DEMO_ANALYSIS_DURATION_MS = 10_000L;
    private static final long DEMO_AI_MODEL_LOAD_DURATION_MS = 3_000L;
    private static final long DEMO_SCENARIO_GENERATION_DURATION_MS = 16_000L;
    private static final String SCENARIO_META_KEY = "qa:scenarios:%s:meta";
    private static final String SCENARIOS_KEY = "qa:scenarios:%s:scenarios";
    private static final String DESCRIPTIONS_KEY = "qa:scenarios:%s:descriptions";
    private static final long MAX_DEMO_FIXTURE_ZIP_BYTES = 500L * 1024 * 1024;

    private final S3Client s3Client;
    private final S3JsonClient s3JsonClient;
    private final S3UrlPresigner s3UrlPresigner;
    private final QaRedisStateService redisStateService;
    private final QaRedisPublisher redisPublisher;
    private final QaPipelineOrchestrator pipelineOrchestrator;
    private final StringRedisTemplate stringRedisTemplate;
    private final ObjectMapper objectMapper;

    @Value("${aws.s3.artifacts-bucket}")
    private String artifactsBucket;

    @Value("${autoqa.demo.default-id:latest}")
    private String defaultDemoId;

    @Value("${autoqa.demo.admin-enabled:false}")
    private boolean demoAdminEnabled;

    @Value("${autoqa.demo.admin-token:}")
    private String demoAdminToken;

    @Value("${autoqa.demo.force-start:false}")
    private boolean demoForceStart;

    public Optional<PageDiscoverResponse> startIfFixtureMatches(String requestedPageUrl, Long userId) {
        String demoId = defaultDemoId;
        String analysisS3Url = s3Url(demoId, "analysis/final-report.json");
        if (!exists(analysisS3Url)) {
            return Optional.empty();
        }
        JsonNode finalReport = s3JsonClient.downloadJson(analysisS3Url);
        if (demoForceStart) {
            log.info("Demo fixture force-start enabled: demoId={}, requestedPageUrl={}", demoId, requestedPageUrl);
            return Optional.of(start(demoId, userId));
        }
        if (!matchesFixtureUrl(requestedPageUrl, finalReport)) {
            return Optional.empty();
        }
        log.info("Demo fixture matched normal QA start: demoId={}, pageUrl={}", demoId, requestedPageUrl);
        return Optional.of(start(demoId, userId));
    }

    public DemoFixtureStatus inspectFixtures(String demoId) {
        List<DemoFixtureFile> files = fixtureFiles(demoId).stream()
                .map(file -> file.withExists(exists(s3Url(demoId, file.path()))))
                .toList();
        boolean ready = files.stream().filter(DemoFixtureFile::required).allMatch(DemoFixtureFile::exists);
        return new DemoFixtureStatus(demoId, ready, files);
    }

    public DemoFixtureUploadResult uploadFixtureZip(String demoId, String token, MultipartFile file) {
        validateDemoAdminToken(token);
        String safeDemoId = sanitizeDemoId(demoId);
        if (file == null || file.isEmpty()) {
            throw new IllegalArgumentException("Demo fixture zip file is empty");
        }
        if (file.getSize() > MAX_DEMO_FIXTURE_ZIP_BYTES) {
            throw new IllegalArgumentException("Demo fixture zip file is too large");
        }

        int uploadedFiles = 0;
        long uploadedBytes = 0L;
        List<String> keys = new ArrayList<>();
        try (ZipInputStream zipInputStream = new ZipInputStream(file.getInputStream())) {
            ZipEntry entry;
            while ((entry = zipInputStream.getNextEntry()) != null) {
                if (entry.isDirectory()) {
                    continue;
                }
                String relativePath = normalizeFixtureZipEntry(entry.getName());
                if (relativePath == null) {
                    continue;
                }
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                zipInputStream.transferTo(output);
                byte[] body = output.toByteArray();
                String key = "demo/" + safeDemoId + "/" + relativePath;
                s3Client.putObject(PutObjectRequest.builder()
                                .bucket(artifactsBucket)
                                .key(key)
                                .contentType(contentType(relativePath))
                                .build(),
                        RequestBody.fromBytes(body));
                uploadedFiles++;
                uploadedBytes += body.length;
                keys.add(key);
            }
        } catch (IOException e) {
            throw new RuntimeException("Failed to upload demo fixture zip", e);
        }

        DemoFixtureStatus status = inspectFixtures(safeDemoId);
        if (!status.ready()) {
            List<String> missing = status.files().stream()
                    .filter(fixtureFile -> fixtureFile.required() && !fixtureFile.exists())
                    .map(DemoFixtureFile::path)
                    .toList();
            throw new IllegalStateException("Uploaded demo fixture is incomplete: " + missing);
        }
        log.info("Uploaded demo fixture zip: demoId={}, files={}, bytes={}",
                safeDemoId, uploadedFiles, uploadedBytes);
        return new DemoFixtureUploadResult(safeDemoId, uploadedFiles, uploadedBytes, true, keys);
    }

    public PageDiscoverResponse start(String demoId, Long userId) {
        DemoFixtureStatus status = inspectFixtures(demoId);
        List<String> missing = status.files().stream()
                .filter(file -> file.required() && !file.exists())
                .map(file -> "demo/" + demoId + "/" + file.path())
                .toList();
        if (!missing.isEmpty()) {
            throw new IllegalStateException("Demo fixture not found: " + missing);
        }

        String reportId = UUID.randomUUID().toString();
        String analysisS3Url = s3Url(demoId, "analysis/final-report.json");
        String suiteS3Url = s3Url(demoId, "scenario/suite.json");
        JsonNode finalReport = s3JsonClient.downloadJson(analysisS3Url);
        JsonNode suite = s3JsonClient.downloadJson(suiteS3Url);
        ArrayNode analysisPages = loadAnalysisPages(demoId, finalReport);
        String pageUrl = firstText(
                finalReport.path("originalUrl"),
                suite.path("environment").path("baseURL"),
                suite.path("baseURL"));

        QaPipelineState state = QaPipelineState.builder()
                .reportId(reportId)
                .userId(userId)
                .pageUrl(pageUrl)
                .analysisS3Url(analysisS3Url)
                .suiteS3Url(suiteS3Url)
                .status("PAGE_ANALYZING")
                .detailStage(QaPipelineDetailStage.PAGE_ANALYSIS_REQUESTED)
                .detailMessage(QaPipelineDetailStage.defaultMessage(QaPipelineDetailStage.PAGE_ANALYSIS_REQUESTED))
                .detailSource("backend-demo")
                .detailOrder(QaPipelineDetailStage.order(QaPipelineDetailStage.PAGE_ANALYSIS_REQUESTED))
                .detailUpdatedAt(LocalDateTime.now())
                .createdAt(LocalDateTime.now())
                .analysisGraph(toJson(buildAnalysisGraph(finalReport)))
                .analysisPages(toObjectList(analysisPages))
                .demoMode(true)
                .demoId(demoId)
                .build();
        redisStateService.save(state);

        seedScenarioCache(reportId, demoId, suite);
        publishPageDiscover(reportId, "PAGE_ANALYSIS_STARTED", "데모 페이지 분석 시작", Map.of("pageUrl", pageUrl));

        CompletableFuture.runAsync(() -> replayStartFlow(reportId, demoId, analysisPages, finalReport, suite));

        return PageDiscoverResponse.builder()
                .reportId(reportId)
                .pageUrl(pageUrl)
                .status("PAGE_ANALYZING")
                .createdAt(state.getCreatedAt())
                .build();
    }

    public boolean isDemoReport(QaPipelineState state) {
        return Boolean.TRUE.equals(state.getDemoMode()) && state.getDemoId() != null && !state.getDemoId().isBlank();
    }

    public ExecuteResponse execute(String reportId, String testBrowser) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);
        if (!isDemoReport(state)) {
            throw new IllegalStateException("Not a demo report: " + reportId);
        }
        redisStateService.modifyWithDetailStage(reportId, s -> {
            s.setStatus("EXECUTING");
            return redisStateService.applyDetailStage(
                    s,
                    QaPipelineDetailStage.EXECUTING,
                    QaPipelineDetailStage.defaultMessage(QaPipelineDetailStage.EXECUTING),
                    "backend-demo");
        });
        redisPublisher.publishReportExecute(reportId, QaEvent.builder()
                .eventType("EXECUTE_STARTED")
                .reportId(reportId)
                .message("데모 QA 실행 시작")
                .data(Map.of("testBrowser", testBrowser))
                .build());

        CompletableFuture.runAsync(() -> replayExecuteFlow(reportId, state.getDemoId()));

        return ExecuteResponse.builder()
                .status("started")
                .reportId(reportId)
                .testBrowser(testBrowser)
                .build();
    }

    private void replayStartFlow(String reportId,
                                 String demoId,
                                 ArrayNode analysisPages,
                                 JsonNode finalReport,
                                 JsonNode suite) {
        try {
            long analysisStartedAt = System.currentTimeMillis();
            redisStateService.updateDetailStage(reportId, QaPipelineDetailStage.ANALYSIS_SERVER_STARTING,
                    QaPipelineDetailStage.defaultMessage(QaPipelineDetailStage.ANALYSIS_SERVER_STARTING), "backend-demo");
            sleep(500);
            redisStateService.updateDetailStage(reportId, QaPipelineDetailStage.SITE_ANALYZING,
                    QaPipelineDetailStage.defaultMessage(QaPipelineDetailStage.SITE_ANALYZING), "backend-demo");

            int total = Math.max(analysisPages.size(), 1);
            int idx = 0;
            for (JsonNode page : analysisPages) {
                idx++;
                ObjectNode pageEvent = withJobId(analysisPageEvent(reportId, page, idx, total));
                prepareRealtimePayload(pageEvent, reportId);
                publishProgress(reportId, pageEvent);
                sleep(650);
            }
            sleepRemaining(analysisStartedAt, DEMO_ANALYSIS_DURATION_MS);

            ObjectNode artifactsReady = objectMapper.createObjectNode();
            artifactsReady.put("kind", "realtime-event");
            artifactsReady.put("eventType", "ANALYSIS_ARTIFACTS_READY");
            artifactsReady.put("jobId", reportId);
            artifactsReady.put("stage", "analysis");
            artifactsReady.set("analysis", buildAnalysisGraph(finalReport));
            prepareRealtimePayload(artifactsReady, reportId);
            publishProgress(reportId, artifactsReady);

            publishPageDiscover(reportId, "PAGE_ANALYSIS_DONE", "데모 페이지 분석 완료",
                    Map.of("analysisS3Url", s3Url(demoId, "analysis/final-report.json")));

            redisStateService.updateDetailStage(reportId, QaPipelineDetailStage.AI_SERVER_REQUESTED,
                    QaPipelineDetailStage.defaultMessage(QaPipelineDetailStage.AI_SERVER_REQUESTED), "backend-demo");
            publishScenarioGenerate(reportId, "SCENARIO_GENERATE_STARTED", "데모 시나리오 생성 시작", Map.of());
            sleep(DEMO_AI_MODEL_LOAD_DURATION_MS);
            redisStateService.updateDetailStage(reportId, QaPipelineDetailStage.SCENARIO_GENERATING,
                    QaPipelineDetailStage.defaultMessage(QaPipelineDetailStage.SCENARIO_GENERATING), "backend-demo");
            sleep(DEMO_SCENARIO_GENERATION_DURATION_MS);
            redisStateService.modifyWithDetailStage(reportId, state -> {
                state.setStatus("READY_TO_EXECUTE");
                return redisStateService.applyDetailStage(
                        state,
                        QaPipelineDetailStage.VALIDATING_AND_PREPARING,
                        QaPipelineDetailStage.defaultMessage(QaPipelineDetailStage.VALIDATING_AND_PREPARING),
                        "backend-demo");
            });
            publishScenarioGenerate(reportId, "SCENARIO_GENERATE_DONE", "데모 시나리오 생성 완료",
                    Map.of("scenarioCount", suite.path("scenarios").size(), "scenariosS3Url", s3Url(demoId, "scenario/suite.json")));
        } catch (Exception e) {
            log.error("Demo start replay failed: reportId={}, reason={}", reportId, e.getMessage(), e);
            redisStateService.markFailed(reportId, "DEMO_START_REPLAY: " + e.getMessage());
        }
    }

    private void replayExecuteFlow(String reportId, String demoId) {
        try {
            ArrayNode events = loadRealtimeEvents(demoId);

            for (JsonNode item : events) {
                long delayMs = item.path("delayMs").asLong(0L);
                if (delayMs > 0) sleep(delayMs);
                JsonNode event = item.path("event");
                if (!event.isObject()) continue;
                ObjectNode payload = (ObjectNode) event.deepCopy();
                prepareRealtimePayload(payload, reportId);
                publishProgress(reportId, withJobId(payload));
            }

            ExecuteResultMessage done = buildExecuteResultMessage(reportId, demoId);
            pipelineOrchestrator.onExecuteDone(reportId, done);
            publishExecuteDone(reportId, done);
        } catch (Exception e) {
            log.error("Demo execute replay failed: reportId={}, reason={}", reportId, e.getMessage(), e);
            redisStateService.markFailed(reportId, "DEMO_EXECUTE_REPLAY: " + e.getMessage());
        }
    }

    private void sleepRemaining(long startedAtMs, long targetDurationMs) {
        long elapsed = System.currentTimeMillis() - startedAtMs;
        long remaining = targetDurationMs - elapsed;
        if (remaining > 0) {
            sleep(remaining);
        }
    }

    private void seedScenarioCache(String reportId, String demoId, JsonNode suite) {
        if (!suite.isObject()) {
            throw new IllegalStateException("Demo suite must be a JSON object");
        }
        JsonNode scenarios = suite.path("scenarios");
        if (!scenarios.isArray()) {
            throw new IllegalStateException("Demo suite.scenarios must be an array");
        }

        ObjectNode meta = (ObjectNode) suite.deepCopy();
        meta.remove("scenarios");
        putRedis(String.format(SCENARIO_META_KEY, reportId), meta);
        putRedis(String.format(SCENARIOS_KEY, reportId), scenarios);

        JsonNode descriptions = downloadOptionalJson(s3Url(demoId, "scenario/scenario-descriptions.json"));
        if (descriptions != null) {
            putRedis(String.format(DESCRIPTIONS_KEY, reportId), descriptions);
        }
    }

    private ArrayNode loadAnalysisPages(String demoId, JsonNode finalReport) {
        JsonNode explicit = downloadOptionalJson(s3Url(demoId, "analysis/analysis-pages.json"));
        if (explicit != null && explicit.isArray()) {
            return (ArrayNode) explicit;
        }
        ArrayNode out = objectMapper.createArrayNode();
        JsonNode pages = finalReport.path("pages");
        if (pages.isArray()) {
            for (JsonNode page : pages) {
                ObjectNode item = objectMapper.createObjectNode();
                item.put("pageIndex", page.path("pageIndex").asInt(out.size() + 1));
                item.put("url", page.path("url").asText(finalReport.path("originalUrl").asText("")));
                item.put("path", pathOf(item.path("url").asText()));
                item.put("title", page.path("title").asText(item.path("url").asText()));
                item.put("status", normalizeAnalysisStatus(page.path("status").asText(null)));
                if (!page.path("parentPageIndex").isMissingNode() && !page.path("parentPageIndex").isNull()) {
                    ObjectNode parent = item.putObject("discoveredFrom");
                    parent.put("pageIndex", page.path("parentPageIndex").asInt());
                    parent.put("url", page.path("parentUrl").asText(""));
                    parent.put("path", pathOf(page.path("parentUrl").asText("")));
                }
                out.add(item);
            }
        }
        if (out.isEmpty()) {
            ObjectNode page = objectMapper.createObjectNode();
            page.put("pageIndex", 1);
            page.put("url", finalReport.path("originalUrl").asText(""));
            page.put("path", pathOf(page.path("url").asText()));
            page.put("title", page.path("url").asText());
            page.put("status", "analyzed_successfully");
            out.add(page);
        }
        return out;
    }

    private ArrayNode loadRealtimeEvents(String demoId) {
        JsonNode explicit = downloadOptionalJson(s3Url(demoId, "execute/realtime-events.json"));
        if (explicit != null && explicit.isArray()) {
            return (ArrayNode) explicit;
        }
        JsonNode suiteReport = s3JsonClient.downloadJson(s3Url(demoId, "execute/suite-report.json"));
        return buildDefaultRealtimeEvents(suiteReport);
    }

    private ArrayNode buildDefaultRealtimeEvents(JsonNode suiteReport) {
        ArrayNode events = objectMapper.createArrayNode();
        JsonNode scenarios = suiteReport.path("scenarioReports");
        if (!scenarios.isArray() || scenarios.isEmpty()) {
            return events;
        }

        int scenarioIndex = 0;
        for (JsonNode scenario : scenarios) {
            String scenarioId = scenario.path("scenarioId").asText("DEMO-" + (scenarioIndex + 1));
            String scenarioName = scenario.path("scenarioName").asText(scenarioId);

            events.add(wrapEvent(scenarioIndex == 0 ? 0 : 500,
                    scenarioEvent("EXECUTION_SCENARIO_STARTED", scenarioId, scenarioName, scenarioIndex, "RUNNING", null)));

            int stepIndex = 0;
            JsonNode steps = scenario.path("stepResults");
            if (steps.isArray()) {
                for (JsonNode step : steps) {
                    events.add(wrapEvent(200, stepEvent(
                            "EXECUTION_STEP_STARTED",
                            scenarioId,
                            scenarioIndex,
                            step,
                            stepIndex,
                            "RUNNING",
                            null)));
                    events.add(wrapEvent(resolveStepDelay(step), stepEvent(
                            "EXECUTION_STEP_FINISHED",
                            scenarioId,
                            scenarioIndex,
                            step,
                            stepIndex,
                            normalizeRealtimeStatus(step.path("status").asText("passed")),
                            firstScreenshotUrl(step))));
                    stepIndex++;
                }
            }
            events.add(wrapEvent(500, scenarioEvent(
                    "EXECUTION_SCENARIO_FINISHED",
                    scenarioId,
                    scenarioName,
                    scenarioIndex,
                    normalizeRealtimeStatus(scenario.path("status").asText("failed")),
                    firstNonBlank(
                            scenario.path("videoS3Url").asText(null),
                            scenario.path("videoArtifact").path("s3Url").asText(null),
                            scenario.path("videoUrl").asText(null),
                            null))));
            scenarioIndex++;
        }
        return events;
    }

    private ObjectNode scenarioEvent(String eventType,
                                     String scenarioId,
                                     String scenarioName,
                                     int scenarioIndex,
                                     String status,
                                     String videoUrl) {
        ObjectNode event = objectMapper.createObjectNode();
        event.put("kind", "realtime-event");
        event.put("eventType", eventType);
        event.put("stage", "execute");
        event.put("status", status);
        ObjectNode scenario = event.putObject("scenario");
        scenario.put("scenarioId", scenarioId);
        scenario.put("scenarioIndex", scenarioIndex);
        scenario.put("scenarioName", scenarioName);
        scenario.put("status", status);
        if (videoUrl != null) scenario.put("videoUrl", videoUrl);
        return event;
    }

    private ObjectNode stepEvent(String eventType,
                                 String scenarioId,
                                 int scenarioIndex,
                                 JsonNode step,
                                 int stepIndex,
                                 String status,
                                 String screenshotUrl) {
        ObjectNode event = objectMapper.createObjectNode();
        event.put("kind", "realtime-event");
        event.put("eventType", eventType);
        event.put("stage", "execute");
        event.put("status", status);
        event.put("message", buildStepMessage(eventType, step, stepIndex, status));
        ObjectNode scenario = event.putObject("scenario");
        scenario.put("scenarioId", scenarioId);
        scenario.put("scenarioIndex", scenarioIndex);
        ObjectNode s = event.putObject("step");
        s.put("stepIndex", stepIndex);
        s.put("stepId", step.path("stepId").asText("step-" + (stepIndex + 1)));
        s.put("name", step.path("name").asText(step.path("type").asText("step")));
        s.put("status", status);
        s.put("durationMs", step.path("durationMs").asLong(0L));
        if (screenshotUrl != null) {
            s.put("screenshotUrl", screenshotUrl);
        }
        if ("FAILED".equals(status) || "BLOCKED".equals(status)) {
            ObjectNode failure = s.putObject("failure");
            failure.put("reason", extractFailureReason(step));
            failure.put("errorCode", step.path("errorCode").asText("DEMO_FAILURE"));
            failure.put("screenshotAvailable", screenshotUrl != null);
        }
        return event;
    }

    private ObjectNode wrapEvent(long delayMs, ObjectNode event) {
        ObjectNode wrapper = objectMapper.createObjectNode();
        wrapper.put("delayMs", delayMs);
        wrapper.set("event", event);
        return wrapper;
    }

    private ExecuteResultMessage buildExecuteResultMessage(String reportId, String demoId) {
        JsonNode suiteReport = s3JsonClient.downloadJson(s3Url(demoId, "execute/suite-report.json"));
        ExecuteResultMessage msg = new ExecuteResultMessage();
        msg.setEventVersion("1.0");
        msg.setProducer("backend-demo");
        msg.setEventType("QA_EXECUTE_DONE");
        msg.setJobType("QA_EXECUTE");
        msg.setStatus(suiteReport.path("status").asText("FAILED").toUpperCase());
        msg.setJobId(reportId);
        msg.setResultS3Url(s3Url(demoId, "execute/suite-report.json"));
        msg.setArtifactPrefix("s3://" + artifactsBucket + "/demo/" + demoId + "/execute/");
        msg.setDurationMs(suiteReport.path("durationMs").asLong(0L));
        msg.setCompletedAt(Instant.now().toString());
        msg.setEmittedAt(Instant.now().toString());

        JsonNode summary = suiteReport.path("summary");
        ExecuteResultMessage.ExecuteSummary s = new ExecuteResultMessage.ExecuteSummary();
        s.setTotalScenarios(summary.path("totalScenarios").asInt(suiteReport.path("scenarioReports").size()));
        s.setPassed(summary.path("passed").asInt(0));
        s.setPartial(summary.path("partial").asInt(0));
        s.setFailed(summary.path("failed").asInt(0));
        s.setAssertionPassedCount(summary.path("assertionPassedCount").asInt(0));
        s.setAssertionFailedCount(summary.path("assertionFailedCount").asInt(0));
        msg.setSummary(s);
        return msg;
    }

    private ObjectNode analysisPageEvent(String reportId, JsonNode page, int current, int total) {
        ObjectNode event = objectMapper.createObjectNode();
        event.put("kind", "realtime-event");
        event.put("eventType", "ANALYSIS_PAGE_COMPLETED");
        event.put("jobId", reportId);
        event.put("stage", "analysis");
        ObjectNode progress = event.putObject("progress");
        progress.put("scope", "analysis");
        progress.put("unit", "page");
        progress.put("current", current);
        progress.put("total", total);
        progress.put("percent", Math.round((current * 100.0) / Math.max(total, 1)));
        ObjectNode analysis = event.putObject("analysis");
        analysis.set("page", page.deepCopy());
        return event;
    }

    private ObjectNode buildAnalysisGraph(JsonNode finalReport) {
        ObjectNode analysis = objectMapper.createObjectNode();
        ObjectNode summary = analysis.putObject("summary");
        summary.put("totalPages", finalReport.path("pages").size());
        summary.put("rootHost", finalReport.path("rootHost").asText(""));
        summary.put("originalUrl", finalReport.path("originalUrl").asText(""));
        ObjectNode graph = analysis.putObject("graph");
        graph.put("nodeCount", finalReport.path("nodes").size());
        graph.put("edgeCount", finalReport.path("graphVisualization").path("graphStats").path("totalEdges").asInt(0));
        analysis.set("pages", finalReport.path("pages").deepCopy());
        return analysis;
    }

    private ObjectNode withJobId(ObjectNode payload) {
        payload.put("jobId", payload.path("jobId").asText(""));
        if (payload.path("jobId").asText("").isBlank()) {
            // caller replaces the blank immediately after this method in publishProgress overload.
        }
        return payload;
    }

    private void publishProgress(String reportId, ObjectNode payload) {
        try {
            if (payload.path("jobId").asText("").isBlank()) payload.put("jobId", reportId);
            if (!payload.has("timestamp")) payload.put("timestamp", Instant.now().toString());
            stringRedisTemplate.convertAndSend(
                    RedisConfig.PROGRESS_CHANNEL_PREFIX + reportId,
                    objectMapper.writeValueAsString(payload));
        } catch (Exception e) {
            throw new RuntimeException("Demo progress publish failed: " + e.getMessage(), e);
        }
    }

    private void publishPageDiscover(String reportId, String eventType, String message, Object data) {
        redisPublisher.publishReportPageDiscover(reportId, QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .message(message)
                .data(data)
                .build());
    }

    private void publishScenarioGenerate(String reportId, String eventType, String message, Object data) {
        redisPublisher.publishReportScenarioGenerate(reportId, QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .message(message)
                .data(data)
                .build());
    }

    private void publishExecuteDone(String reportId, ExecuteResultMessage msg) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("resultS3Url", msg.getResultS3Url());
        if (msg.getSummary() != null) {
            ExecuteResultMessage.ExecuteSummary s = msg.getSummary();
            data.put("totalScenarios", s.getTotalScenarios());
            data.put("passed", s.getPassed());
            data.put("partial", s.getPartial());
            data.put("failed", s.getFailed());
        }
        redisPublisher.publishReportExecute(reportId, QaEvent.builder()
                .eventType("QA_EXECUTE_DONE")
                .reportId(reportId)
                .message("데모 실행 결과 저장 완료")
                .data(data)
                .build());
    }

    private void putRedis(String key, Object value) {
        try {
            stringRedisTemplate.opsForValue().set(
                    key,
                    objectMapper.writeValueAsString(value),
                    TTL_HOURS,
                    TimeUnit.HOURS);
        } catch (Exception e) {
            throw new RuntimeException("Redis fixture seed failed: " + key, e);
        }
    }

    private JsonNode downloadOptionalJson(String s3Url) {
        try {
            return exists(s3Url) ? s3JsonClient.downloadJson(s3Url) : null;
        } catch (Exception e) {
            log.warn("Optional demo fixture read failed: {}, reason={}", s3Url, e.getMessage());
            return null;
        }
    }

    private boolean exists(String s3Url) {
        try {
            S3Ref ref = parseS3(s3Url);
            s3Client.headObject(HeadObjectRequest.builder().bucket(ref.bucket()).key(ref.key()).build());
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private List<DemoFixtureFile> fixtureFiles(String demoId) {
        return List.of(
                new DemoFixtureFile("demo-manifest.json", false, false),
                new DemoFixtureFile("analysis/final-report.json", true, false),
                new DemoFixtureFile("analysis/analysis-pages.json", false, false),
                new DemoFixtureFile("scenario/suite.json", true, false),
                new DemoFixtureFile("scenario/scenario-descriptions.json", false, false),
                new DemoFixtureFile("execute/suite-report.json", true, false),
                new DemoFixtureFile("execute/realtime-events.json", false, false)
        );
    }

    private String s3Url(String demoId, String relativePath) {
        return "s3://" + artifactsBucket + "/demo/" + demoId + "/" + relativePath;
    }

    private S3Ref parseS3(String s3Url) {
        if (s3Url == null || !s3Url.startsWith("s3://")) {
            throw new IllegalArgumentException("Not an s3:// URL: " + s3Url);
        }
        String withoutScheme = s3Url.substring("s3://".length());
        int slash = withoutScheme.indexOf('/');
        if (slash < 0) throw new IllegalArgumentException("Invalid s3:// URL: " + s3Url);
        return new S3Ref(withoutScheme.substring(0, slash), withoutScheme.substring(slash + 1));
    }

    private List<Map<String, Object>> toObjectList(ArrayNode arr) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (JsonNode node : arr) {
            out.add(objectMapper.convertValue(node, new com.fasterxml.jackson.core.type.TypeReference<>() {}));
        }
        return out;
    }

    private String toJson(JsonNode node) {
        try {
            return objectMapper.writeValueAsString(node);
        } catch (Exception e) {
            return null;
        }
    }

    private String firstText(JsonNode... nodes) {
        for (JsonNode node : nodes) {
            if (node != null && node.isTextual() && !node.asText().isBlank()) return node.asText();
        }
        return "";
    }

    private String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) return value;
        }
        return null;
    }

    private boolean sameUrl(String a, String b) {
        String left = normalizeUrl(a);
        String right = normalizeUrl(b);
        return !left.isBlank() && left.equals(right);
    }

    private boolean matchesFixtureUrl(String requestedPageUrl, JsonNode finalReport) {
        if (sameUrl(requestedPageUrl, firstText(finalReport.path("originalUrl"), finalReport.path("pageUrl"), finalReport.path("finalUrl")))) {
            return true;
        }
        JsonNode pages = finalReport.path("pages");
        if (pages.isArray()) {
            for (JsonNode page : pages) {
                if (sameUrl(requestedPageUrl, firstText(page.path("url"), page.path("finalUrl"), page.path("offendingUrl")))) {
                    return true;
                }
            }
        }
        return false;
    }

    private String normalizeUrl(String value) {
        if (value == null || value.isBlank()) return "";
        try {
            String raw = value.trim();
            if (!raw.matches("^[a-zA-Z][a-zA-Z0-9+.-]*://.*")) {
                raw = "https://" + raw;
            }
            java.net.URI uri = java.net.URI.create(raw);
            String scheme = uri.getScheme() == null ? "https" : uri.getScheme().toLowerCase();
            String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase();
            String path = uri.getPath() == null || uri.getPath().isBlank() ? "/" : uri.getPath();
            path = path.replaceFirst("/+$", "");
            if (path.isBlank()) path = "/";
            String query = uri.getQuery() == null ? "" : "?" + uri.getQuery();
            return scheme + "://" + host + path + query;
        } catch (Exception e) {
            return value.trim().replaceFirst("/+$", "");
        }
    }

    private String normalizeAnalysisStatus(String status) {
        if (status == null || status.isBlank()) return "analyzed_successfully";
        if (status.toLowerCase().contains("failed")) return "manual_verification_required";
        if (status.toLowerCase().contains("out_of_scope")) return "manual_verification_required";
        return "analyzed_successfully";
    }

    private String pathOf(String url) {
        try {
            return java.net.URI.create(url).getPath();
        } catch (Exception e) {
            return "/";
        }
    }

    private void prepareRealtimePayload(JsonNode node, String reportId) {
        if (node == null) return;
        if (node.isObject()) {
            ObjectNode obj = (ObjectNode) node;
            obj.fields().forEachRemaining(entry -> {
                JsonNode value = entry.getValue();
                if (value.isTextual()) {
                    String text = value.asText().replace("{REPORT_ID}", reportId);
                    obj.put(entry.getKey(), s3UrlPresigner.presignOrPassthrough(text));
                } else {
                    prepareRealtimePayload(value, reportId);
                }
            });
        } else if (node.isArray()) {
            for (JsonNode child : node) prepareRealtimePayload(child, reportId);
        }
    }

    private long resolveStepDelay(JsonNode step) {
        long duration = step.path("durationMs").asLong(0L);
        if (duration <= 0) return 500L;
        return Math.max(350L, Math.min(1200L, duration / 5L));
    }

    private String normalizeRealtimeStatus(String status) {
        String s = status == null ? "" : status.toLowerCase();
        return switch (s) {
            case "passed", "retried_then_passed" -> "PASSED";
            case "partial" -> "PARTIAL";
            case "skipped" -> "SKIPPED";
            case "blocked" -> "BLOCKED";
            case "failed", "error" -> "FAILED";
            case "running" -> "RUNNING";
            default -> status == null || status.isBlank() ? "PASSED" : status.toUpperCase();
        };
    }

    private String firstScreenshotUrl(JsonNode step) {
        JsonNode artifacts = step.path("artifacts");
        if (!artifacts.isArray()) return null;
        for (JsonNode artifact : artifacts) {
            if (!"screenshot".equalsIgnoreCase(artifact.path("type").asText(""))) continue;
            String url = firstNonBlank(
                    artifact.path("s3Url").asText(null),
                    artifact.path("url").asText(null),
                    artifact.path("presignedUrl").asText(null),
                    null);
            if (url != null) return url;
        }
        return null;
    }

    private String extractFailureReason(JsonNode step) {
        JsonNode error = step.path("error");
        if (error.isObject()) {
            String msg = error.path("message").asText(null);
            if (msg != null && !msg.isBlank()) return msg;
        }
        if (error.isTextual() && !error.asText().isBlank()) return error.asText();
        return firstNonBlank(step.path("errorMessage").asText(null), "스텝 실행에 실패했습니다.");
    }

    private String buildStepMessage(String eventType, JsonNode step, int stepIndex, String status) {
        String name = step.path("name").asText(step.path("stepId").asText("step"));
        if ("EXECUTION_STEP_STARTED".equals(eventType)) {
            return (stepIndex + 1) + "번 스텝 시작: " + name;
        }
        if ("FAILED".equals(status) || "BLOCKED".equals(status)) {
            return (stepIndex + 1) + "번 스텝 실패: " + name + ". 이유: " + extractFailureReason(step);
        }
        return (stepIndex + 1) + "번 스텝 완료: " + name;
    }

    private void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException("Interrupted", e);
        }
    }

    private void validateDemoAdminToken(String token) {
        if (!demoAdminEnabled) {
            throw new AccessDeniedException("Demo fixture upload API is disabled");
        }
        if (demoAdminToken == null || demoAdminToken.isBlank()) {
            throw new IllegalStateException("Demo fixture upload token is not configured");
        }
        if (!demoAdminToken.equals(token)) {
            throw new AccessDeniedException("Invalid demo fixture upload token");
        }
    }

    private String sanitizeDemoId(String demoId) {
        if (demoId == null || !demoId.matches("[A-Za-z0-9._-]{1,64}")) {
            throw new IllegalArgumentException("Invalid demoId");
        }
        return demoId;
    }

    private String normalizeFixtureZipEntry(String rawName) {
        String name = rawName.replace('\\', '/');
        while (name.startsWith("/")) {
            name = name.substring(1);
        }
        if (name.isBlank() || name.contains("..")) {
            throw new IllegalArgumentException("Invalid zip entry path: " + rawName);
        }
        if (name.equals("demo-manifest.json")) {
            return name;
        }
        if (name.endsWith("/demo-manifest.json")) {
            return "demo-manifest.json";
        }
        String[] allowedRoots = {"analysis", "scenario", "execute"};
        for (String root : allowedRoots) {
            if (name.startsWith(root + "/")) {
                return name;
            }
            int marker = name.indexOf("/" + root + "/");
            if (marker >= 0) {
                return name.substring(marker + 1);
            }
        }
        return null;
    }

    private String contentType(String relativePath) {
        String path = relativePath.toLowerCase();
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
        if (path.endsWith(".webm")) return "video/webm";
        if (path.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private record S3Ref(String bucket, String key) {}

    public record DemoFixtureStatus(String demoId, boolean ready, List<DemoFixtureFile> files) {}

    public record DemoFixtureUploadResult(
            String demoId,
            int uploadedFiles,
            long uploadedBytes,
            boolean ready,
            List<String> keys) {}

    public record DemoFixtureFile(String path, boolean required, boolean exists) {
        DemoFixtureFile withExists(boolean exists) {
            return new DemoFixtureFile(path, required, exists);
        }
    }
}
