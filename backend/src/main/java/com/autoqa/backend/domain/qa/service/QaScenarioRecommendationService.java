package com.autoqa.backend.domain.qa.service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.entity.QaScenario;
import com.autoqa.backend.domain.qa.repository.QaScenarioRepository;
import com.autoqa.backend.infrastructure.external.gms.GmsClient;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 실패/부분실패 시나리오에 대해 GMS 로 한 문단 개선 추천을 생성해
 * {@link QaScenario#getRecommendation()} 컬럼에 저장.
 * <p>
 * 호출 시점: {@code QaPipelineOrchestrator.onExecuteDone} 의 persistTree 직후 비동기 백그라운드.
 * <p>
 * 입력은 워커가 만든 suite-report.json 의 {@code scenarioReports[]}.
 * S3 추가 다운로드 없음 — onExecuteDone 가 이미 받아둔 JsonNode 재사용.
 * <p>
 * 매칭: {@code scenarioReports[i].scenarioId} ↔ {@link QaScenario#getExternalScenarioId()}.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaScenarioRecommendationService {

    private static final int CONCURRENCY = 5;
    private static final long TOTAL_TIMEOUT_SEC = 180;

    private static final String SYSTEM_PROMPT = """
            QA 테스트 실패 시나리오 정보를 받아, **개발 지식이 없는 일반 사용자도 이해할 수 있는** 한 문단의 개선 안내를 작성한다.

            규칙:
            - 입력의 errorMessage / errorCode / humanNotes / artifacts.explanation / errorClassification
              에 명시된 사실만 근거로 작성. 추측 금지.
            - 출력은 {"recommendation": "<한 문단 자연어>"} JSON 한 객체만. 다른 텍스트/주석/배열 금지.
            - 한국어 존댓말. "사용자가 사이트에서 무엇을 시도했고, 그게 왜 안 됐는지, 사이트 운영자가 무엇을 고쳐야 하는지" 흐름. 1~2문장.
            - **다음 기술 용어 절대 금지**:
              스텝 / step / stepId / s1, s2, s3 같은 단계 ID
              셀렉터 / locator / nodeId / targetRef / analysisRef / locatorFallback
              타임아웃 / timeout / ms 단위 (대신 "N초")
              waitForNavigation / waitForSelector / 명시적 대기 / 가시성 / 로드 완료
              API / SLA / 컨텍스트 / 인디케이터 / 클릭 이벤트
            - 대신 사용할 일상어:
              "버튼을 눌렀을 때" / "화면이 바뀌었을 때" / "페이지가 N초 동안 반응하지 않아서" /
              "원하는 버튼이 화면에 안 보여서" / "다른 페이지로 잘못 이동해서" 등
            - 모호한 표현 ("확인이 필요합니다", "검토가 필요합니다") 금지. "~~을 ~~하면 됩니다" 같은 구체 안내.

            예시 (참고용, 실제 입력과 다름):
            입력 1 (target_not_found + timeout 조합):
            {"scenario":{"scenarioName":"로그인 - 카카오 버튼 클릭",
              "errorClassification":{"target_not_found":1,"timeout":1}},
             "failedSteps":[
               {"errorCode":"target_not_found","error":"대상 페이지가 /login 인데 현재 /"},
               {"errorCode":"timeout","error":"5000ms 초과"}]}
            출력 1:
            {"recommendation":"로그인 페이지로 이동해야 하는데 메인 페이지에 머물러 있어서 카카오 버튼을 찾지 못했고, 그 다음 단계는 5초를 기다려도 화면이 바뀌지 않아 멈췄습니다. 카카오 버튼이 눌렸을 때 로그인 페이지로 정상 이동하는지, 그리고 페이지가 5초 안에 응답하는지 점검해 주세요."}

            입력 2 (timeout 단독):
            {"scenario":{"scenarioName":"결제 - 결제 진행",
              "errorClassification":{"timeout":1}},
             "failedSteps":[{"errorCode":"timeout","error":"5000ms 초과",
               "name":"결제 진행 버튼 클릭"}]}
            출력 2:
            {"recommendation":"결제 진행 버튼을 누른 뒤 5초가 지나도 결제 화면이 응답하지 않아 진행이 중단됐습니다. 결제 처리가 더 빨리 끝나도록 속도를 개선하거나, 사용자에게 처리 중임을 알려주는 안내 화면을 보여주세요."}
            """;

    private final GmsClient gmsClient;
    private final ObjectMapper objectMapper;
    private final QaScenarioRepository scenarioRepository;
    private final ExecutorService executor = Executors.newFixedThreadPool(CONCURRENCY);

    /**
     * suite-report.scenarioReports 에서 failed/partial 시나리오를 골라 GMS 추천 생성.
     * 시나리오별 병렬 호출 후 모두 끝날 때까지 대기 (최대 {@link #TOTAL_TIMEOUT_SEC}s).
     */
    public void generateForReport(String reportId, JsonNode suiteReport) {
        if (suiteReport == null) {
            log.debug("Recommendation skipped (suiteReport null): reportId={}", reportId);
            return;
        }
        JsonNode scenarioReports = suiteReport.path("scenarioReports");
        if (!scenarioReports.isArray() || scenarioReports.isEmpty()) {
            return;
        }

        Map<String, JsonNode> failingByExternalId = new HashMap<>();
        for (JsonNode sr : scenarioReports) {
            String status = sr.path("status").asText("").toLowerCase();
            if (!"failed".equals(status) && !"partial".equals(status)) continue;
            String externalId = sr.path("scenarioId").asText(null);
            if (externalId == null || externalId.isBlank()) continue;
            failingByExternalId.put(externalId, sr);
        }
        if (failingByExternalId.isEmpty()) {
            log.debug("Recommendation: no failed/partial scenarios, reportId={}", reportId);
            return;
        }

        List<QaScenario> scenarios = scenarioRepository
                .findByPage_Report_IdOrderByPage_IdAscScenarioIndexAsc(reportId);

        List<CompletableFuture<Void>> futures = new ArrayList<>();
        int matched = 0;
        for (QaScenario sc : scenarios) {
            String externalId = sc.getExternalScenarioId();
            if (externalId == null) continue;
            JsonNode report = failingByExternalId.get(externalId);
            if (report == null) continue;
            matched++;
            futures.add(CompletableFuture.runAsync(
                    () -> generateOne(reportId, sc, report), executor));
        }

        if (futures.isEmpty()) {
            log.warn("Recommendation: no DB scenarios matched failing externalIds: reportId={}, failedCount={}",
                    reportId, failingByExternalId.size());
            return;
        }

        try {
            CompletableFuture.allOf(futures.toArray(new CompletableFuture[0]))
                    .get(TOTAL_TIMEOUT_SEC, TimeUnit.SECONDS);
        } catch (Exception e) {
            log.warn("Recommendation: some tasks did not finish in time: reportId={}, reason={}",
                    reportId, e.getMessage());
        }

        log.info("Recommendation generation finished: reportId={}, matched={}, totalFailing={}",
                reportId, matched, failingByExternalId.size());
    }

    private void generateOne(String reportId, QaScenario scenario, JsonNode scenarioReport) {
        try {
            String userPrompt = objectMapper.writeValueAsString(buildSlim(scenarioReport));
            String content;
            try {
                content = gmsClient.chatJson(SYSTEM_PROMPT, userPrompt);
            } catch (Exception e) {
                log.warn("Recommendation GMS call failed: reportId={}, scenarioId={}, reason={}",
                        reportId, scenario.getId(), e.getMessage());
                return;
            }
            JsonNode out;
            try {
                out = objectMapper.readTree(content);
            } catch (Exception e) {
                log.warn("Recommendation parse failed: reportId={}, scenarioId={}, reason={}",
                        reportId, scenario.getId(), e.getMessage());
                return;
            }
            String text = out.path("recommendation").asText(null);
            if (text == null || text.isBlank()) {
                log.warn("Recommendation empty: reportId={}, scenarioId={}", reportId, scenario.getId());
                return;
            }
            scenario.setRecommendation(text);
            scenarioRepository.save(scenario);
            log.info("Recommendation saved: reportId={}, scenarioId={}, len={}",
                    reportId, scenario.getId(), text.length());
        } catch (Exception e) {
            log.warn("Recommendation generation unexpected error: reportId={}, scenarioId={}, reason={}",
                    reportId, scenario.getId(), e.getMessage());
        }
    }

    /**
     * raw JSON 문자열 → JsonNode 변환 후 {@link #previewFromSuiteReport(JsonNode)} 호출.
     * Spring Boot 4 + Jackson 3.x 환경에서 {@code @RequestBody JsonNode} 가 deserialize 안 되기 때문에
     * controller 는 raw String 으로 받고 여기서 변환.
     */
    public Map<String, String> previewFromSuiteReportRaw(String suiteReportRaw) {
        if (suiteReportRaw == null || suiteReportRaw.isBlank()) return new HashMap<>();
        try {
            JsonNode suiteReport = objectMapper.readTree(suiteReportRaw);
            return previewFromSuiteReport(suiteReport);
        } catch (Exception e) {
            log.warn("Recommendation preview JSON parse failed: reason={}", e.getMessage());
            return new HashMap<>();
        }
    }

    /**
     * [테스트/디버그 전용] suite-report JSON 을 받아 DB 영향 없이 GMS 추천 생성만 수행.
     * failed/partial 시나리오만 처리하고 결과를 scenarioId → recommendation 맵으로 반환.
     * Controller 디버그 endpoint 가 사용 — 추후 정리 시 함께 제거.
     */
    public Map<String, String> previewFromSuiteReport(JsonNode suiteReport) {
        Map<String, String> result = new ConcurrentHashMap<>();
        if (suiteReport == null) return result;
        JsonNode scenarioReports = suiteReport.path("scenarioReports");
        if (!scenarioReports.isArray()) return result;

        List<CompletableFuture<Void>> futures = new ArrayList<>();
        for (JsonNode sr : scenarioReports) {
            String status = sr.path("status").asText("").toLowerCase();
            if (!"failed".equals(status) && !"partial".equals(status)) continue;
            String externalId = sr.path("scenarioId").asText(null);
            if (externalId == null || externalId.isBlank()) continue;
            final JsonNode finalSr = sr;
            final String finalExternalId = externalId;
            futures.add(CompletableFuture.runAsync(() -> {
                String text = callGmsRecommendation(finalExternalId, finalSr);
                if (text != null) result.put(finalExternalId, text);
            }, executor));
        }

        try {
            CompletableFuture.allOf(futures.toArray(new CompletableFuture[0]))
                    .get(TOTAL_TIMEOUT_SEC, TimeUnit.SECONDS);
        } catch (Exception e) {
            log.warn("Recommendation preview timed out: reason={}", e.getMessage());
        }
        return result;
    }

    /**
     * GMS 호출 + 응답 파싱. 단순 텍스트 반환. DB 영향 없음. 실패 시 null.
     */
    private String callGmsRecommendation(String scenarioId, JsonNode scenarioReport) {
        try {
            String userPrompt = objectMapper.writeValueAsString(buildSlim(scenarioReport));
            String content = gmsClient.chatJson(SYSTEM_PROMPT, userPrompt);
            JsonNode out = objectMapper.readTree(content);
            String text = out.path("recommendation").asText(null);
            if (text == null || text.isBlank()) {
                log.warn("Recommendation empty: scenarioId={}", scenarioId);
                return null;
            }
            return text;
        } catch (Exception e) {
            log.warn("Recommendation GMS call failed: scenarioId={}, reason={}",
                    scenarioId, e.getMessage());
            return null;
        }
    }

    /**
     * scenarioReport 에서 추천 생성에 필요한 필드만 추출.
     * 토큰 최소화 — console/network errors, locator details 등 제외.
     */
    private Map<String, Object> buildSlim(JsonNode sr) {
        Map<String, Object> scenario = new LinkedHashMap<>();
        scenario.put("scenarioName", sr.path("scenarioName").asText(null));
        scenario.put("status", sr.path("status").asText(null));
        scenario.put("durationMs", sr.path("durationMs").asLong(0L));
        if (sr.path("humanNotes").isArray()) scenario.put("humanNotes", sr.path("humanNotes"));
        JsonNode classification = sr.path("summary").path("errorClassification");
        if (classification.isObject()) scenario.put("errorClassification", filterNonZero(classification));

        List<Map<String, Object>> failedSteps = new ArrayList<>();
        JsonNode stepResults = sr.path("stepResults");
        if (stepResults.isArray()) {
            for (JsonNode step : stepResults) {
                String stepStatus = step.path("status").asText("").toLowerCase();
                if (!"failed".equals(stepStatus) && !"blocked".equals(stepStatus)) continue;
                Map<String, Object> slim = new LinkedHashMap<>();
                slim.put("stepId", step.path("stepId").asText(null));
                slim.put("name", step.path("name").asText(null));
                slim.put("type", step.path("type").asText(null));
                slim.put("status", stepStatus);
                if (step.hasNonNull("error")) slim.put("error", step.path("error").asText());
                if (step.hasNonNull("errorCode")) slim.put("errorCode", step.path("errorCode").asText());
                JsonNode assertion = step.path("assertionResult");
                if (assertion.isObject()) slim.put("assertionResult", assertion);
                JsonNode artifacts = step.path("artifacts");
                if (artifacts.isArray()) {
                    List<JsonNode> explanations = new ArrayList<>();
                    for (JsonNode a : artifacts) {
                        if (a.path("explanation").isArray()) explanations.add(a.path("explanation"));
                    }
                    if (!explanations.isEmpty()) slim.put("explanation", explanations);
                }
                JsonNode challenge = step.path("automationChallenge");
                if (challenge.isObject()) slim.put("automationChallenge", challenge);
                failedSteps.add(slim);
            }
        }

        Map<String, Object> root = new LinkedHashMap<>();
        root.put("scenario", scenario);
        root.put("failedSteps", failedSteps);
        return root;
    }

    /** errorClassification 의 0 인 카운트 제거 — 토큰 절약. */
    private Map<String, Integer> filterNonZero(JsonNode classification) {
        Map<String, Integer> out = new LinkedHashMap<>();
        classification.fields().forEachRemaining(e -> {
            int v = e.getValue().asInt(0);
            if (v > 0) out.put(e.getKey(), v);
        });
        return out;
    }

    @PreDestroy
    void shutdown() {
        executor.shutdown();
        try {
            if (!executor.awaitTermination(10, TimeUnit.SECONDS)) {
                executor.shutdownNow();
            }
        } catch (InterruptedException e) {
            executor.shutdownNow();
            Thread.currentThread().interrupt();
        }
    }
}
