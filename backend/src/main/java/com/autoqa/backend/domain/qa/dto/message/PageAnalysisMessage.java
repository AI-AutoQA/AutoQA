package com.autoqa.backend.domain.qa.dto.message;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;

/**
 * 페이지 분석 작업 큐 메시지 (Backend → Playwright Worker).
 * 페이지 탐색 + 요소 분석을 한 번에 수행 요청.
 */
@Getter
@Builder
@JsonInclude(JsonInclude.Include.NON_NULL)
public class PageAnalysisMessage {

    @Builder.Default
    private String jobType = "PAGE_ANALYSIS";

    private String jobId;
    private String pageUrl;
    private CrawlOptions crawlOptions;
    // 사이트 로그인 인증정보 시크릿 이름 (Secrets Manager). 평문 아님.
    private String credentialSecretRef;
    private String requestedAt;
    private String traceId;

    @Getter
    @Builder
    public static class CrawlOptions {
        @JsonProperty("maxPages")        private Integer maxPages;
        @JsonProperty("maxDepth")        private Integer maxDepth;
        @JsonProperty("maxParallelPages") private Integer maxParallelPages;

        public static CrawlOptions defaults() {
            return CrawlOptions.builder()
                    .maxPages(20)
                    .maxDepth(3)
                    .maxParallelPages(3)
                    .build();
        }
    }
}
