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
 * 별도 등록 endpoint 없음 — 발급 endpoint 가 첫 사용 시 {@link #registerFirstTime} 로 저장하고,
 * 발급 시점에 {@link #getApiToken} 로 token fetch.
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

    /** Jira 연동 안 된 user 에게 처음 등록. token 은 Secrets Manager 에, email + secret_ref 만 users 컬럼에. */
    @Transactional
    public void registerFirstTime(Long userId, String email, String apiToken) {
        User user = userRepository.findById(userId)
                .orElseThrow(() -> new EntityNotFoundException("User not found: " + userId));
        String secretRef = secretVault.storeOrUpdate(userId, apiToken);
        user.updateJiraSettings(email, secretRef);
        log.info("User Jira settings registered (first time): userId={}, email={}", userId, email);
    }

    /** 발급 flow 가 user.jira_email / jira_secret_ref 가 채워져 있는지 확인할 때. */
    public boolean isRegistered(User user) {
        return user.getJiraEmail() != null && user.getJiraSecretRef() != null;
    }

    public User getUser(Long userId) {
        return userRepository.findById(userId)
                .orElseThrow(() -> new EntityNotFoundException("User not found: " + userId));
    }

    public String getApiToken(User user) {
        return secretVault.fetch(user.getJiraSecretRef());
    }
}
