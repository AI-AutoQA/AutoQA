package com.autoqa.backend.infrastructure.redis;

import com.autoqa.backend.domain.qa.dto.response.JiraBulkStatusResponse;
import com.autoqa.backend.domain.qa.dto.response.JiraBulkStatusResponse.JiraBulkScenarioResult;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/**
 * 일괄 발급 job 상태를 Redis 에 저장 / 조회.
 * <p>
 * Key: {@code autoqa:jira-bulk:{jobId}} — TTL 1시간.
 * <br>
 * Value: 직렬화된 {@link JiraBulkStatusResponse}.
 * <p>
 * 같은 reportId 중복 트리거 방지용 sentinel key:
 * {@code autoqa:jira-bulk:report:{reportId}} = jobId, TTL 1시간.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class JiraBulkJobRedisStore {

    private static final String JOB_KEY_PREFIX = "autoqa:jira-bulk:";
    private static final String REPORT_LOCK_PREFIX = "autoqa:jira-bulk:report:";
    private static final Duration TTL = Duration.ofHours(1);
    private static final TypeReference<JiraBulkStatusResponse> STATUS_TYPE = new TypeReference<>() {};

    private final StringRedisTemplate redis;
    private final ObjectMapper objectMapper;

    /** 보고서별 동시 진행 lock — set if not exists. true = 점유 성공, false = 이미 진행 중. */
    public boolean tryAcquireReportLock(String reportId, String jobId) {
        Boolean ok = redis.opsForValue().setIfAbsent(REPORT_LOCK_PREFIX + reportId, jobId, TTL);
        return Boolean.TRUE.equals(ok);
    }

    public void releaseReportLock(String reportId) {
        redis.delete(REPORT_LOCK_PREFIX + reportId);
    }

    /** 신규 job 초기 state 저장. */
    public void initJob(String jobId, int total) {
        JiraBulkStatusResponse init = JiraBulkStatusResponse.builder()
                .jobId(jobId)
                .status("RUNNING")
                .total(total)
                .done(0)
                .successCount(0)
                .skippedCount(0)
                .failedCount(0)
                .results(new ArrayList<>())
                .build();
        save(jobId, init);
    }

    public JiraBulkStatusResponse get(String jobId) {
        String raw = redis.opsForValue().get(JOB_KEY_PREFIX + jobId);
        if (raw == null) return null;
        try {
            return objectMapper.readValue(raw, STATUS_TYPE);
        } catch (Exception e) {
            log.warn("Failed to parse jira-bulk job state: jobId={}, msg={}", jobId, e.getMessage());
            return null;
        }
    }

    /** 시나리오 1개 결과 추가 + done/카운트 갱신. */
    public void recordResult(String jobId, JiraBulkScenarioResult result) {
        JiraBulkStatusResponse current = get(jobId);
        if (current == null) {
            log.warn("jira-bulk job state missing: jobId={}", jobId);
            return;
        }
        List<JiraBulkScenarioResult> results = new ArrayList<>(current.getResults());
        results.add(result);
        int success = current.getSuccessCount() + ("SUCCESS".equals(result.getStatus()) ? 1 : 0);
        int skipped = current.getSkippedCount() + ("SKIPPED".equals(result.getStatus()) ? 1 : 0);
        int failed  = current.getFailedCount()  + ("FAILED".equals(result.getStatus())  ? 1 : 0);
        JiraBulkStatusResponse updated = JiraBulkStatusResponse.builder()
                .jobId(jobId)
                .status(current.getStatus())
                .total(current.getTotal())
                .done(current.getDone() + 1)
                .successCount(success)
                .skippedCount(skipped)
                .failedCount(failed)
                .results(results)
                .build();
        save(jobId, updated);
    }

    public void markCompleted(String jobId) {
        JiraBulkStatusResponse current = get(jobId);
        if (current == null) return;
        JiraBulkStatusResponse updated = JiraBulkStatusResponse.builder()
                .jobId(current.getJobId())
                .status("COMPLETED")
                .total(current.getTotal())
                .done(current.getDone())
                .successCount(current.getSuccessCount())
                .skippedCount(current.getSkippedCount())
                .failedCount(current.getFailedCount())
                .results(current.getResults())
                .build();
        save(jobId, updated);
    }

    private void save(String jobId, JiraBulkStatusResponse state) {
        try {
            String json = objectMapper.writeValueAsString(state);
            redis.opsForValue().set(JOB_KEY_PREFIX + jobId, json, TTL);
        } catch (Exception e) {
            log.error("Failed to save jira-bulk job state: jobId={}, msg={}", jobId, e.getMessage());
        }
    }
}
