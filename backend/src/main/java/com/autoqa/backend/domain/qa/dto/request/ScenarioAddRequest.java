package com.autoqa.backend.domain.qa.dto.request;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class ScenarioAddRequest {

    @NotBlank(message = "userPrompt 는 필수입니다")
    @Size(max = 2000, message = "userPrompt 는 2000자 이하여야 합니다")
    @Schema(description = "사용자 자연어 입력. GMS 가 이를 기반으로 시나리오 1건을 만들어 Redis 에 추가한다.",
            example = "상품 목록 페이지로 이동해서 검색창에 '책'을 입력하고 검색 버튼을 누르는 시나리오")
    private String userPrompt;
}
