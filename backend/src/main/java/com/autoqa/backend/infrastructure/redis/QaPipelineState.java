package com.autoqa.backend.infrastructure.redis;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonInclude;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.LocalDateTime;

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

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime createdAt;

    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss")
    private LocalDateTime detailUpdatedAt;
}
