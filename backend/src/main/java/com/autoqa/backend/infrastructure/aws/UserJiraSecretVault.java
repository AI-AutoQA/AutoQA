package com.autoqa.backend.infrastructure.aws;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.services.secretsmanager.SecretsManagerClient;
import software.amazon.awssdk.services.secretsmanager.model.CreateSecretRequest;
import software.amazon.awssdk.services.secretsmanager.model.DeleteSecretRequest;
import software.amazon.awssdk.services.secretsmanager.model.GetSecretValueRequest;
import software.amazon.awssdk.services.secretsmanager.model.GetSecretValueResponse;
import software.amazon.awssdk.services.secretsmanager.model.PutSecretValueRequest;
import software.amazon.awssdk.services.secretsmanager.model.ResourceExistsException;
import software.amazon.awssdk.services.secretsmanager.model.ResourceNotFoundException;

/**
 * 사용자별 Jira API token 을 AWS Secrets Manager 에 보관.
 * 시크릿 이름 규약: {autoqa.user-jira.secret-prefix}{userId}
 * <p>
 * token 평문은 DB / 로그 / SQS 에 절대 남기지 않음. DB 의 user_jira_settings 에는
 * secretRef (이름) 만 저장.
 * <p>
 * {@link CredentialVaultService} 와 같은 패턴 — 다만 prefix 와 payload 가 다름 (token 단일 string).
 */
@Slf4j
@Service
public class UserJiraSecretVault {

    private final SecretsManagerClient secretsManagerClient;
    private final String secretNamePrefix;

    public UserJiraSecretVault(SecretsManagerClient secretsManagerClient,
                               @Value("${autoqa.user-jira.secret-prefix:autoqa/prod/user-jira/}") String secretNamePrefix) {
        this.secretsManagerClient = secretsManagerClient;
        this.secretNamePrefix = secretNamePrefix;
    }

    /**
     * 사용자의 token 을 저장. 같은 userId 로 이미 secret 이 있으면 새 값으로 update.
     * @return secretRef (이름)
     */
    public String storeOrUpdate(Long userId, String apiToken) {
        String secretName = normalizedPrefix() + userId;
        try {
            CreateSecretRequest req = CreateSecretRequest.builder()
                    .name(secretName)
                    .secretString(apiToken)
                    .description("Jira API token for user " + userId)
                    .build();
            secretsManagerClient.createSecret(req);
            log.info("Jira token secret created: name={}, userId={}", secretName, userId);
        } catch (ResourceExistsException e) {
            // 이미 존재 — 값만 갱신
            PutSecretValueRequest put = PutSecretValueRequest.builder()
                    .secretId(secretName)
                    .secretString(apiToken)
                    .build();
            secretsManagerClient.putSecretValue(put);
            log.info("Jira token secret updated: name={}, userId={}", secretName, userId);
        }
        return secretName;
    }

    /** secretRef 로 token 평문 조회. */
    public String fetch(String secretRef) {
        GetSecretValueRequest req = GetSecretValueRequest.builder()
                .secretId(secretRef)
                .build();
        GetSecretValueResponse resp = secretsManagerClient.getSecretValue(req);
        return resp.secretString();
    }

    /**
     * 사용자 jira-settings 삭제 시 호출. 즉시 삭제 (복구 윈도우 없음 — 동일 이름 재사용 가능).
     */
    public void delete(String secretRef) {
        if (secretRef == null || secretRef.isBlank()) return;
        try {
            DeleteSecretRequest req = DeleteSecretRequest.builder()
                    .secretId(secretRef)
                    .forceDeleteWithoutRecovery(true)
                    .build();
            secretsManagerClient.deleteSecret(req);
            log.info("Jira token secret deleted: {}", secretRef);
        } catch (ResourceNotFoundException e) {
            log.warn("Jira token secret already gone: {}", secretRef);
        } catch (Exception e) {
            log.error("Failed to delete jira token secret {}: {}", secretRef, e.getMessage());
        }
    }

    private String normalizedPrefix() {
        return secretNamePrefix.endsWith("/") ? secretNamePrefix : secretNamePrefix + "/";
    }
}
