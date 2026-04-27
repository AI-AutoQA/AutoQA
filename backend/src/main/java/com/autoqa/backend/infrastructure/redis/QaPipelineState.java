package com.autoqa.backend.infrastructure.redis;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.LocalDateTime;
import java.util.List;

/**
 * 파이프라인 진행 중 상태. Redis 키: qa:pipeline:{reportId}.
 * DB에는 저장되지 않는 임시 데이터(jobId, s3Url)도 포함.
 */
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
@JsonInclude(JsonInclude.Include.NON_NULL)
public class QaPipelineState {

    private String reportId;
    private Long userId;
    private String pageUrl;
    private List<PageInfo> pages;

    // 요소 탐색 결과 S3 (analyze 호출에 사용, DB에는 page_report로 분산 저장)
    private String s3Url;

    // AI 시나리오 생성 작업 ID (Redis qa:{jobId} 조회용, DB 저장 X)
    private String jobId;

    // 파이프라인 진행 단계 (오케스트레이션 상태 머신)
    // PAGE_DISCOVERING → ELEMENT_DISCOVERING → SCENARIO_GENERATING → READY_TO_EXECUTE → EXECUTING → COMPLETED / FAILED
    private String status;

    private String failureReason;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime createdAt;

    @Getter
    @Setter
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class PageInfo {
        private String pageUrl;
    }
}
