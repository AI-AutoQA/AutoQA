package com.autoqa.backend.domain.auth.dto.request;

public record LoginRequest(
    String username,
    String password
) {
}
