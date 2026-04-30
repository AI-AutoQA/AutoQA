package com.autoqa.backend.domain.testresult;

import com.autoqa.backend.common.ApiResponse;
import com.autoqa.backend.domain.testresult.dto.TestResultCreateRequest;
import com.autoqa.backend.domain.testresult.dto.TestResultResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/results")
@RequiredArgsConstructor
@PreAuthorize("isAuthenticated()")
public class TestResultController {

    private final TestResultService testResultService;

    @GetMapping("/jobs/{jobId}")
    public ResponseEntity<ApiResponse<TestResultResponse>> getByJobId(@PathVariable Long jobId) {
        return ResponseEntity.ok(ApiResponse.ok(testResultService.getByJobId(jobId)));
    }

    // Worker가 결과 저장 시 호출
    @PostMapping
    public ResponseEntity<ApiResponse<TestResultResponse>> save(
            @RequestBody TestResultCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.ok(testResultService.save(request)));
    }
}
