package com.autoqa.backend.domain.qa.service;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.response.AnalyzeResponse;
import com.autoqa.backend.infrastructure.redis.QaCancelFlagStore;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 시나리오 생성 재시도 (내부 호출 전용).
 * <p>
 * 호출 시점: {@code QaPipelineOrchestrator.onScenarioGenerateDone()} 에서 suite 검증 실패
 * 후 시도 횟수가 한도 미만일 때 자동 호출. 외부 API 엔드포인트는 없음 — 사용자는
 * 완성된 시나리오를 받을 때까지 retry 가 일어났는지조차 모름.
 * <p>
 * 흐름:
 *   1. Redis 잔여물 정리 (qa:scenarios:{id}:scenarios, :meta, qa:cancel:{id})
 *   2. pipeline state 리셋 (failureReason/detailStage 클리어, status = SCENARIO_GENERATING)
 *   3. QaAnalyzeService.analyze 재호출 → SQS publish
 * <p>
 * 가드(시도 횟수, status 검증)는 호출자(Orchestrator)가 담당. 이 메서드는 핵심 로직만.
 * <p>
 * AI Worker 는 단일 스레드 직렬 처리 + 멱등성 체크(meta_exists)가 있어 SQS 자동 재시도와
 * 내부 retry 가 겹쳐도 안전.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaScenarioRetryService {

    private static final String SCENARIOS_KEY_FORMAT = "qa:scenarios:%s:scenarios";
    private static final String META_KEY_FORMAT = "qa:scenarios:%s:meta";

    private final QaRedisStateService redisStateService;
    private final QaCancelFlagStore cancelFlagStore;
    private final QaAnalyzeService analyzeService;
    private final StringRedisTemplate stringRedisTemplate;

    public AnalyzeResponse retry(String reportId) {
        QaPipelineState snapshot = redisStateService.getOrThrow(reportId);

        String briefS3Url = snapshot.getBriefS3Url();
        String summaryS3Url = snapshot.getSummaryS3Url();
        if (briefS3Url == null || summaryS3Url == null) {
            throw new IllegalStateException(
                    "재시도 불가: 분석 산출물(brief/summary S3 URL)이 state 에 없음");
        }

        // 잔여물 cleanup (state 외 Redis 키 + cancel flag)
        stringRedisTemplate.delete(String.format(SCENARIOS_KEY_FORMAT, reportId));
        stringRedisTemplate.delete(String.format(META_KEY_FORMAT, reportId));
        cancelFlagStore.clear(reportId);

        // state 리셋은 atomic — 다른 스레드(예: AI progress 이벤트)와의 race 방지
        redisStateService.modify(reportId, state -> {
            state.setFailureReason(null);
            state.setStatus("SCENARIO_GENERATING");
            state.setDetailStage(null);
            state.setDetailOrder(null);
            state.setDetailMessage(null);
            state.setDetailSource(null);
        });

        log.info("Scenario retry triggered: reportId={}", reportId);
        return analyzeService.analyze(reportId, briefS3Url, summaryS3Url);
    }
}
