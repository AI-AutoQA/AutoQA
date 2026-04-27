package com.autoqa.backend.infrastructure.external.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;

import java.util.List;
import java.util.Map;

/**
 * Redis qa:{job_id} 키에 시나리오 생성 서버가 저장하는 데이터 구조.
 * 외부 서버가 저장하므로 unknown 필드는 무시.
 *
 * 새 ERD에 따라 시나리오는 page_id에 매달리므로 각 시나리오에 page_index 포함.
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

        @JsonProperty("page_index")
        private int pageIndex;

        @JsonProperty("scenario_index")
        private int scenarioIndex;

        private String name;

        private List<Map<String, Object>> steps;
    }
}
