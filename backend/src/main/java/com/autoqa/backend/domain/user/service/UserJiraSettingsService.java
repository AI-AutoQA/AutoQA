package com.autoqa.backend.domain.user.service;

import com.autoqa.backend.domain.user.entity.User;
import com.autoqa.backend.domain.user.repository.UserJpaRepository;
import com.autoqa.backend.infrastructure.aws.UserJiraSecretVault;

import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 사용자 Atlassian 계정 (email + token) 관리.
 * <p>
 * 발급 endpoint 가 미등록 사용자에게 400 "Jira 연동 필요" 반환 → 프론트가
 * {@code PUT /api/users/me/jira-settings} 로 먼저 등록 → 다시 발급 시도하는 단계별 흐름.
 * <p>
 * token 평문은 등록 시점에만 메모리에 있고, AWS Secrets Manager 저장 후 즉시 폐기.
 * 수정 / token rotation 은 추후 일반 "계정 수정" 기능에서 처리.
 */
@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class UserJiraSettingsService {

    private final UserJpaRepository userRepository;
    private final UserJiraSecretVault secretVault;

    /**
     * Atlassian 계정 (email + token) 첫 등록. 이미 등록된 user 면 IllegalStateException.
     * token 은 Secrets Manager 에, email + secret_ref 만 users 컬럼에.
     */
    @Transactional
    public void registerFirstTime(Long userId, String email, String apiToken) {
        User user = userRepository.findById(userId)
                .orElseThrow(() -> new EntityNotFoundException("User not found: " + userId));
        if (isRegistered(user)) {
            throw new IllegalStateException("이미 Jira 연동된 사용자입니다. 수정은 추후 별도 계정 수정 기능 사용.");
        }
        String secretRef = secretVault.storeOrUpdate(userId, apiToken);
        user.updateJiraSettings(email, secretRef);
        log.info("User Jira settings registered (first time): userId={}, email={}", userId, email);
    }

    /** 발급 flow 가 user.jira_email / jira_secret_ref 가 채워져 있는지 확인할 때. */
    public boolean isRegistered(User user) {
        return hasText(user.getJiraEmail()) && hasText(user.getJiraSecretRef());
    }

    public User getUser(Long userId) {
        return userRepository.findById(userId)
                .orElseThrow(() -> new EntityNotFoundException("User not found: " + userId));
    }

    public String getApiToken(User user) {
        try {
            String token = secretVault.fetch(user.getJiraSecretRef());
            if (!hasText(token)) {
                throw new IllegalArgumentException(
                        "Jira 연동 필요. PUT /api/users/me/jira-settings 로 email/api_token 먼저 등록하세요.");
            }
            return token;
        } catch (IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            log.warn("Failed to fetch Jira API token: userId={}, secretRef={}, reason={}",
                    user.getId(), user.getJiraSecretRef(), e.getMessage());
            throw new IllegalArgumentException(
                    "Jira 연동 필요. PUT /api/users/me/jira-settings 로 email/api_token 먼저 등록하세요.");
        }
    }

    private boolean hasText(String value) {
        return value != null && !value.isBlank();
    }
}
