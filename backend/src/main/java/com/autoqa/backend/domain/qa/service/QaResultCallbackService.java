package com.autoqa.backend.domain.qa.service;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.request.ExecuteCallbackRequest;
import com.autoqa.backend.domain.qa.entity.QaPage;
import com.autoqa.backend.domain.qa.entity.QaReport;
import com.autoqa.backend.domain.qa.entity.QaScenario;
import com.autoqa.backend.domain.qa.entity.QaStep;
import com.autoqa.backend.domain.qa.repository.QaPageRepository;
import com.autoqa.backend.domain.qa.repository.QaReportRepository;
import com.autoqa.backend.domain.qa.repository.QaScenarioRepository;
import com.autoqa.backend.domain.qa.repository.QaStepRepository;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Node 실행 서버 콜백 처리.
 * 콜백 페이로드 + Redis 파이프라인 상태를 합쳐서
 * QaReport, QaPage, QaScenario, QaStep을 한 트랜잭션으로 DB 저장.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaResultCallbackService {

    private final QaReportRepository reportRepository;
    private final QaPageRepository pageRepository;
    private final QaScenarioRepository scenarioRepository;
    private final QaStepRepository stepRepository;
    private final QaRedisStateService redisStateService;
    private final QaRedisPublisher redisPublisher;

    @Transactional
    public void saveExecutionResult(ExecuteCallbackRequest req) {
        String reportId = req.getReportId();

        if (reportRepository.existsById(reportId)) {
            log.warn("Duplicate callback ignored for reportId={}", reportId);
            return;
        }

        QaPipelineState state = redisStateService.getOrThrow(reportId);

        // 1. QaReport 저장 (집계 + 메타 데이터)
        QaReport report = QaReport.builder()
                .id(reportId)
                .userId(state.getUserId())
                .pageUrl(state.getPageUrl())
                .summary(req.getSummary() != null ? req.getSummary() : "")
                .totalScenarios(req.getTotalScenarios() != null ? req.getTotalScenarios() : 0)
                .successCount(req.getSuccessCount() != null ? req.getSuccessCount() : 0)
                .failCount(req.getFailCount())
                .duration(req.getDuration())
                .testBrowser(req.getTestBrowser())
                .reportJson(req.getReportJson())
                .graph(req.getGraph())
                .build();
        reportRepository.save(report);

        // 2. 페이지 → 시나리오 → 스텝 저장
        List<ExecuteCallbackRequest.PageResult> pageResults = req.getPages();
        if (pageResults != null) {
            for (ExecuteCallbackRequest.PageResult pageResult : pageResults) {
                String pageUrl = resolvePageUrl(state, pageResult.getPageIndex());

                QaPage page = QaPage.builder()
                        .report(report)
                        .pageUrl(pageUrl)
                        .status(pageResult.getStatus() != null ? pageResult.getStatus() : "DONE")
                        .imageUrl(pageResult.getImageUrl() != null ? pageResult.getImageUrl() : "")
                        .pageReport(pageResult.getPageReport())
                        .build();
                pageRepository.save(page);

                if (pageResult.getScenarios() == null) continue;

                for (ExecuteCallbackRequest.ScenarioResult scenarioResult : pageResult.getScenarios()) {
                    QaScenario scenario = QaScenario.builder()
                            .page(page)
                            .scenarioName(scenarioResult.getScenarioName() != null ? scenarioResult.getScenarioName() : "")
                            .scenarioIndex(scenarioResult.getScenarioIndex() != null ? scenarioResult.getScenarioIndex() : 0)
                            .videoUrl(scenarioResult.getVideoUrl() != null ? scenarioResult.getVideoUrl() : "")
                            .summary(scenarioResult.getSummary())
                            .status(scenarioResult.getStatus())
                            .successCount(scenarioResult.getSuccessCount() != null ? scenarioResult.getSuccessCount() : 0)
                            .failCount(scenarioResult.getFailCount() != null ? scenarioResult.getFailCount() : 0)
                            .build();
                    scenarioRepository.save(scenario);

                    if (scenarioResult.getSteps() == null) continue;

                    for (ExecuteCallbackRequest.StepResult stepResult : scenarioResult.getSteps()) {
                        QaStep step = QaStep.builder()
                                .scenario(scenario)
                                .stepName(stepResult.getStepName() != null ? stepResult.getStepName() : "")
                                .stepOrder(stepResult.getStepOrder() != null ? stepResult.getStepOrder() : 0)
                                .actionType(stepResult.getActionType() != null ? stepResult.getActionType() : "")
                                .target(stepResult.getTarget())
                                .expectedResult(stepResult.getExpectedResult())
                                .status(stepResult.getStatus() != null ? stepResult.getStatus() : "")
                                .log(stepResult.getLog() != null ? stepResult.getLog() : "")
                                .imageUrl(stepResult.getImageUrl() != null ? stepResult.getImageUrl() : "")
                                .durationMs(stepResult.getDurationMs())
                                .build();
                        stepRepository.save(step);
                    }
                }
            }
        }

        // 3. 완료 이벤트 WebSocket 전송
        Map<String, Object> data = new HashMap<>();
        data.put("scenarioCount", req.getTotalScenarios());
        data.put("successCount", req.getSuccessCount());
        data.put("failCount", req.getFailCount());

        QaEvent event = QaEvent.builder()
                .eventType("EXECUTE_DONE")
                .reportId(reportId)
                .jobId(req.getJobId())
                .message("QA 실행 완료")
                .data(data)
                .build();
        redisPublisher.publishReportExecute(reportId, event);

        // 4. Redis 파이프라인 상태 삭제
        redisStateService.delete(reportId);

        log.info("QA execution saved to DB: reportId={}, jobId={}, total={}, success={}, fail={}",
                reportId, req.getJobId(), req.getTotalScenarios(), req.getSuccessCount(), req.getFailCount());
    }

    private String resolvePageUrl(QaPipelineState state, Integer pageIndex) {
        if (pageIndex == null || state.getPages() == null || pageIndex < 0 || pageIndex >= state.getPages().size()) {
            return "";
        }
        return state.getPages().get(pageIndex).getPageUrl();
    }
}
