package com.autoqa.backend.domain.qa.service;

import com.autoqa.backend.common.config.property.GmsProperties;
import com.autoqa.backend.infrastructure.aws.S3JsonClient;
import com.autoqa.backend.infrastructure.external.gms.GmsClient;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * GmsScenarioFixerService 의 page filter / top-up / drop 정책 단위 테스트.
 * Redis/S3/GMS 외부 호출은 모두 모킹.
 */
@ExtendWith(MockitoExtension.class)
class GmsScenarioFixerServiceTest {

    @Mock GmsClient gmsClient;
    @Mock GmsProperties gmsProperties;
    @Mock StringRedisTemplate stringRedisTemplate;
    @Mock ValueOperations<String, String> valueOps;
    @Mock S3JsonClient s3JsonClient;
    @Mock QaRedisStateService redisStateService;

    GmsScenarioFixerService fixer;
    final ObjectMapper mapper = new ObjectMapper();

    private static final String REPORT_ID = "rep-1";
    private static final String SCN_KEY = "qa:scenarios:rep-1:scenarios";
    private static final String ANALYSIS_S3 = "s3://x/analysis.json";

    @BeforeEach
    void setUp() {
        fixer = new GmsScenarioFixerService(
                gmsClient, gmsProperties, mapper, stringRedisTemplate, s3JsonClient, redisStateService);
    }

    private void stubAnalysisReport(String analysisJson) throws Exception {
        QaPipelineState state = new QaPipelineState();
        state.setAnalysisS3Url(ANALYSIS_S3);
        when(redisStateService.get(REPORT_ID)).thenReturn(state);
        when(s3JsonClient.downloadJson(ANALYSIS_S3)).thenReturn(mapper.readTree(analysisJson));
    }

    private void stubScenarios(String scenariosJson) {
        when(stringRedisTemplate.opsForValue()).thenReturn(valueOps);
        when(valueOps.get(SCN_KEY)).thenReturn(scenariosJson);
    }

    // ───────────────────────────────────────────────────────────────────────
    // pickRelevantElements (간접 검증 via GMS user prompt capture)
    // ───────────────────────────────────────────────────────────────────────

    @Test
    @DisplayName("page filter: scenario nodeId prefix 와 매칭되는 페이지 element 만 GMS 후보로 전달")
    void pickRelevantElements_filtersByPage() throws Exception {
        String analysisJson = """
                {
                  "elements": [
                    {"id":"p001:n-1","actionType":"click","tag":"a","pageUrl":"https://x/"},
                    {"id":"p001:n-2","actionType":"fill","tag":"input","pageUrl":"https://x/"},
                    {"id":"p003_signup:n-10","actionType":"fill","tag":"input","pageUrl":"https://x/signup"},
                    {"id":"p003_signup:n-11","actionType":"click","tag":"button","pageUrl":"https://x/signup"},
                    {"id":"p003_signup:n-12","actionType":"assert","tag":"label","pageUrl":"https://x/signup"}
                  ]
                }
                """;
        String scenariosJson = """
                [
                  {"scenarioId":"S1","title":"signup",
                   "steps":[
                     {"stepId":"s1","type":"waitFor","targetRef":{"nodeId":"p003_signup:n-999"}},
                     {"stepId":"s2","type":"expect","assertion":{"matcher":"toBeVisible","targetRef":{"nodeId":"p003_signup:n-999"}}}
                   ]}
                ]
                """;
        stubAnalysisReport(analysisJson);
        stubScenarios(scenariosJson);
        when(gmsClient.chatJson(anyString(), anyString(), any(), any()))
                .thenReturn("{\"scenarioId\":\"S1\",\"title\":\"signup\",\"steps\":[]}");

        fixer.fixInRedis(REPORT_ID, List.of(
                "[scenario S1] step[s1] targetRef.nodeId \"p003_signup:n-999\" does not exist in the loaded analysis report"
        ));

        ArgumentCaptor<String> userPromptCap = ArgumentCaptor.forClass(String.class);
        verify(gmsClient).chatJson(anyString(), userPromptCap.capture(), any(), any());
        String userPrompt = userPromptCap.getValue();

        assertThat(userPrompt).contains("p003_signup:n-10");
        assertThat(userPrompt).contains("p003_signup:n-11");
        assertThat(userPrompt).contains("p003_signup:n-12");
        assertThat(userPrompt).doesNotContain("\"nodeId\":\"p001:n-1\"");
        assertThat(userPrompt).doesNotContain("\"nodeId\":\"p001:n-2\"");
    }

