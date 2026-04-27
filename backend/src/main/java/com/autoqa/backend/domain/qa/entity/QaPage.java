package com.autoqa.backend.domain.qa.entity;

import jakarta.persistence.*;
import lombok.*;

@Entity
@Table(name = "qa_page")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@Builder
public class QaPage {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "page_id")
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "report_id", nullable = false)
    private QaReport report;

    @Column(name = "page_url", columnDefinition = "TEXT", nullable = false)
    private String pageUrl;

    @Column(length = 30, nullable = false)
    private String status;

    @Column(name = "image_url", length = 255, nullable = false)
    private String imageUrl;

    @Column(name = "page_report", columnDefinition = "json")
    private String pageReport;
}
