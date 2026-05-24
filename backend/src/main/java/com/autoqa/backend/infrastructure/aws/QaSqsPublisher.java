package com.autoqa.backend.infrastructure.aws;

import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.services.sqs.SqsClient;
import software.amazon.awssdk.services.sqs.model.SendMessageRequest;

@Slf4j
@Component
@RequiredArgsConstructor
public class QaSqsPublisher {

    private final SqsClient sqsClient;
    private final ObjectMapper objectMapper;

    // 페이지 탐색 + 요소 분석 통합 작업 큐
    @Value("${aws.sqs.page-analysis-queue-url}")
    private String pageAnalysisQueueUrl;

    // 시나리오 생성 작업 큐
    @Value("${aws.sqs.scenario-queue-url}")
    private String scenarioQueueUrl;

    // QA 실행 작업 큐
    @Value("${aws.sqs.execute-queue-url}")
    private String executeQueueUrl;

    @Value("${aws.sqs.execute-result-queue-url:}")
    private String executeResultQueueUrl;

    public void publishPageAnalysis(Object message) {
        publish(pageAnalysisQueueUrl, message);
    }

    public void publishAnalyze(Object message) {
        publish(scenarioQueueUrl, message);
    }

    public void publishExecute(Object message) {
        publish(executeQueueUrl, message);
    }

    public void publishExecuteResult(Object message) {
        publish(executeResultQueueUrl, message);
    }

    private void publish(String queueUrl, Object message) {
        try {
            String body = objectMapper.writeValueAsString(message);
            SendMessageRequest request = SendMessageRequest.builder()
                    .queueUrl(queueUrl)
                    .messageBody(body)
                    .build();
            sqsClient.sendMessage(request);
            log.info("QA SQS published to {}: {}", queueUrl, body);
        } catch (Exception e) {
            log.error("QA SQS publish failed to {}: {}", queueUrl, e.getMessage(), e);
            throw new RuntimeException("SQS publish failed: " + e.getMessage(), e);
        }
    }
}
