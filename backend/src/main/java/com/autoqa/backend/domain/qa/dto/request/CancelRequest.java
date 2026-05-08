package com.autoqa.backend.domain.qa.dto.request;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import lombok.Getter;

@Getter
public class CancelRequest {

    @NotBlank
    @JsonProperty("report_id")
    @Schema(description = "취소할 파이프라인의 reportId", example = "abc-123-uuid")
    private String reportId;

    @Size(max = 500)
    @JsonProperty("reason")
    @Schema(description = "취소 사유 (선택)", example = "잘못된 URL 입력")
    private String reason;
}