    @Test
    @DisplayName("top-up: waitFor/expect 만 가진 시나리오도 같은 페이지 element 로 available_elements 채워짐")
    void pickRelevantElements_topUpForWaitForExpectOnly() throws Exception {
        String analysisJson = """
                {
                  "elements": [
                    {"id":"p003_signup:n-10","actionType":"fill","tag":"input","pageUrl":"https://x/signup"},
                    {"id":"p003_signup:n-12","actionType":"assert","tag":"label","pageUrl":"https://x/signup"}
                  ]
                }
                """;
        // actionType 매핑에 없는 step type (waitFor/expect) 만 — 이전 코드는 0개 후보 반환했음
        String scenariosJson = """
                [
                  {"scenarioId":"S1","title":"signup",
                   "steps":[
                     {"stepId":"s1","type":"waitFor","targetRef":{"nodeId":"p003_signup:n-999"}},
                     {"stepId":"s2","type":"expect","assertion":{"matcher":"toContainText","targetRef":{"nodeId":"p003_signup:n-999"},"value":"PW"}}
                   ]}
                ]
                """;
        stubAnalysisReport(analysisJson);
        stubScenarios(scenariosJson);
        when(gmsClient.chatJson(anyString(), anyString(), any(), any()))
                .thenReturn("{\"scenarioId\":\"S1\",\"title\":\"signup\",\"steps\":[]}");

        fixer.fixInRedis(REPORT_ID, List.of(
                "[scenario S1] step[s1] targetRef.nodeId \"p003_signup:n-999\" does not exist in the loaded analysis report"
        ));

        ArgumentCaptor<String> userPromptCap = ArgumentCaptor.forClass(String.class);
        verify(gmsClient).chatJson(anyString(), userPromptCap.capture(), any(), any());
        String userPrompt = userPromptCap.getValue();

        assertThat(userPrompt).contains("p003_signup:n-10");
        assertThat(userPrompt).contains("p003_signup:n-12");
    }

    // ───────────────────────────────────────────────────────────────────────
    // fixInRedis drop 정책
    // ───────────────────────────────────────────────────────────────────────

    @Test
    @DisplayName("fixInRedis: 에러 없는 건 keep, 보정 성공은 replace, 보정 실패는 drop")
    void fixInRedis_dropPolicy_mixedResult() throws Exception {
        String analysisJson = """
                { "elements": [
                    {"id":"p001:n-1","actionType":"click","tag":"a","pageUrl":"https://x/"},
                    {"id":"p001:n-2","actionType":"fill","tag":"input","pageUrl":"https://x/"}
                ] }
                """;
        String scenariosJson = """
                [
                  {"scenarioId":"S_OK","title":"ok"},
                  {"scenarioId":"S_FIXABLE","title":"to fix","steps":[{"stepId":"s1","type":"click","targetRef":{"nodeId":"p001:n-999"}}]},
                  {"scenarioId":"S_BROKEN","title":"to drop","steps":[{"stepId":"s1","type":"click","targetRef":{"nodeId":"p001:n-998"}}]}
                ]
                """;
        stubAnalysisReport(analysisJson);
        stubScenarios(scenariosJson);

        when(gmsClient.chatJson(anyString(), anyString(), any(), any())).thenAnswer(inv -> {
            String userPrompt = inv.getArgument(1);
            if (userPrompt.contains("\"scenarioId\":\"S_FIXABLE\"")) {
                return "{\"scenarioId\":\"S_FIXABLE\",\"title\":\"to fix\",\"steps\":[{\"stepId\":\"s1\",\"type\":\"click\",\"targetRef\":{\"nodeId\":\"p001:n-1\"}}]}";
            }
            throw new RuntimeException("simulated GMS failure");
        });

        fixer.fixInRedis(REPORT_ID, List.of(
                "[scenario S_FIXABLE] step[s1] targetRef.nodeId \"p001:n-999\" does not exist in the loaded analysis report",
                "[scenario S_BROKEN] step[s1] targetRef.nodeId \"p001:n-998\" does not exist in the loaded analysis report"
        ));

        ArgumentCaptor<String> writeCap = ArgumentCaptor.forClass(String.class);
        verify(valueOps).set(eq(SCN_KEY), writeCap.capture());
        JsonNode written = mapper.readTree(writeCap.getValue());

        assertThat(written.isArray()).isTrue();
        assertThat(written.size()).isEqualTo(2);
        assertThat(written.get(0).path("scenarioId").asText()).isEqualTo("S_OK");
        assertThat(written.get(1).path("scenarioId").asText()).isEqualTo("S_FIXABLE");
        assertThat(written.get(1).path("steps").get(0).path("targetRef").path("nodeId").asText())
                .isEqualTo("p001:n-1");
    }

