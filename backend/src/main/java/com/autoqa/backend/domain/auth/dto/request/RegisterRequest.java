package com.autoqa.backend.domain.auth.dto.request;

import com.autoqa.backend.common.validation.AlphaNumeric;
import com.autoqa.backend.common.validation.AlphaNumericSpecialCharOnly;
import com.autoqa.backend.common.validation.PasswordComplexity;
import com.fasterxml.jackson.annotation.JsonIgnore;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;

public record RegisterRequest(

    @NotBlank
    @AlphaNumeric
    String username,

    @NotBlank
    @AlphaNumericSpecialCharOnly
    @PasswordComplexity
    String password,

    @NotBlank
    String confirmPassword,
    
    @NotBlank
    @Email
    String email,

    @NotBlank
    String token
) {
    @AssertTrue(message = "Passwords don't match")
    @JsonIgnore
    public boolean isPasswordConfirmed() {
        return password != null && password.equals(confirmPassword);
    }
}
