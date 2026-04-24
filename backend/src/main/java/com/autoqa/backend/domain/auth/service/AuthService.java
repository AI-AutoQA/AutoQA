package com.autoqa.backend.domain.auth.service;

import com.autoqa.backend.domain.auth.dto.JwtDto;
import com.autoqa.backend.domain.auth.dto.request.LoginRequest;
import com.autoqa.backend.domain.auth.jwt.JwtUtil;
import com.autoqa.backend.domain.auth.repository.RefreshTokenRepository;
import com.autoqa.backend.domain.auth.security.CustomUserDetails;
import jakarta.transaction.Transactional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Service;

@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class AuthService {

    private final AuthenticationManager authenticationManager;
    private final JwtUtil jwtUtil;
    private final RefreshTokenRepository refreshTokenRepository;

    public JwtDto login(LoginRequest request) {

        String username = request.username();
        String password = request.password();

        UsernamePasswordAuthenticationToken authToken =
            new UsernamePasswordAuthenticationToken(username, password);

        Authentication authentication = authenticationManager.authenticate(authToken);

        CustomUserDetails customUserDetails = (CustomUserDetails) authentication.getPrincipal();

        username = customUserDetails.getUsername();
        Long userId = customUserDetails.getUserId();

        String access = jwtUtil.createAccessToken(username, userId);
        String refresh = jwtUtil.createRefreshToken(username, userId);

        refreshTokenRepository.save(username, jwtUtil.getIdentifier(refresh), refresh);

        return new JwtDto(access, refresh);
    }
}
