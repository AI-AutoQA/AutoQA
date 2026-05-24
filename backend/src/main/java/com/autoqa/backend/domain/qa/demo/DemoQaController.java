package com.autoqa.backend.domain.qa.demo;

import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.autoqa.backend.common.ApiResponse;
import com.autoqa.backend.domain.auth.security.CustomUserDetails;
import com.autoqa.backend.domain.qa.dto.response.ExecuteResponse;
import com.autoqa.backend.domain.qa.dto.response.PageDiscoverResponse;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@RestController
@RequestMapping("/api/qa/demo")
@RequiredArgsConstructor
@PreAuthorize("isAuthenticated()")
@Tag(name = "QA Demo", description = "배포 시연용 fixture replay API")
public class DemoQaController {

    private final DemoQaService demoQaService;

    @Operation(summary = "데모 fixture 준비 상태 확인",
            description = "s3://{artifacts-bucket}/demo/{demoId}/ 아래 필수 fixture 파일 존재 여부를 확인한다.")
    @GetMapping("/{demoId}/fixtures")
    public ResponseEntity<ApiResponse<DemoQaService.DemoFixtureStatus>> fixtures(
            @PathVariable String demoId) {
        return ResponseEntity.ok(ApiResponse.ok(demoQaService.inspectFixtures(demoId)));
    }

    @Operation(summary = "데모 QA 파이프라인 시작",
            description = "S3 fixture를 읽어 Redis pipeline/scenario cache를 seed하고, 분석/시나리오 생성 이벤트를 replay한다.")
    @PostMapping("/{demoId}/start")
    public ResponseEntity<ApiResponse<PageDiscoverResponse>> start(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @PathVariable String demoId) {
        log.info("POST /api/qa/demo/{}/start - userId={}", demoId, userDetails.getUserId());
        return ResponseEntity.ok(ApiResponse.ok(demoQaService.start(demoId, userDetails.getUserId())));
    }

    @Operation(summary = "데모 QA 실행 replay",
            description = "기존 프론트 실행 버튼은 /api/qa/execute를 호출해도 demo report면 자동 분기된다. 이 API는 수동 replay용이다.")
    @PostMapping("/{demoId}/reports/{reportId}/execute")
    public ResponseEntity<ApiResponse<ExecuteResponse>> execute(
            @PathVariable String demoId,
            @PathVariable String reportId) {
        log.info("POST /api/qa/demo/{}/reports/{}/execute", demoId, reportId);
        return ResponseEntity.ok(ApiResponse.ok(demoQaService.execute(reportId, "chromium")));
    }
}
