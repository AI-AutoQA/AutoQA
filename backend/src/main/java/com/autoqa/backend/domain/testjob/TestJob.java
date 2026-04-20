package com.autoqa.backend.domain.testjob;

import com.autoqa.backend.domain.project.Project;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "test_jobs")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class TestJob {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "project_id", nullable = false)
    private Project project;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 20)
    @Builder.Default
    private TestJobStatus status = TestJobStatus.PENDING;

    // AI 생성 시나리오 타입 (e.g., "smoke", "regression", "custom")
    @Column(length = 50)
    private String testType;

    // 사용자가 직접 입력한 시나리오 설명 (AI 프롬프트)
    @Column(columnDefinition = "TEXT")
    private String scenarioPrompt;

    // MinIO에 저장된 결과 리포트 경로
    @Column
    private String reportPath;

    @CreationTimestamp
    @Column(updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    private LocalDateTime updatedAt;

    public void updateStatus(TestJobStatus status) {
        this.status = status;
    }

    public void complete(String reportPath, TestJobStatus status) {
        this.status = status;
        this.reportPath = reportPath;
    }
}
