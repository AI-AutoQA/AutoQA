package com.autoqa.backend.infrastructure.external.gms;

import com.autoqa.backend.common.config.property.GmsProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.annotation.PostConstruct;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import java.time.Duration;
import java.util.List;
import java.util.Map;

@Slf4j
@Component
@RequiredArgsConstructor
public class GmsClient {

    private final GmsProperties properties;
    private RestClient client;

    @PostConstruct
    void init() {
        Duration timeout = Duration.ofMillis(properties.getTimeoutMs());
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout((int) Math.min(timeout.toMillis(), 10_000));
        factory.setReadTimeout((int) timeout.toMillis());

        this.client = RestClient.builder()
            .baseUrl(properties.getBaseUrl())
            .defaultHeader("Authorization", "Bearer " + properties.getApiKey())
            .defaultHeader("Content-Type", MediaType.APPLICATION_JSON_VALUE)
            .requestFactory(factory)
            .build();

        log.info("GmsClient initialized: baseUrl={}, model={}, timeoutMs={}",
            properties.getBaseUrl(), properties.getModel(), properties.getTimeoutMs());
    }

    public String chatJson(String systemPrompt, String userPrompt) {
        return chatJson(systemPrompt, userPrompt, null, null);
    }

    /**
     * 모델/temperature 를 override 할 수 있는 변형. null 이면 default (properties.getModel(), 1.0) 사용.
     * 시나리오 보정 (fix) 같은 deterministic task 에서 더 큰 모델 + 낮은 temperature 가 필요.
     */
    public String chatJson(String systemPrompt, String userPrompt, String modelOverride, Double temperatureOverride) {
        if (properties.getApiKey() == null || properties.getApiKey().isBlank()) {
            throw new IllegalStateException("GMS_KEY 가 설정되지 않았습니다.");
        }

        String model = (modelOverride != null && !modelOverride.isBlank()) ? modelOverride : properties.getModel();
        double temperature = temperatureOverride != null ? temperatureOverride : 1.0;

        ChatRequest body = new ChatRequest(
            model,
            List.of(
                new ChatMessage("system", systemPrompt),
                new ChatMessage("user", userPrompt)
            ),
            Map.of("type", "json_object"),
            temperature
        );

        long startMs = System.currentTimeMillis();
        try {
            ChatResponse response = client.post()
                .uri("/chat/completions")
                .body(body)
                .retrieve()
                .body(ChatResponse.class);

            long elapsed = System.currentTimeMillis() - startMs;
            if (response == null || response.getChoices() == null || response.getChoices().isEmpty()) {
                throw new IllegalStateException("GMS 응답이 비어 있습니다. (elapsed=" + elapsed + "ms)");
            }
            String content = response.getChoices().get(0).getMessage().getContent();
            if (content == null || content.isBlank()) {
                throw new IllegalStateException("GMS 응답 content 가 비어 있습니다. (elapsed=" + elapsed + "ms)");
            }
            log.info("GMS chat completions OK: model={}, temp={}, elapsed={}ms, contentLen={}",
                model, temperature, elapsed, content.length());
            return content;
        } catch (RestClientException e) {
            long elapsed = System.currentTimeMillis() - startMs;
            log.error("GMS chat completions 호출 실패: model={}, baseUrl={}, elapsed={}ms, msg={}",
                model, properties.getBaseUrl(), elapsed, e.getMessage());
            throw new IllegalStateException("GMS 호출 실패 (elapsed=" + elapsed + "ms): " + e.getMessage(), e);
        }
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @JsonInclude(JsonInclude.Include.NON_NULL)
    static class ChatRequest {
        private String model;
        private List<ChatMessage> messages;
        @JsonProperty("response_format")
        private Map<String, String> responseFormat;
        private Double temperature;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    static class ChatMessage {
        private String role;
        private String content;
    }

    @Data
    @NoArgsConstructor
    static class ChatResponse {
        private List<Choice> choices;

        @Data
        @NoArgsConstructor
        static class Choice {
            private ChatMessage message;
        }
    }
}
