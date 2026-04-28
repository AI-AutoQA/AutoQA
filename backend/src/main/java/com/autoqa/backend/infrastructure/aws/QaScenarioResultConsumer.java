package com.autoqa.backend.infrastructure.aws;

import java.util.HashMap;
import java.util.Map;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.ScenarioResultMessage;
import com.autoqa.backend.domain.qa.service.QaPipelineOrchestrator;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.services.sqs.SqsClient;

/**
 * 시나리오 생성 결과 큐 컨슈머.
 * AI Worker → Backend 결과 메시지를 받아 READY_TO_EXECUTE 로 전이 (사용자 검토 대기).
 */
@Slf4j
@Component
public class QaScenarioResultConsumer extends AbstractSqsResultConsumer<ScenarioResultMessage> {

    private final QaPipelineOrchestrator orchestrator;
    private final QaRedisPublisher redisPublisher;
    private final String queueUrl;

    public QaScenarioResultConsumer(SqsClient sqsClient,
                                    ObjectMapper objectMapper,
                                    QaPipelineOrchestrator orchestrator,
                                    QaRedisPublisher redisPublisher,
                                    @Value("${aws.sqs.scenario-result-queue-url:}") String queueUrl) {
        super(sqsClient, objectMapper, ScenarioResultMessage.class, "qa-scenario-result");
        this.orchestrator = orchestrator;
        this.redisPublisher = redisPublisher;
        this.queueUrl = queueUrl;
    }

    @Override
    protected String queueUrl() {
        return queueUrl;
    }

    @Override
    protected void handle(ScenarioResultMessage msg) {
        String reportId = msg.getJobId();

        relayProgress(reportId, msg);

        if (isPassed(msg.getStatus())) {
            orchestrator.onScenarioGenerateDone(reportId, msg.getSuiteS3Url());
        } else {
            orchestrator.onPipelineFailed(reportId, "SCENARIO_GENERATE_FAILED",
                    msg.getErrorMessage() != null ? msg.getErrorMessage() : "scenario generate failed");
        }
    }

    private void relayProgress(String reportId, ScenarioResultMessage msg) {
        Map<String, Object> data = new HashMap<>();
        data.put("suiteS3Url", msg.getSuiteS3Url());
        data.put("suiteId", msg.getSuiteId());
        data.put("scenarioCount", msg.getScenarioCount());
        if (msg.getErrorMessage() != null) data.put("errorMessage", msg.getErrorMessage());

        QaEvent event = QaEvent.builder()
                .eventType(msg.getEventType() != null ? msg.getEventType() : "SCENARIO_GENERATE_DONE")
                .reportId(reportId)
                .message(isPassed(msg.getStatus()) ? "시나리오 생성 완료" : "시나리오 생성 실패")
                .data(data)
                .build();
        redisPublisher.publishReportScenarioGenerate(reportId, event);
    }

    private boolean isPassed(String status) {
        return "PASSED".equalsIgnoreCase(status) || "SUCCESS".equalsIgnoreCase(status);
    }
}
