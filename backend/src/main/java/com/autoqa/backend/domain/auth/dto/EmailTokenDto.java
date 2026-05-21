package com.autoqa.backend.domain.auth.dto;

public record EmailTokenDto(
    String username,
    String email,
    String token
) {
}
