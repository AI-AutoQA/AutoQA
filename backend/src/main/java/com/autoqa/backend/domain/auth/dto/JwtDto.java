package com.autoqa.backend.domain.auth.dto;

public record JwtDto(

    String accessToken,
    String refreshToken
) {
}
