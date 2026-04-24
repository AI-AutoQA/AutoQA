package com.autoqa.backend.domain.auth.service;

import com.autoqa.backend.common.exception.CustomException;
import com.autoqa.backend.domain.auth.dto.request.FindUsernameRequest;
import com.autoqa.backend.domain.auth.enums.EmailVerifyPurpose;
import com.autoqa.backend.domain.auth.repository.EmailVerifyRepository;
import com.autoqa.backend.domain.user.entity.User;
import com.autoqa.backend.domain.user.enums.UserStatus;
import com.autoqa.backend.domain.user.repository.UserJpaRepository;
import jakarta.transaction.Transactional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class AccountRecoveryService {

    private final EmailVerifyRepository emailVerifyRepository;
    private final UserJpaRepository userJpaRepository;

    public String findUsername(FindUsernameRequest request) {
        String email = request.email();
        String prefix = EmailVerifyPurpose.FIND_ID.getPrefix() + ":" + email;

        if (!emailVerifyRepository.existsVerificationToken(prefix, request.token())) {
            log.error("Invalid or expired verification token. email={}", email);
            throw new CustomException(HttpStatus.BAD_REQUEST, "인증된 연결이 아닙니다.");
        }

        User user = userJpaRepository.findByEmail(email).orElse(null);
        if (user == null || user.getStatus() == UserStatus.DELETED) {
            log.error("User not found. email={}", email);
            throw new CustomException(HttpStatus.NOT_FOUND, "회원이 아닙니다.");
        }

        emailVerifyRepository.deleteVerificationToken(prefix);
        return user.getUsername();
    }
}
