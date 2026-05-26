package com.autoqa.backend.domain.auth.controller;

import com.autoqa.backend.common.ApiResponse;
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

    @PostMapping("/email-verifications")
    public ResponseEntity<ApiResponse<Void>> sendVerificationCode(@Valid @RequestBody EmailVerifyRequest request) {
        return signupDisabled();
    }

    @PostMapping("/email-verifications/confirm")
    public ResponseEntity<ApiResponse<EmailVerifyConfirmResponse>> verifyEmail(@Valid @RequestBody EmailVerifyConfirmRequest request) {
        return ResponseEntity.status(HttpStatus.FORBIDDEN)
            .body(ApiResponse.error("Signup is disabled for demo."));
    }

    @GetMapping("/username/{username}/available")
    public ResponseEntity<ApiResponse<Void>> checkUsernameAvailable(
        @PathVariable @Valid @NotBlank @AlphaNumeric String username) {
        return signupDisabled();
    }

    @PostMapping()
    public ResponseEntity<ApiResponse<Void>> register(@Valid @RequestBody RegisterRequest request) {
        return signupDisabled();
    }

    private ResponseEntity<ApiResponse<Void>> signupDisabled() {
        return ResponseEntity.status(HttpStatus.FORBIDDEN)
            .body(ApiResponse.error("Signup is disabled for demo."));
    }


}
