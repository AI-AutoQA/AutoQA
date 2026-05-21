package com.autoqa.backend.domain.testjob;

import com.autoqa.backend.common.ApiResponse;
import com.autoqa.backend.domain.testjob.dto.TestJobCreateRequest;
import com.autoqa.backend.domain.testjob.dto.TestJobResponse;
import com.autoqa.backend.domain.testjob.dto.TestJobUpdateRequest;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/v1/jobs")
@RequiredArgsConstructor
@PreAuthorize("isAuthenticated()")
public class TestJobController {

    private final TestJobService testJobService;

    @GetMapping
    public ResponseEntity<ApiResponse<List<TestJobResponse>>> getByProject(
            @RequestParam Long projectId) {
        return ResponseEntity.ok(ApiResponse.ok(testJobService.getByProject(projectId)));
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<TestJobResponse>> getById(@PathVariable Long id) {
        return ResponseEntity.ok(ApiResponse.ok(testJobService.getById(id)));
    }

    @PostMapping
    public ResponseEntity<ApiResponse<TestJobResponse>> create(
            @Valid @RequestBody TestJobCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.ok(testJobService.create(request)));
    }

    // Worker가 진행 상태 업데이트 시 호출
    @PatchMapping("/{id}/status")
    public ResponseEntity<ApiResponse<TestJobResponse>> updateStatus(
            @PathVariable Long id,
            @RequestBody TestJobUpdateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(testJobService.updateStatus(id, request)));
    }
}
