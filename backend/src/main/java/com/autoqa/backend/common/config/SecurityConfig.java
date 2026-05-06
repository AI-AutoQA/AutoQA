package com.autoqa.backend.common.config;

import com.autoqa.backend.common.config.property.CorsConfigProperties;
import com.autoqa.backend.domain.auth.jwt.JwtFilter;
import com.autoqa.backend.domain.auth.jwt.JwtUtil;
import com.autoqa.backend.domain.auth.repository.AccessTokenRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.config.annotation.authentication.configuration.AuthenticationConfiguration;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.util.List;

@Configuration
@EnableMethodSecurity
@RequiredArgsConstructor
public class SecurityConfig {

    private static final String[] AUTH_WHITELIST = {
        "/error", "/favicon.ico", "/health",
        "/swagger-ui/**",
        "/api-docs",
        "/api-docs/**",
        "/api/swagger-ui/**",
        "/api/api-docs",
        "/api/api-docs/**",
        "/api/auth/**",
    };
    private final CorsConfigProperties corsConfigProperties;
    private final JwtUtil jwtUtil;
    private final AccessTokenRepository accessTokenRepository;

    @Value("${autoqa.smoke-test.permit-analyze-without-auth:false}")
    private boolean permitAnalyzeWithoutAuth;

    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }

    @Bean
    public AuthenticationManager authenticationManager(AuthenticationConfiguration config) throws Exception {
        return config.getAuthenticationManager();
    }

    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http) throws Exception {


        http
            .csrf(AbstractHttpConfigurer::disable)
            .cors(cors -> cors.configurationSource(corsConfigurationSource()))
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .formLogin(AbstractHttpConfigurer::disable)
            .authorizeHttpRequests(auth -> {
                auth.requestMatchers(AUTH_WHITELIST).permitAll();
                auth.requestMatchers("/ws/**").permitAll();
                if (permitAnalyzeWithoutAuth) {
                    auth.requestMatchers("/api/qa/analyze").permitAll();
                }
                auth.anyRequest().authenticated();
            })
            .addFilterBefore(new JwtFilter(jwtUtil, accessTokenRepository, permitAnalyzeWithoutAuth), UsernamePasswordAuthenticationFilter.class);

        return http.build();
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration cors = new CorsConfiguration();
        cors.setAllowedOrigins(corsConfigProperties.getAllowedOrigins());
        cors.setAllowedMethods(corsConfigProperties.getAllowedMethods());
        cors.setAllowedHeaders(List.of("*"));
        cors.setExposedHeaders(List.of("Authorization"));
        cors.setAllowCredentials(true);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", cors);
        return source;
    }
}

