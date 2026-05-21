package com.autoqa.backend.domain.user.controller;

import com.autoqa.backend.common.ApiResponse;
import com.autoqa.backend.common.config.property.CookieProperties;
import com.autoqa.backend.domain.auth.dto.JwtDto;
import com.autoqa.backend.domain.auth.dto.response.JwtResponse;
import com.autoqa.backend.domain.auth.security.CustomUserDetails;
import com.autoqa.backend.domain.auth.util.CookieUtil;
import com.autoqa.backend.domain.user.dto.request.ChangePasswordRequest;
import com.autoqa.backend.domain.user.dto.request.WithdrawRequest;
import com.autoqa.backend.domain.user.service.UserService;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequiredArgsConstructor
@RequestMapping("/api/user")
@PreAuthorize("isAuthenticated()")
@Tag(name = "User", description = "유저 관련 API")
public class UserController {

    private final UserService userService;
    private final CookieProperties cookieProperties;

    @PatchMapping("/me/password")
    public ResponseEntity<ApiResponse<JwtResponse>> changePassword(
        @AuthenticationPrincipal CustomUserDetails userDetails,
        @Valid @RequestBody ChangePasswordRequest request, HttpServletResponse response
    ) {

        JwtDto jwtDto = userService.changePassword(userDetails.getUserId(), request);

        response.setHeader("Authorization", "Bearer " + jwtDto.accessToken());
        response.addCookie(CookieUtil.createCookie("refresh", jwtDto.refreshToken(), cookieProperties.getMaxAge()));

        return ResponseEntity.ok(ApiResponse.ok(new JwtResponse(jwtDto.accessToken())));
    }

    @DeleteMapping("/me")
    public ResponseEntity<ApiResponse<Void>> withdraw(
        @AuthenticationPrincipal CustomUserDetails userDetails,
        @Valid @RequestBody WithdrawRequest request, HttpServletResponse response
    ) {

        userService.withdraw(userDetails.getUserId(), request);

        response.addCookie(CookieUtil.createCookie("refresh", null, cookieProperties.getDeleteAge()));

        return ResponseEntity.ok(ApiResponse.ok(null));
    }
}
