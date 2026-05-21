package com.autoqa.backend.domain.auth.service;

import com.autoqa.backend.common.exception.CustomException;
import com.autoqa.backend.common.util.MailClient;
import com.autoqa.backend.domain.auth.dto.EmailTokenDto;
import com.autoqa.backend.domain.auth.enums.EmailVerifyPurpose;
import com.autoqa.backend.domain.auth.repository.AccessTokenRepository;
import com.autoqa.backend.domain.auth.repository.EmailVerifyRepository;
import com.autoqa.backend.domain.auth.repository.RefreshTokenRepository;
import com.autoqa.backend.domain.user.entity.User;
import com.autoqa.backend.domain.user.enums.UserStatus;
import com.autoqa.backend.domain.user.repository.UserJpaRepository;
import com.aventrix.jnanoid.jnanoid.NanoIdUtils;
import jakarta.transaction.Transactional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.thymeleaf.TemplateEngine;
import org.thymeleaf.context.Context;

import java.security.SecureRandom;

@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class AccountRecoveryService {

    private final EmailVerifyRepository emailVerifyRepository;
    private final UserJpaRepository userJpaRepository;
    private final RefreshTokenRepository refreshTokenRepository;
    private final AccessTokenRepository accessTokenRepository;
    private final PasswordEncoder passwordEncoder;
    private final TemplateEngine templateEngine;
    private final MailClient mailClient;

    public String findUsername(EmailTokenDto dto) {
        String email = dto.email();
        String prefix = EmailVerifyPurpose.FIND_ID.getPrefix() + ":" + email;

        User user = validateTokenAndUser(dto, prefix, email);

        emailVerifyRepository.deleteVerificationToken(prefix);
        return user.getUsername();
    }

    public void resetPassword(EmailTokenDto dto) {
        String email = dto.email();
        String prefix = EmailVerifyPurpose.PASSWORD_RESET.getPrefix() + ":" + email;

        User user = validateTokenAndUser(dto, prefix, email);

        char[] availableChar = new char[]{'2', '3', '4', '5', '6', '7', '8', '9', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L', 'M', 'N', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'};
        String newPassword = "R4" + NanoIdUtils.randomNanoId(new SecureRandom(), availableChar, 10);
        user.updatePassword(passwordEncoder.encode(newPassword));

        String subject = "[AutoQA] 임시 비밀번호가 발급되었습니다.";
        Context context = new Context();
        context.setVariable("password", newPassword);
        String htmlContent = templateEngine.process("mail-password-reset", context);
        mailClient.sendEmail(email, subject, htmlContent);

        emailVerifyRepository.deleteVerificationToken(prefix);
        // JWT iat는 초 단위로 저장되므로 밀리초 부분을 버려 새 토큰이 무효화되지 않도록 함
        long changedAtMs = (System.currentTimeMillis() / 1000) * 1000;

        String username = dto.username();
        refreshTokenRepository.deleteAll(username);
        accessTokenRepository.saveInvalidationTime(username, changedAtMs);
    }

    private User validateTokenAndUser(EmailTokenDto dto, String prefix, String email) {
        if (!emailVerifyRepository.existsVerificationToken(prefix, dto.token())) {
            log.error("Invalid or expired verification token. email={}", email);
            throw new CustomException(HttpStatus.BAD_REQUEST, "인증된 연결이 아닙니다.");
        }

        User user = userJpaRepository.findByEmail(email).orElse(null);
        if (user == null || user.getStatus() == UserStatus.DELETED) {
            log.error("User not found. email={}", email);
            throw new CustomException(HttpStatus.NOT_FOUND, "회원을 찾을 수 없습니다.");
        }

        if (dto.username() != null && !dto.username().equals(user.getUsername())) {
            log.error("User not found. email={}", email);
            throw new CustomException(HttpStatus.NOT_FOUND, "회원을 찾을 수 없습니다.");
        }

        return user;
    }
}
