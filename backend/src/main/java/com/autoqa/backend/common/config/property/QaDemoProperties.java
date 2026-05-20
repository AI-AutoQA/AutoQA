package com.autoqa.backend.common.config.property;

import org.springframework.boot.context.properties.ConfigurationProperties;

import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
@ConfigurationProperties(prefix = "qa.demo")
public class QaDemoProperties {

    private boolean enabled = false;
    /** [deprecated] 두 단계 (modelLoad + scenarioGenerate) 로 분리됨. 호환성 위해 유지. */
    private long scenarioDelayMs = 60000L;
    /** "AI 모델 로드 중" 단계 sleep. */
    private long modelLoadDelayMs = 14000L;
    /** "시나리오 생성 중" 단계 sleep. */
    private long scenarioGenerateDelayMs = 35000L;
    private String scenariosPath = "classpath:qa-demo/demo-scenarios.json";
    private String suiteMetaPath = "classpath:qa-demo/demo-suite-meta.json";

    /** ANALYSIS_SERVER_STARTING 단계 sleep (ms). */
    private long pageAnalysisStartingDelayMs = 6000L;
    /** SITE_ANALYZING 단계 sleep (ms). */
    private long pageAnalysisSiteAnalyzingDelayMs = 67000L;
    /** 미리 만들어둔 분석 결과 S3 URL — 비어있으면 demo 분기 비활성. */
    private String pageAnalysisBriefS3Url = "";
    private String pageAnalysisSummaryS3Url = "";
    private String pageAnalysisResultS3Url = "";
}
