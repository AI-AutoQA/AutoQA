package com.autoqa.backend.domain.testresult;

import com.autoqa.backend.domain.testjob.TestJob;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "test_results")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class TestResult {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @OneToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "test_job_id", nullable = false, unique = true)
    private TestJob testJob;

    @Column(nullable = false)
    private int totalTests;

    @Column(nullable = false)
    private int passedTests;

    @Column(nullable = false)
    private int failedTests;

    // 전체 실행 시간 (ms)
    @Column
    private long durationMs;

    // MinIO 스크린샷/HTML 리포트 URL
    @Column
    private String reportUrl;

    @CreationTimestamp
    @Column(updatable = false)
    private LocalDateTime createdAt;
}
