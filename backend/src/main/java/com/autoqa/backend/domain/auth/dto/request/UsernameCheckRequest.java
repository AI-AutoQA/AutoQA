package com.autoqa.backend.domain.auth.dto.request;

import com.autoqa.backend.common.validation.AlphaNumeric;
import jakarta.validation.constraints.NotBlank;

public record UsernameCheckRequest(
    @NotBlank
    @AlphaNumeric
    String username
) {
}
