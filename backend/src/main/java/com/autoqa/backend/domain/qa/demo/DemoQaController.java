package com.autoqa.backend.domain.qa.demo;

import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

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
@Tag(name = "QA Demo", description = "Demo fixture replay API")
public class DemoQaController {

    private final DemoQaService demoQaService;

    @Operation(summary = "Check demo fixture status",
            description = "Checks required files under s3://{artifacts-bucket}/demo/{demoId}/.")
    @GetMapping("/{demoId}/fixtures")
    public ResponseEntity<ApiResponse<DemoQaService.DemoFixtureStatus>> fixtures(
            @PathVariable String demoId) {
        return ResponseEntity.ok(ApiResponse.ok(demoQaService.inspectFixtures(demoId)));
    }

    @Operation(summary = "Upload demo fixture zip for developers",
            description = "Uploads a zipped outputs/demo-fixtures/{demoId} directory into s3://{artifacts-bucket}/demo/{demoId}/.")
    @PostMapping(value = "/{demoId}/fixtures/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<ApiResponse<DemoQaService.DemoFixtureUploadResult>> uploadFixtures(
            @PathVariable String demoId,
            @RequestHeader(value = "X-Demo-Admin-Token", required = false) String token,
            @RequestPart("file") MultipartFile file) {
        log.info("POST /api/qa/demo/{}/fixtures/upload - file={}, size={}",
                demoId, file.getOriginalFilename(), file.getSize());
        return ResponseEntity.ok(ApiResponse.ok(demoQaService.uploadFixtureZip(demoId, token, file)));
    }

    @Operation(summary = "Start demo QA pipeline",
            description = "Seeds Redis from S3 fixtures and replays analysis/scenario generation events.")
    @PostMapping("/{demoId}/start")
    public ResponseEntity<ApiResponse<PageDiscoverResponse>> start(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @PathVariable String demoId) {
        log.info("POST /api/qa/demo/{}/start - userId={}", demoId, userDetails.getUserId());
        return ResponseEntity.ok(ApiResponse.ok(demoQaService.start(demoId, userDetails.getUserId())));
    }

    @Operation(summary = "Replay demo QA execution",
            description = "Replays execution fixture for a demo report.")
    @PostMapping("/{demoId}/reports/{reportId}/execute")
    public ResponseEntity<ApiResponse<ExecuteResponse>> execute(
            @PathVariable String demoId,
            @PathVariable String reportId) {
        log.info("POST /api/qa/demo/{}/reports/{}/execute", demoId, reportId);
        return ResponseEntity.ok(ApiResponse.ok(demoQaService.execute(reportId, "chromium")));
    }
}
