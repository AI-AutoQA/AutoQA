package com.autoqa.backend.domain.auth.dto.request;

import com.autoqa.backend.common.validation.AlphaNumeric;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;

public record ResetPasswordRequest(
    @NotBlank
    @AlphaNumeric
    String username,

    @NotBlank
    @Email
    String email,

    @NotBlank
    String token
) {
}
