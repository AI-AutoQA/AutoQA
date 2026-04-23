package com.autoqa.backend.common.config.property;

import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;

@ConfigurationProperties(prefix = "cors")
@Getter
@Setter
public class CorsConfigProperties {
    private List<String> allowedOrigins;
    private List<String> allowedMethods;
}
