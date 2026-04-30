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
 * AI Worker → Backend 결과 메시지를 받아 READY_TO_EXECUTE 로 전이.
 *
 * 스펙: ai-scenario-server-spec.md v1.1 §7.
 *   - status: "success" | "fail"
 *   - 성공 시 result_s3_url 에 scenarios.json 위치 포함
 *   - 실패 시 error.{code, message, retry_count} + error_s3_url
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

        if (isSuccess(msg.getStatus())) {
            // result_s3_url 에 scenarios.json 위치가 들어옴 (스펙 §7-2)
            orchestrator.onScenarioGenerateDone(reportId, msg.getResultS3Url());
        } else {
            String reason = (msg.getError() != null && msg.getError().getMessage() != null)
                    ? msg.getError().getMessage()
                    : "scenario generate failed";
            orchestrator.onPipelineFailed(reportId, "SCENARIO_GENERATE_FAILED", reason);
        }
    }

    private void relayProgress(String reportId, ScenarioResultMessage msg) {
        Map<String, Object> data = new HashMap<>();
        if (msg.getResultS3Url() != null) data.put("resultS3Url", msg.getResultS3Url());
        if (msg.getSuiteId() != null)     data.put("suiteId", msg.getSuiteId());
        if (msg.getScenarioCount() != null) data.put("scenarioCount", msg.getScenarioCount());
        if (msg.getError() != null) {
            data.put("errorCode", msg.getError().getCode());
            data.put("errorMessage", msg.getError().getMessage());
        }

        boolean ok = isSuccess(msg.getStatus());
        QaEvent event = QaEvent.builder()
                .eventType(ok ? "SCENARIO_GENERATE_DONE" : "SCENARIO_GENERATE_FAILED")
                .reportId(reportId)
                .message(ok ? "시나리오 생성 완료" : "시나리오 생성 실패")
                .data(data)
                .build();
        redisPublisher.publishReportScenarioGenerate(reportId, event);
    }

    /** 스펙 §7-2: status="success" 면 성공. */
    private boolean isSuccess(String status) {
        return "success".equalsIgnoreCase(status);
    }
}
