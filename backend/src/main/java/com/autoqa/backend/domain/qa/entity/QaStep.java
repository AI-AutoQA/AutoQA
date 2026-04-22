package com.autoqa.backend.domain.qa.entity;

import com.autoqa.backend.domain.qa.enums.StepStatus;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "qa_steps")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class QaStep {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "scenario_id", nullable = false)
    private QaScenario scenario;

    @Column
    private Integer stepOrder;

    @Column(length = 100)
    private String action;

    @Column(length = 500)
    private String target;

    @Column(columnDefinition = "TEXT")
    private String expectedResult;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 20)
    @Builder.Default
    private StepStatus status = StepStatus.PENDING;

    @Column(columnDefinition = "TEXT")
    private String errorMessage;

    @Column
    private Long durationMs;

    @CreationTimestamp
    @Column(updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    private LocalDateTime updatedAt;

    public void complete(StepStatus status, String errorMessage, Long durationMs) {
        this.status = status;
        this.errorMessage = errorMessage;
        this.durationMs = durationMs;
    }
}
