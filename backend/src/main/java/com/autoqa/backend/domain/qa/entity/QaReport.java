package com.autoqa.backend.domain.qa.entity;

import com.autoqa.backend.domain.qa.enums.DiscoverStatus;
import com.autoqa.backend.domain.qa.enums.ElementDiscoverStatus;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "qa_reports")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class QaReport {

    @Id
    private String id;

    @Column(nullable = false)
    private String targetUrl;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 20)
    @Builder.Default
    private DiscoverStatus discoverStatus = DiscoverStatus.PENDING;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 20)
    @Builder.Default
    private ElementDiscoverStatus elementDiscoverStatus = ElementDiscoverStatus.NONE;

    // element discover 완료 후 설정되는 S3 결과 URL (report 단위 단일 파일)
    @Column
    private String s3Url;

    // analyze 단계에서 외부 시나리오 생성 서버로부터 할당받은 job_id
    @Column(length = 100)
    private String jobId;

    @CreationTimestamp
    @Column(updatable = false)
    private LocalDateTime createdAt;

    @UpdateTimestamp
    private LocalDateTime updatedAt;

    public void updateDiscoverStatus(DiscoverStatus status) {
        this.discoverStatus = status;
    }

    public void updateElementDiscoverStatus(ElementDiscoverStatus status) {
        this.elementDiscoverStatus = status;
    }

    public void completeElementDiscover(String s3Url) {
        this.elementDiscoverStatus = ElementDiscoverStatus.DONE;
        this.s3Url = s3Url;
    }

    public void failElementDiscover() {
        this.elementDiscoverStatus = ElementDiscoverStatus.FAILED;
    }

    public void assignJobId(String jobId) {
        this.jobId = jobId;
    }
}
