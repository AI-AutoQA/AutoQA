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
import java.util.Map;

/**
 * 파이프라인 진행 중 상태. Redis 키: qa:pipeline:{reportId}.
 *
 * 단계별 산출물 S3 URL을 누적해서 보관 — Backend는 URL만 다음 단계로 라우팅하고
 * 파일 내용은 외부 워커가 처리한다.
 *
 * 상태 머신:
 *   PAGE_ANALYZING → SCENARIO_GENERATING → READY_TO_EXECUTE → EXECUTING → COMPLETED / FAILED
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

    // Stage 1 (페이지 분석) 산출물 — 시나리오 생성 입력
    private String briefS3Url;
    private String summaryS3Url;

    // Stage 1 산출물 — QA 실행 입력 (분석 종합 보고서)
    private String analysisS3Url;

    // Stage 2 (시나리오 생성) 산출물 — QA 실행 입력
    private String suiteS3Url;

    // Stage 3 (QA 실행) 산출물 — 최종 보고서
    private String resultS3Url;

    // QA 대상 사이트 인증정보 시크릿 이름 (Secrets Manager). 평문 X, 이름만 저장.
    private String credentialSecretRef;

    // 파이프라인 진행 단계
    private String status;

    // User-facing fine-grained stage. Does not replace status.
    private String detailStage;
    private String detailMessage;
    private String detailSource;
    private Integer detailOrder;

    private String failureReason;

    /**
     * 배포 시연용 fixture 파이프라인 여부.
     * true 면 기존 /api/qa/execute 호출도 실제 Playwright SQS 실행 대신 demo replay 로 분기한다.
     */
    private Boolean demoMode;
    private String demoId;

    /**
     * 시나리오 생성 시도 횟수. 첫 생성이 1, retry 마다 +1.
     * 3회 도달까지 자동 재시도 후 그 다음 검증 실패 시 진짜 FAILED.
     */
    private Integer scenarioAttemptCount;

    /**
     * 마지막 검증에서 누적된 오류·경고. 진짜 FAILED 시 failureReason 보조 자료.
     */
    private List<String> lastValidationErrors;

    /**
     * Playwright Worker 의 ANALYSIS_ARTIFACTS_READY 이벤트에서 받은 analysis 정보 (JSON string).
     * `{nodeCount, edgeCount}` 통계 위주. /analysis 페이지 재진입 시 GET /pipeline-state 로 복원.
     */
    private String analysisGraph;

    /**
     * Playwright Worker 의 ANALYSIS_PAGE_COMPLETED 이벤트마다 누적된 페이지 정보.
     * /analysis 페이지 재진입 시 graph 시각화 복원에 사용.
     */
    private List<Map<String, Object>> analysisPages;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime createdAt;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime detailUpdatedAt;
}
