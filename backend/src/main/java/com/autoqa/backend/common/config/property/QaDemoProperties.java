package com.autoqa.backend.common.config.property;

import org.springframework.boot.context.properties.ConfigurationProperties;

import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
@ConfigurationProperties(prefix = "qa.demo")
public class QaDemoProperties {

    private boolean enabled = false;
    private long scenarioDelayMs = 60000L;
    private String scenariosPath = "classpath:qa-demo/demo-scenarios.json";
    private String suiteMetaPath = "classpath:qa-demo/demo-suite-meta.json";
}
