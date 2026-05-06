package com.autoqa.backend.domain.qa.service;

import com.autoqa.backend.domain.qa.dto.request.ScenarioAddRequest;
import com.autoqa.backend.domain.qa.dto.response.ScenarioAddResponse;
import com.autoqa.backend.infrastructure.external.gms.GmsClient;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.Data;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;

/**
 * 사용자 자연어 입력 → GMS 호출 → 시나리오 JSON → Redis qa:scenarios:{reportId} 에 append.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaScenarioPromptService {

    private final GmsClient gmsClient;
    private final QaScenarioEditService scenarioEditService;
    private final ObjectMapper objectMapper;

    private static final String SYSTEM_PROMPT = """
            너는 QA 자동화 시나리오를 JSON 으로 생성하는 어시스턴트다.
            사용자의 자연어 설명을 받아 아래 스키마에 맞는 시나리오 1건을 생성하라.
            JSON 외 다른 텍스트(설명, 마크다운, 코드블록)는 절대 출력하지 마라.

            스키마:
            {
              "scenarioName": string,                 // 시나리오 한국어 이름 (간결하게)
              "finalScenarioJson": {
                "steps": [
                  {
                    "stepIndex": number,              // 1부터 시작, 1씩 증가
                    "action": string,                 // NAVIGATE | CLICK | INPUT | WAIT | ASSERT 중 하나
                    "pageUrl": string,                // 해당 스텝이 동작하는 페이지 path (예: "/products")
                    "description": string             // 사용자가 읽을 한국어 설명
                  }
                ]
              }
            }

            규칙:
            1. 첫 스텝의 action 은 보통 NAVIGATE 이며, pageUrl 은 진입 경로다.
            2. stepIndex 는 1부터 연속.
            3. action 은 위 5개 enum 중 하나만 사용한다. 그 외 값을 만들지 마라.
            4. pageUrl 은 path-only ("/...")로 통일. 절대경로(http) 사용 금지.
            5. description 은 한국어 한 문장.
            6. 스텝 개수는 최소 1, 최대 10.
            """;

    public ScenarioAddResponse addScenario(String reportId, ScenarioAddRequest req) {
        log.info("GMS scenario add - reportId={}, promptLen={}", reportId, req.getUserPrompt().length());
        String json = gmsClient.chatJson(SYSTEM_PROMPT, req.getUserPrompt());

        GmsScenario parsed;
        try {
            parsed = objectMapper.readValue(json, GmsScenario.class);
        } catch (Exception e) {
            log.error("GMS 응답 파싱 실패: reportId={}, raw={}", reportId, json, e);
            throw new IllegalStateException("GMS 응답을 시나리오 JSON 으로 파싱할 수 없습니다: " + e.getMessage(), e);
        }

        if (parsed.getScenarioName() == null || parsed.getScenarioName().isBlank()) {
            throw new IllegalStateException("GMS 응답에 scenarioName 이 없습니다. raw=" + json);
        }
        if (parsed.getFinalScenarioJson() == null
                || parsed.getFinalScenarioJson().getSteps() == null
                || parsed.getFinalScenarioJson().getSteps().isEmpty()) {
            throw new IllegalStateException("GMS 응답에 finalScenarioJson.steps 가 비어 있습니다. raw=" + json);
        }

        int scenarioIndex = scenarioEditService.addReportScenario(
                reportId,
                parsed.getScenarioName(),
                parsed.getFinalScenarioJson().getSteps()
        );
        return ScenarioAddResponse.builder()
                .scenarioId(scenarioIndex)
                .status("READY")
                .build();
    }

    /** GMS 응답 파싱 전용 내부 타입. */
    @Data
    @JsonIgnoreProperties(ignoreUnknown = true)
    private static class GmsScenario {
        private String scenarioName;
        private FinalScenarioJson finalScenarioJson;

        @Data
        @JsonIgnoreProperties(ignoreUnknown = true)
        private static class FinalScenarioJson {
            private List<Map<String, Object>> steps;
        }
    }
}
