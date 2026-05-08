package com.autoqa.backend.domain.qa.service;

import java.util.Map;

import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.infrastructure.redis.QaCancelFlagStore;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * QA 파이프라인 취소 요청 처리.
 * <p>
 * 동작 모델: 즉시 status 를 바꾸지 않고 cancel flag 만 SET.
 * Result queue 가 도착할 때 {@link QaPipelineOrchestrator} 가 flag 를 보고 CANCELLED 로 전이한다.
 * 외부 워커(AI / Playwright)는 자연 종료될 때까지 그대로 진행 — 다음 단계만 차단.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaCancelService {

    private final QaRedisStateService redisStateService;
    private final QaCancelFlagStore cancelFlagStore;
    private final QaRedisPublisher redisPublisher;

    public void cancel(String reportId, String reason) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);

        if (isTerminal(state.getStatus())) {
            throw new IllegalStateException(
                    "취소 불가: 이미 종료됨 (status=" + state.getStatus() + ")");
        }

        cancelFlagStore.set(reportId);
        log.info("Cancel flag set: reportId={}, currentStatus={}, reason={}",
                reportId, state.getStatus(), reason);

        QaEvent event = QaEvent.builder()
                .eventType("PIPELINE_CANCEL_REQUESTED")
                .reportId(reportId)
                .message("취소 요청 접수 — 현재 단계 종료 후 중단됩니다")
                .data(Map.of(
                        "currentStatus", state.getStatus(),
                        "reason", reason != null ? reason : ""))
                .build();
        publishToCurrentChannel(reportId, state.getStatus(), event);
    }

    private boolean isTerminal(String status) {
        return "COMPLETED".equals(status)
                || "FAILED".equals(status)
                || "CANCELLED".equals(status);
    }

    private void publishToCurrentChannel(String reportId, String status, QaEvent event) {
        switch (status) {
            case "PAGE_ANALYZING" ->
                    redisPublisher.publishReportPageDiscover(reportId, event);
            case "SCENARIO_GENERATING" ->
                    redisPublisher.publishReportScenarioGenerate(reportId, event);
            case "READY_TO_EXECUTE", "EXECUTING" ->
                    redisPublisher.publishReportExecute(reportId, event);
            default -> log.debug("No channel for status={}, skip publish", status);
        }
    }
}
