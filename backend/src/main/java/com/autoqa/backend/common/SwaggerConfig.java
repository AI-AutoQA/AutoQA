package com.autoqa.backend.common;

import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.info.Contact;
import io.swagger.v3.oas.models.servers.Server;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.List;

@Configuration
public class SwaggerConfig {

    @Bean
    public OpenAPI openAPI() {
        return new OpenAPI()
                .info(new Info()
                        .title("AutoQA API")
                        .description("AI 기반 자율 QA 에이전트 AutoQA 백엔드 API 명세서")
                        .version("v1")
                        .contact(new Contact()
                                .name("AutoQA Team")
                                .email("autoqa@example.com")))
                .servers(List.of(
                        new Server().url("/").description("현재 서버")
                ));
    }
}
