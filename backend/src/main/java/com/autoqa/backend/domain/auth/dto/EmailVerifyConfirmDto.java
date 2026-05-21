package com.autoqa.backend.domain.auth.dto;

import com.autoqa.backend.domain.auth.enums.EmailVerifyPurpose;

public record EmailVerifyConfirmDto(
    EmailVerifyPurpose purpose,
    String email,
    String code
) {
}
