package com.autoqa.backend.domain.auth.enums;

public enum EmailVerifyPurpose {
    REGISTER("[AutoQA] 회원가입 인증 코드입니다.", "register"),
    FIND_ID("[AutoQA] 아이디 찾기 인증 코드입니다.", "find-id"),
    PASSWORD_RESET("[AutoQA] 비밀번호 재설정 인증 코드입니다.", "password-reset");

    private final String subject;
    private final String prefix;

    EmailVerifyPurpose(String subject, String prefix) {
        this.subject = subject;
        this.prefix = prefix;
    }

    public String getSubject() {
        return subject;
    }

    public String getPrefix() {
        return prefix;
    }
}
