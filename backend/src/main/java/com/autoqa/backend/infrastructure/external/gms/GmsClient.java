package com.autoqa.backend.infrastructure.external.gms;

import com.autoqa.backend.common.config.property.GmsProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.MediaType;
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

    public String chatJson(String systemPrompt, String userPrompt) {
        if (properties.getApiKey() == null || properties.getApiKey().isBlank()) {
            throw new IllegalStateException("GMS_KEY 가 설정되지 않았습니다.");
        }

        ChatRequest body = new ChatRequest(
                properties.getModel(),
                List.of(
                        new ChatMessage("system", systemPrompt),
                        new ChatMessage("user", userPrompt)
                ),
                Map.of("type", "json_object"),
                0.3
        );

        RestClient client = RestClient.builder()
                .baseUrl(properties.getBaseUrl())
                .defaultHeader("Authorization", "Bearer " + properties.getApiKey())
                .defaultHeader("Content-Type", MediaType.APPLICATION_JSON_VALUE)
                .build();

        try {
            ChatResponse response = client.post()
                    .uri("/chat/completions")
                    .body(body)
                    .retrieve()
                    .body(ChatResponse.class);

            if (response == null || response.getChoices() == null || response.getChoices().isEmpty()) {
                throw new IllegalStateException("GMS 응답이 비어 있습니다.");
            }
            String content = response.getChoices().get(0).getMessage().getContent();
            if (content == null || content.isBlank()) {
                throw new IllegalStateException("GMS 응답 content 가 비어 있습니다.");
            }
            return content;
        } catch (RestClientException e) {
            log.error("GMS chat completions 호출 실패: model={}, baseUrl={}, msg={}",
                    properties.getModel(), properties.getBaseUrl(), e.getMessage());
            throw new IllegalStateException("GMS 호출 실패: " + e.getMessage(), e);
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

    @SuppressWarnings("unused")
    private Duration timeout() {
        return Duration.ofMillis(properties.getTimeoutMs());
    }
}
