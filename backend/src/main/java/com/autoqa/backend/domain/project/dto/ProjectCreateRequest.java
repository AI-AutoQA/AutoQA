package com.autoqa.backend.domain.project.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import lombok.Getter;
import lombok.NoArgsConstructor;

@Getter
@NoArgsConstructor
public class ProjectCreateRequest {

    @NotBlank(message = "프로젝트 이름은 필수입니다")
    private String name;

    @NotBlank(message = "테스트 대상 URL은 필수입니다")
    @Pattern(regexp = "^https?://.*", message = "URL은 http:// 또는 https://로 시작해야 합니다")
    private String baseUrl;

    private String description;
}
