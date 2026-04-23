package com.autoqa.backend.domain.auth.dto;

import com.autoqa.backend.domain.auth.enums.EmailVerifyPurpose;

public record EmailVerifyDto(
    EmailVerifyPurpose purpose,
    String email
) {
}
