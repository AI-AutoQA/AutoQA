package com.autoqa.backend.domain.auth.controller;

import com.autoqa.backend.common.ApiResponse;
import com.autoqa.backend.common.exception.CustomException;
import com.autoqa.backend.common.validation.AlphaNumeric;
import com.autoqa.backend.domain.auth.dto.EmailVerifyConfirmDto;
import com.autoqa.backend.domain.auth.dto.EmailVerifyDto;
import com.autoqa.backend.domain.auth.dto.request.EmailVerifyConfirmRequest;
import com.autoqa.backend.domain.auth.dto.request.EmailVerifyRequest;
import com.autoqa.backend.domain.auth.dto.request.RegisterRequest;
import com.autoqa.backend.domain.auth.dto.response.EmailVerifyConfirmResponse;
import com.autoqa.backend.domain.auth.enums.EmailVerifyPurpose;
import com.autoqa.backend.domain.auth.service.EmailService;
import com.autoqa.backend.domain.auth.service.RegisterService;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequiredArgsConstructor
@RequestMapping("/api/auth/signup")
@Tag(name = "Auth - Register", description = "회원가입 관련 API")
public class RegisterController {

    private final EmailService emailService;
    private final RegisterService registerService;

    private void rejectSignup() {
        throw new CustomException(HttpStatus.FORBIDDEN, "회원가입이 비활성화되어 있습니다.");
    }

    @PostMapping("/email-verifications")
    public ResponseEntity<ApiResponse<Void>> sendVerificationCode(@Valid @RequestBody EmailVerifyRequest request) {
        rejectSignup();
        EmailVerifyDto dto = new EmailVerifyDto(EmailVerifyPurpose.REGISTER, request.email());
        emailService.sendVerificationCode(dto);
        return ResponseEntity.ok(ApiResponse.ok(null));
    }

    @PostMapping("/email-verifications/confirm")
    public ResponseEntity<ApiResponse<EmailVerifyConfirmResponse>> verifyEmail(@Valid @RequestBody EmailVerifyConfirmRequest request) {
        rejectSignup();
        EmailVerifyConfirmDto dto = new EmailVerifyConfirmDto(EmailVerifyPurpose.REGISTER, request.email(), request.code());
        EmailVerifyConfirmResponse response = emailService.verifyEmail(dto);
        return ResponseEntity.ok(ApiResponse.ok(response));
    }

    @GetMapping("/username/{username}/available")
    public ResponseEntity<ApiResponse<Void>> checkUsernameAvailable(
        @PathVariable @Valid @NotBlank @AlphaNumeric String username) {
        rejectSignup();
        registerService.checkUsername(username);
        return ResponseEntity.ok(ApiResponse.ok(null));
    }

    @PostMapping()
    public ResponseEntity<ApiResponse<Void>> register(@Valid @RequestBody RegisterRequest request) {
        rejectSignup();
        registerService.register(request);
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.ok(null));
    }


}
