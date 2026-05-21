package com.autoqa.backend.domain.user.entity;

import com.autoqa.backend.common.BaseTimeEntity;
import com.autoqa.backend.domain.user.enums.UserStatus;
import jakarta.persistence.*;
import lombok.AccessLevel;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;

@Entity
@Getter
@Table(name = "users")
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class User extends BaseTimeEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, unique = true)
    private String username;

    @Column(nullable = false, unique = true)
    private String email;

    @Column(nullable = false)
    private String passwordHash;

    @Column(nullable = false)
    @Enumerated(EnumType.STRING)
    private UserStatus status;

    /**
     * Atlassian 계정 email (AutoQA 가입 email 과 다를 수 있음). Jira Basic auth username 으로 사용.
     * Jira 설정 등록 전엔 null.
     */
    @Column(name = "jira_email", length = 255)
    private String jiraEmail;

    /**
     * AWS Secrets Manager 의 secret 이름 (예: "autoqa/prod/user-jira/{userId}").
     * token 평문은 DB / 로그 / SQS 어디에도 저장하지 않음. Jira 설정 등록 전엔 null.
     */
    @Column(name = "jira_secret_ref", length = 255)
    private String jiraSecretRef;

    @Builder
    private User(String username, String email, String passwordHash, UserStatus status) {
        this.username = username;
        this.email = email;
        this.passwordHash = passwordHash;
        this.status = status;
    }

    public void updatePassword(String encodedPassword) {
        this.passwordHash = encodedPassword;
    }

    public void withdraw() {
        this.status = UserStatus.DELETED;
    }

    public void updateJiraSettings(String jiraEmail, String jiraSecretRef) {
        this.jiraEmail = jiraEmail;
        this.jiraSecretRef = jiraSecretRef;
    }

    public void clearJiraSettings() {
        this.jiraEmail = null;
        this.jiraSecretRef = null;
    }
}