    @Test
    @DisplayName("fixInRedis: 모든 에러 시나리오가 보정 실패해서 drop 결과 0개면 IllegalStateException")
    void fixInRedis_allFailed_throws() throws Exception {
        String analysisJson = "{ \"elements\": [] }";
        String scenariosJson = """
                [
                  {"scenarioId":"S_A","title":"a","steps":[{"stepId":"s1","type":"click","targetRef":{"nodeId":"x:n-1"}}]},
                  {"scenarioId":"S_B","title":"b","steps":[{"stepId":"s1","type":"click","targetRef":{"nodeId":"x:n-1"}}]}
                ]
                """;
        stubAnalysisReport(analysisJson);
        stubScenarios(scenariosJson);

        when(gmsClient.chatJson(anyString(), anyString(), any(), any()))
                .thenThrow(new RuntimeException("simulated failure"));

        assertThatThrownBy(() -> fixer.fixInRedis(REPORT_ID, List.of(
                "[scenario S_A] step[s1] targetRef.nodeId \"x:n-1\" does not exist",
                "[scenario S_B] step[s1] targetRef.nodeId \"x:n-1\" does not exist"
        )))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("dropping all leaves empty");
    }

    @Test
    @DisplayName("fixInRedis: suite-level 에러만 있으면 IllegalStateException (scenario-level 매칭 없음)")
    void fixInRedis_suiteLevelOnly_throws() {
        assertThatThrownBy(() -> fixer.fixInRedis(REPORT_ID, List.of(
                "[suite] baseURL is not set",
                "[defaults] timeoutMs must be a positive number"
        )))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("no scenario-level errors");
    }

    // ───────────────────────────────────────────────────────────────────────
    // dropFailingScenariosInRedis
    // ───────────────────────────────────────────────────────────────────────

    @Test
    @DisplayName("dropFailingScenariosInRedis: scenario-level 에러를 가진 항목만 drop")
    void dropFailing_dropsErrorScenarios() throws Exception {
        String scenariosJson = """
                [
                  {"scenarioId":"A"},{"scenarioId":"B"},{"scenarioId":"C"}
                ]
                """;
        stubScenarios(scenariosJson);

        int dropped = fixer.dropFailingScenariosInRedis(REPORT_ID, List.of(
                "[scenario B] step[s1] targetRef.nodeId \"x\" does not exist",
                "[scenario C] step[s1] targetRef.nodeId \"y\" does not exist"
        ));

        assertThat(dropped).isEqualTo(2);
        ArgumentCaptor<String> writeCap = ArgumentCaptor.forClass(String.class);
        verify(valueOps).set(eq(SCN_KEY), writeCap.capture());
        JsonNode written = mapper.readTree(writeCap.getValue());
        assertThat(written.size()).isEqualTo(1);
        assertThat(written.get(0).path("scenarioId").asText()).isEqualTo("A");
    }

    @Test
    @DisplayName("dropFailingScenariosInRedis: suite-level 에러만 있으면 0 반환, Redis 쓰기 없음")
    void dropFailing_suiteLevelOnly_returnsZero() {
        int dropped = fixer.dropFailingScenariosInRedis(REPORT_ID, List.of(
                "[suite] baseURL is not set",
                "[defaults] timeoutMs must be a positive number"
        ));

        assertThat(dropped).isZero();
        verify(valueOps, never()).set(anyString(), anyString());
    }

    @Test
    @DisplayName("dropFailingScenariosInRedis: 모두 drop 대상이면 IllegalStateException")
    void dropFailing_allFailed_throws() {
        String scenariosJson = """
                [
                  {"scenarioId":"A"},{"scenarioId":"B"}
                ]
                """;
        stubScenarios(scenariosJson);

        assertThatThrownBy(() -> fixer.dropFailingScenariosInRedis(REPORT_ID, List.of(
                "[scenario A] x",
                "[scenario B] y"
        )))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("dropping all leaves empty");
    }
}
