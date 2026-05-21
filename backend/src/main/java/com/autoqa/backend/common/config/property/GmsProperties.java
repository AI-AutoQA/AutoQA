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
    /**
     * 시나리오 보정 (3차 시도, {@code GmsScenarioFixerService}) 전용 모델.
     * 비어 있으면 {@link #model} 로 fallback. 보정은 description 보다 복잡한 룰을 지키게 해야 해서
     * 더 큰 모델 (예: gpt-5) 을 쓰는 편이 유리하다.
     */
    private String fixModel;
    private long timeoutMs = 30_000L;
}
