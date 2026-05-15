package com.autoqa.backend.domain.qa.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "qa_step")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class QaStep {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "step_id")
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "scenario_id", nullable = false)
    private QaScenario scenario;

    @Column(name = "step_name", length = 255, nullable = false)
    private String stepName;

    // ERD 외 필드, 시나리오 내 스텝 순서 보장용
    @Column(name = "step_order", nullable = false)
    private Integer stepOrder;

    @Column(name = "external_step_id", length = 100)
    private String externalStepId;

    @Column(name = "action_type", length = 30, nullable = false)
    private String actionType;

    // ERD 외 필드, 클릭/입력 대상 셀렉터
    @Column(columnDefinition = "TEXT")
    private String target;

    // ERD 외 필드, 기대 결과
    @Column(name = "expected_result", columnDefinition = "TEXT")
    private String expectedResult;

    @Column(length = 30, nullable = false)
    private String status;

    @Column(length = 255, nullable = false)
    @Builder.Default
    private String log = "";

    @Column(name = "image_url", length = 255, nullable = false)
    private String imageUrl;

    // ERD 외 필드, 스텝 소요 시간
    @Column(name = "duration_ms")
    private Long durationMs;

    @Column(name = "error_code", length = 100)
    private String errorCode;

    @Column(name = "error_message", columnDefinition = "TEXT")
    private String errorMessage;

    @Column(name = "resolution_json", columnDefinition = "json")
    private String resolutionJson;

    @Column(name = "artifacts_json", columnDefinition = "json")
    private String artifactsJson;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false, nullable = false)
    private LocalDateTime createdAt;
}
