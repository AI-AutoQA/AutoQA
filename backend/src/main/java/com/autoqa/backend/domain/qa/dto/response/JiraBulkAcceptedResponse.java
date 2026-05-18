package com.autoqa.backend.domain.qa.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

/**
 * 일괄 발급 트리거 즉시 응답. 실제 발급은 백그라운드 진행.
 */
@Getter
@Builder
public class JiraBulkAcceptedResponse {

    @JsonProperty("job_id")
    private String jobId;

    /** 발급 대상 시나리오 총 수. */
    private int total;

    /** 프론트가 구독해야 할 STOMP topic. */
    @JsonProperty("ws_topic")
    private String wsTopic;

    /** 폴링용 status endpoint (WS fallback). */
    @JsonProperty("status_url")
    private String statusUrl;
}
