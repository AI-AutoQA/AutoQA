package com.autoqa.backend.infrastructure.aws;

import java.util.HashMap;
import java.util.Map;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.ExecuteResultMessage;
import com.autoqa.backend.domain.qa.service.QaPipelineOrchestrator;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.services.sqs.SqsClient;

/**
 * QA 실행 결과 큐 컨슈머.
 * Playwright Worker → Backend 결과 메시지를 받아 DB 저장 + COMPLETED 전이.
 */
@Slf4j
@Component
public class QaExecuteResultConsumer extends AbstractSqsResultConsumer<ExecuteResultMessage> {

    private final QaPipelineOrchestrator orchestrator;
    private final QaRedisPublisher redisPublisher;
    private final String queueUrl;

    public QaExecuteResultConsumer(SqsClient sqsClient,
                                   ObjectMapper objectMapper,
                                   QaPipelineOrchestrator orchestrator,
                                   QaRedisPublisher redisPublisher,
                                   @Value("${aws.sqs.execute-result-queue-url:}") String queueUrl) {
        super(sqsClient, objectMapper, ExecuteResultMessage.class, "qa-execute-result");
        this.orchestrator = orchestrator;
        this.redisPublisher = redisPublisher;
        this.queueUrl = queueUrl;
    }

    @Override
    protected String queueUrl() {
        return queueUrl;
    }

    @Override
    protected void handle(ExecuteResultMessage msg) {
        String reportId = msg.getJobId();

        relayProgress(reportId, msg);

        try {
            orchestrator.onExecuteDone(reportId, msg);
        } catch (Exception e) {
            log.error("Execute result handle failed for reportId={}: {}", reportId, e.getMessage(), e);
            throw new RuntimeException("Execute result save failed: " + e.getMessage(), e);
        }
    }

    private void relayProgress(String reportId, ExecuteResultMessage msg) {
        Map<String, Object> data = new HashMap<>();
        data.put("resultS3Url", msg.getResultS3Url());
        if (msg.getSummary() != null) {
            ExecuteResultMessage.ExecuteSummary s = msg.getSummary();
            data.put("totalScenarios", s.getTotalScenarios());
            data.put("passed", s.getPassed());
            data.put("partial", s.getPartial());
            data.put("failed", s.getFailed());
        }
        if (msg.getErrorMessage() != null) data.put("errorMessage", msg.getErrorMessage());

        boolean executionResultCreated = hasText(msg.getResultS3Url());
        String eventType = executionResultCreated
                ? "QA_EXECUTE_DONE"
                : (msg.getEventType() != null ? msg.getEventType() : "QA_EXECUTE_FAILED");

        QaEvent event = QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .message("실행 결과 수신")
                .data(data)
                .build();
        redisPublisher.publishReportExecute(reportId, event);
    }

    private boolean hasText(String value) {
        return value != null && !value.isBlank();
    }
}
