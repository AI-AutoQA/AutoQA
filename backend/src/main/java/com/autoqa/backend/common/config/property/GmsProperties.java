package com.autoqa.backend.common.config.property;

import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "gms")
@Getter
@Setter
public class GmsProperties {
    private String apiKey;
    private String baseUrl;
    private String model;
    private long timeoutMs = 30_000L;
}
