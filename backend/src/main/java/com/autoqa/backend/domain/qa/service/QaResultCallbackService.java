package com.autoqa.backend.domain.qa.service;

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
import com.autoqa.backend.domain.qa.enums.DiscoverStatus;
import com.autoqa.backend.domain.qa.enums.ElementDiscoverStatus;
import com.autoqa.backend.domain.qa.enums.ScenarioStatus;
import com.autoqa.backend.domain.qa.enums.StepStatus;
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
 * Node 실행 서버의 콜백 처리.
 * Redis 파이프라인 상태를 읽어 QaReport, QaPage, QaScenario, QaStep을
 * 한 트랜잭션에서 DB에 저장하고 Redis 상태를 삭제.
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

        QaReport report = QaReport.builder()
                .id(reportId)
                .targetUrl(state.getTargetUrl())
                .discoverStatus(DiscoverStatus.DONE)
                .elementDiscoverStatus(ElementDiscoverStatus.DONE)
                .s3Url(state.getS3Url())
                .jobId(req.getJobId())
                .build();
        reportRepository.save(report);

        if (state.getPages() != null) {
            for (QaPipelineState.PageInfo pageInfo : state.getPages()) {
                QaPage page = QaPage.builder()
                        .report(report)
                        .pageUrl(pageInfo.getPageUrl())
                        .build();
                pageRepository.save(page);
            }
        }

        List<ExecuteCallbackRequest.ScenarioResult> scenarioResults = req.getScenarios();
        if (scenarioResults != null) {
            for (ExecuteCallbackRequest.ScenarioResult sr : scenarioResults) {
                ScenarioStatus scenarioStatus = "PASSED".equalsIgnoreCase(sr.getStatus())
                        ? ScenarioStatus.PASSED : ScenarioStatus.FAILED;

                QaScenario scenario = QaScenario.builder()
                        .report(report)
                        .jobId(req.getJobId())
                        .scenarioTitle(sr.getScenarioTitle())
                        .scenarioIndex(sr.getScenarioIndex())
                        .status(scenarioStatus)
                        .build();
                scenarioRepository.save(scenario);

                if (sr.getSteps() != null) {
                    for (ExecuteCallbackRequest.StepResult stepResult : sr.getSteps()) {
                        StepStatus stepStatus = "PASSED".equalsIgnoreCase(stepResult.getStatus())
                                ? StepStatus.PASSED : StepStatus.FAILED;

                        QaStep step = QaStep.builder()
                                .scenario(scenario)
                                .stepOrder(stepResult.getStepOrder())
                                .action(stepResult.getAction())
                                .target(stepResult.getTarget())
                                .expectedResult(stepResult.getExpectedResult())
                                .status(stepStatus)
                                .errorMessage(stepResult.getErrorMessage())
                                .durationMs(stepResult.getDurationMs())
                                .build();
                        stepRepository.save(step);
                    }
                }
            }
        }

        QaEvent event = QaEvent.builder()
                .eventType("EXECUTE_COMPLETED")
                .reportId(reportId)
                .jobId(req.getJobId())
                .message("QA 실행 완료 및 DB 저장")
                .data(Map.of("scenarioCount", scenarioResults != null ? scenarioResults.size() : 0))
                .build();
        redisPublisher.publishExecute(req.getJobId(), event);

        redisStateService.delete(reportId);

        log.info("QA execution saved to DB: reportId={}, jobId={}, scenarios={}",
                reportId, req.getJobId(), scenarioResults != null ? scenarioResults.size() : 0);
    }
}
