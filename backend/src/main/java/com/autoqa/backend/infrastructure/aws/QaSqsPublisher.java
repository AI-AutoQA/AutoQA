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

    // qa-execute-queue: Node 실행 서버 consume
    @Value("${aws.sqs.queue-url}")
    private String executeQueueUrl;

    // qa-analysis-queue: 요소 탐색 서버 consume
    @Value("${aws.sqs.analysis-queue-url}")
    private String analysisQueueUrl;

    // PAGE_DISCOVER: 페이지 탐색 서버 consume
    public void publishPageDiscover(Object message) {
        publish(analysisQueueUrl, message);
    }

    // PAGE_ELEMENT_DISCOVER: 요소 탐색 서버 consume
    public void publishElementDiscover(Object message) {
        publish(analysisQueueUrl, message);
    }

    // SCENARIO_GENERATE: AI 시나리오 생성 서버 consume
    public void publishAnalyze(Object message) {
        publish(analysisQueueUrl, message);
    }

    // QA_EXECUTE: Node 실행 서버 consume
    public void publishExecute(Object message) {
        publish(executeQueueUrl, message);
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
