package com.autoqa.backend.infrastructure.external.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import java.util.List;
import java.util.Map;

/**
 * Redis qa:{job_id} 키에 시나리오 생성 서버가 저장하는 데이터 구조.
 * 외부 서버가 저장하므로 unknown 필드는 무시.
 */
@Data
@JsonIgnoreProperties(ignoreUnknown = true)
public class QaRedisScenarioData {

    @JsonProperty("job_id")
    private String jobId;

    @JsonProperty("scenario_count")
    private int scenarioCount;

    private List<ScenarioItem> scenarios;

    @JsonProperty("model_used")
    private String modelUsed;

    private boolean fallback;

    @Data
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class ScenarioItem {
        private int index;
        private String title;
        private List<Map<String, String>> steps;
    }
}
