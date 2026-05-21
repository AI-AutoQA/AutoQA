package com.autoqa.backend.common;

import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Contact;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import io.swagger.v3.oas.models.servers.Server;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;

import java.util.Arrays;
import java.util.List;

@Configuration
@ConditionalOnProperty(name = "autoqa.swagger.enabled", havingValue = "true", matchIfMissing = true)
public class SwaggerConfig {

    @Bean
    public OpenAPI openAPI() {

        SecurityScheme bearerAuth = new SecurityScheme()
            .type(SecurityScheme.Type.HTTP)
            .scheme("bearer")
            .bearerFormat("JWT")
            .in(SecurityScheme.In.HEADER)
            .name(HttpHeaders.AUTHORIZATION);

        SecurityRequirement securityRequirement = new SecurityRequirement().addList("bearerAuth");
        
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
            ))
            .components(new Components()
                .addSecuritySchemes("bearerAuth", bearerAuth))
            .security(Arrays.asList(securityRequirement));
    }
}
