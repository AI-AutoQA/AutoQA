package com.autoqa.backend.domain.auth.jwt;

import com.autoqa.backend.domain.auth.repository.AccessTokenRepository;
import com.autoqa.backend.domain.auth.security.CustomUserDetails;
import com.autoqa.backend.domain.auth.util.ResponseUtil;
import io.jsonwebtoken.Claims;
import io.jsonwebtoken.ExpiredJwtException;
import io.jsonwebtoken.JwtException;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;

@Slf4j
@RequiredArgsConstructor
public class JwtFilter extends OncePerRequestFilter {

    private final JwtUtil jwtUtil;
    private final AccessTokenRepository accessTokenRepository;
    private final boolean permitAnalyzeWithoutAuth;

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain) throws ServletException, IOException {

        String authorization = request.getHeader("Authorization");

        if (authorization == null || !authorization.startsWith("Bearer ")) {
            filterChain.doFilter(request, response);
            return;
        }

        String accessToken = authorization.split(" ")[1];

        if (accessTokenRepository.isBlacklisted(accessToken)) {
            log.error("Blacklisted access token.");
            ResponseUtil.setResponse(response, HttpStatus.UNAUTHORIZED, false, "Invalid access token.");
            return;
        }

        Claims claims;
        try {
            claims = jwtUtil.extractAllClaims(accessToken);
        } catch (ExpiredJwtException e) {
            if (!"access".equals(e.getClaims().get("category", String.class))) {
                log.error("Expired token is not an access token.");
                ResponseUtil.setResponse(response, HttpStatus.UNAUTHORIZED, false, "Invalid access token.");
                return;
            }
            log.error("Access token expired.");
            ResponseUtil.setResponse(response, HttpStatus.UNAUTHORIZED, false, "NEED_REISSUE");
            return;
        } catch (JwtException e) {
            log.error("Invalid access token.");
            ResponseUtil.setResponse(response, HttpStatus.UNAUTHORIZED, false, "Invalid access token.");
            return;
        }

        if (!"access".equals(claims.get("category", String.class))) {
            log.error("Not an access token.");
            ResponseUtil.setResponse(response, HttpStatus.UNAUTHORIZED, false, "Not an access token.");
            return;
        }

        String username = claims.get("username", String.class);
        Long userId = claims.get("userId", Long.class);

        long issuedAtMs = claims.getIssuedAt().getTime();
        boolean invalidated = accessTokenRepository.findInvalidationTime(username)
            .map(invalidatedAtMs -> issuedAtMs < invalidatedAtMs)
            .orElse(false);

        if (invalidated) {
            log.error("Access token invalidated. username={}", username);
            ResponseUtil.setResponse(response, HttpStatus.UNAUTHORIZED, false, "Invalid access token.");
            return;
        }

        CustomUserDetails customUserDetails = CustomUserDetails.forJwt(username, userId);
        Authentication authToken = new UsernamePasswordAuthenticationToken(customUserDetails, null, customUserDetails.getAuthorities());
        SecurityContextHolder.getContext().setAuthentication(authToken);

        filterChain.doFilter(request, response);
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) throws ServletException {
        String path = request.getRequestURI();

        return path.startsWith("/api/auth/") ||
            path.startsWith("/ws/") ||
            (permitAnalyzeWithoutAuth && path.equals("/api/qa/analyze")) ||
            path.startsWith("/swagger-ui") ||
            path.startsWith("/api-docs") ||
            path.startsWith("/api/swagger-ui") ||
            path.startsWith("/api/api-docs") ||
            path.equals("/error") ||
            path.equals("/favicon.ico") ||
            path.equals("/health");
    }
}
