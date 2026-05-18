package com.autoqa.backend.domain.user.controller;

import com.autoqa.backend.common.ApiResponse;
import com.autoqa.backend.domain.auth.security.CustomUserDetails;
import com.autoqa.backend.domain.user.dto.request.UserJiraSettingsRequest;
import com.autoqa.backend.domain.user.service.UserJiraSettingsService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 본인 Atlassian 계정 (email + api_token) 등록.
 * <p>
 * Jira 발급 endpoint 가 "연동 안 됨" 응답하면 프론트가 이 endpoint 로 먼저 등록한 뒤
 * 다시 발급을 시도하는 단계별 흐름. api_token 은 AWS Secrets Manager 저장 → 응답 노출 X.
 * <p>
 * 수정 / 삭제는 추후 "계정 수정" 일반 기능에서 통합 처리.
 */
@RestController
@RequestMapping("/api/users/me/jira-settings")
@RequiredArgsConstructor
@PreAuthorize("isAuthenticated()")
@Tag(name = "User - Jira Settings", description = "사용자 Atlassian 계정 등록")
public class UserJiraSettingsController {

    private final UserJiraSettingsService service;

    @Operation(summary = "본인 Atlassian 계정 (email + api_token) 등록",
            description = "최초 1회만. token 은 AWS Secrets Manager 저장 — 응답에 노출 안 됨. " +
                    "이미 등록된 사용자가 다시 호출하면 400. 수정은 추후 별도 계정 수정 기능 사용.")
    @PutMapping
    public ResponseEntity<ApiResponse<Void>> register(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Valid @RequestBody UserJiraSettingsRequest request) {
        service.registerFirstTime(userDetails.getUserId(), request.getEmail(), request.getApiToken());
        return ResponseEntity.ok(ApiResponse.ok(null));
    }
}
