package com.autoqa.backend.infrastructure.aws;

import com.autoqa.backend.domain.qa.dto.credential.CredentialPayload;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.services.secretsmanager.SecretsManagerClient;
import software.amazon.awssdk.services.secretsmanager.model.CreateSecretRequest;
import software.amazon.awssdk.services.secretsmanager.model.DeleteSecretRequest;
import software.amazon.awssdk.services.secretsmanager.model.GetSecretValueRequest;
import software.amazon.awssdk.services.secretsmanager.model.GetSecretValueResponse;
import software.amazon.awssdk.services.secretsmanager.model.ResourceNotFoundException;

import java.net.URI;

/**
 * QA 대상 사이트 인증정보를 AWS Secrets Manager 에 보관/조회/삭제.
 * 시크릿 이름 규약: {autoqa.credentials.secret-prefix}{reportId}
 *
 * 평문 값은 SQS / DB / 로그에 절대 남기지 않는다. SQS 메시지에는 secretRef (이름) 만 첨부.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class CredentialVaultService {

    private final SecretsManagerClient secretsManagerClient;
    private final ObjectMapper objectMapper;

    @Value("${autoqa.credentials.secret-prefix:autoqa/prod/qa-creds/}")
    private String secretNamePrefix;

    /**
     * 시크릿을 신규 생성하고 secretRef (이름) 반환.
     * 호출자는 reportId 단위로 한 번만 호출한다고 가정.
     */
    public String store(String reportId, CredentialPayload payload) {
        CredentialPayload safePayload = sanitize(payload);
        String secretName = normalizedPrefix() + reportId;
        String secretJson;
        try {
            secretJson = objectMapper.writeValueAsString(safePayload);
        } catch (JsonProcessingException e) {
            throw new RuntimeException("Failed to serialize credentials", e);
        }

        CreateSecretRequest req = CreateSecretRequest.builder()
                .name(secretName)
                .secretString(secretJson)
                .description("AutoQA target site credentials for report " + reportId)
                .build();
        secretsManagerClient.createSecret(req);

        log.info("Credential secret created: name={}, reportId={}", secretName, reportId);
        return secretName;
    }

    /**
     * secretRef 로 시크릿 값 조회.
     * (Backend 자체에서 쓰는 일은 거의 없고 워커가 fetch — 디버그용/회수용)
     */
    public CredentialPayload fetch(String secretRef) {
        GetSecretValueRequest req = GetSecretValueRequest.builder()
                .secretId(secretRef)
                .build();
        GetSecretValueResponse resp = secretsManagerClient.getSecretValue(req);
        try {
            return objectMapper.readValue(resp.secretString(), CredentialPayload.class);
        } catch (Exception e) {
            throw new RuntimeException("Failed to parse credential secret: " + secretRef, e);
        }
    }

    /**
     * 시크릿 즉시 삭제. 파이프라인 완료/실패 시 호출.
     * AWS 는 기본적으로 7~30일 복구 윈도우가 있으나 forceDeleteWithoutRecovery 로 즉시 삭제.
     * 동일 이름 재사용 가능해야 하므로 즉시 삭제 선택.
     */
    public void delete(String secretRef) {
        if (secretRef == null || secretRef.isBlank()) return;
        try {
            DeleteSecretRequest req = DeleteSecretRequest.builder()
                    .secretId(secretRef)
                    .forceDeleteWithoutRecovery(true)
                    .build();
            secretsManagerClient.deleteSecret(req);
            log.info("Credential secret deleted: {}", secretRef);
        } catch (ResourceNotFoundException e) {
            log.warn("Credential secret already gone: {}", secretRef);
        } catch (Exception e) {
            log.error("Failed to delete credential secret {}: {}", secretRef, e.getMessage());
        }
    }

    private String normalizedPrefix() {
        return secretNamePrefix.endsWith("/") ? secretNamePrefix : secretNamePrefix + "/";
    }

    private CredentialPayload sanitize(CredentialPayload payload) {
        if (payload == null) {
            return null;
        }
        String loginUrl = normalizeLoginUrl(payload.getLoginUrl());
        return CredentialPayload.builder()
                .username(payload.getUsername())
                .password(payload.getPassword())
                .loginUrl(loginUrl)
                .build();
    }

    private String normalizeLoginUrl(String loginUrl) {
        if (loginUrl == null || loginUrl.isBlank()) {
            return null;
        }
        String trimmed = loginUrl.trim();
        if ("string".equalsIgnoreCase(trimmed)) {
            return null;
        }
        try {
            URI uri = URI.create(trimmed);
            String scheme = uri.getScheme();
            if (uri.getHost() == null || scheme == null) {
                return null;
            }
            if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) {
                return null;
            }
            return trimmed;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
