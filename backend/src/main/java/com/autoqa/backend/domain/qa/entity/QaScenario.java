package com.autoqa.backend.domain.qa.entity;

import com.autoqa.backend.domain.qa.enums.ScenarioStatus;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "qa_scenarios")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class QaScenario {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "report_id")
    private QaReport report;

    // analyze job_id (Redis 키 prefix에 해당)
    @Column(length = 100)
    private String jobId;

    @Column(length = 255)
    private String scenarioTitle;

    // Redis scenario list 내 인덱스
    @Column
    private Integer scenarioIndex;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 20)
    @Builder.Default
    private ScenarioStatus status = ScenarioStatus.PENDING;

    @CreationTimestamp
    @Column(updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    private LocalDateTime updatedAt;

    public void updateStatus(ScenarioStatus status) {
        this.status = status;
    }

    public void updateTitle(String title) {
        this.scenarioTitle = title;
    }
}
