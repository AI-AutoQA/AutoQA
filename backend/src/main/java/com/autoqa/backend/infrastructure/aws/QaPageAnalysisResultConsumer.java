package com.autoqa.backend.infrastructure.aws;

import java.util.HashMap;
import java.util.Map;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.PageAnalysisResultMessage;
import com.autoqa.backend.domain.qa.service.QaPipelineOrchestrator;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.services.sqs.SqsClient;

/**
 * 페이지 분석 결과 큐 컨슈머.
 * Playwright Worker → Backend 결과 메시지를 받아 다음 단계(시나리오 생성) 자동 트리거.
 */
@Slf4j
@Component
public class QaPageAnalysisResultConsumer extends AbstractSqsResultConsumer<PageAnalysisResultMessage> {

    private final QaPipelineOrchestrator orchestrator;
    private final QaRedisPublisher redisPublisher;
    private final String queueUrl;

    public QaPageAnalysisResultConsumer(SqsClient sqsClient,
                                        ObjectMapper objectMapper,
                                        QaPipelineOrchestrator orchestrator,
                                        QaRedisPublisher redisPublisher,
                                        @Value("${aws.sqs.page-analysis-result-queue-url:}") String queueUrl) {
        super(sqsClient, objectMapper, PageAnalysisResultMessage.class, "qa-page-analysis-result");
        this.orchestrator = orchestrator;
        this.redisPublisher = redisPublisher;
        this.queueUrl = queueUrl;
    }

    @Override
    protected String queueUrl() {
        return queueUrl;
    }

    @Override
    protected void handle(PageAnalysisResultMessage msg) {
        String reportId = msg.getJobId();
        String status = msg.getStatus();

        relayProgress(reportId, msg);

        if (isPassed(status)) {
            orchestrator.onPageAnalysisDone(reportId,
                    msg.getBriefS3Url(), msg.getSummaryS3Url(), msg.getAnalysisS3Url());
        } else {
            orchestrator.onPipelineFailed(reportId, "PAGE_ANALYSIS_FAILED",
                    msg.getErrorMessage() != null ? msg.getErrorMessage() : "page analysis failed");
        }
    }

    private void relayProgress(String reportId, PageAnalysisResultMessage msg) {
        Map<String, Object> data = new HashMap<>();
        data.put("briefS3Url", msg.getBriefS3Url());
        data.put("summaryS3Url", msg.getSummaryS3Url());
        data.put("analysisS3Url", msg.getAnalysisS3Url());
        if (msg.getErrorMessage() != null) data.put("errorMessage", msg.getErrorMessage());

        QaEvent event = QaEvent.builder()
                .eventType(msg.getEventType() != null ? msg.getEventType() : "PAGE_ANALYSIS_DONE")
                .reportId(reportId)
                .message(isPassed(msg.getStatus()) ? "페이지 분석 완료" : "페이지 분석 실패")
                .data(data)
                .build();
        redisPublisher.publishReportPageDiscover(reportId, event);
    }

    private boolean isPassed(String status) {
        return "PASSED".equalsIgnoreCase(status) || "SUCCESS".equalsIgnoreCase(status);
    }
}
