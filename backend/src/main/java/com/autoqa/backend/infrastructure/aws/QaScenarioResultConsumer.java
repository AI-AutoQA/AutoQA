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

    /**
     * 시나리오 결과 처리는 동기적으로 GMS 자연어 가공(60~90초)까지 수행한 후 deleteMessage 된다.
     * 한 메시지가 풀의 한 스레드를 그 시간 동안 점유하므로, 동시 사용자 대응을 위해 풀 크기 3.
     */
    @Override
    protected int pollThreads() {
        return 3;
    }

    /**
     * 동기 처리 시간 (검증 + GMS 가공) 의 안전 마진. GMS 평균 90초, 시나리오 많은 케이스 (~200건) 180초까지 잡고
     * 마진 포함 300초로 둠.
     */
    @Override
    protected int visibilityTimeoutSec() {
        return 300;
    }

    @Override
    protected void handle(ScenarioResultMessage msg) {
        String reportId = msg.getJobId();

        if (isSuccess(msg.getStatus())) {
            // 성공 시 SCENARIO_GENERATE_DONE 은 orchestrator 가 검증 + GMS 가공 + READY_TO_EXECUTE 전이까지
            // 끝낸 직후 발행한다 (프론트가 그 신호로 검토 페이지 진입 → /scenarios-preview 응답이 항상 description
            // 포함된 상태로 들어오게 하기 위함). 여기서 즉시 발행하면 GMS 가공 완료 전 검토 페이지 진입 race 발생.
            orchestrator.onScenarioGenerateDone(reportId, msg.getResultS3Url());
        } else {
            // 실패는 즉시 알림 (검증 시점 race 무관)
            publishFailed(reportId, msg);
            String reason = (msg.getError() != null && msg.getError().getMessage() != null)
                    ? msg.getError().getMessage()
                    : "scenario generate failed";
            orchestrator.onPipelineFailed(reportId, "SCENARIO_GENERATE_FAILED", reason);
        }
    }

    private void publishFailed(String reportId, ScenarioResultMessage msg) {
        Map<String, Object> data = new HashMap<>();
        if (msg.getResultS3Url() != null) data.put("resultS3Url", msg.getResultS3Url());
        if (msg.getSuiteId() != null)     data.put("suiteId", msg.getSuiteId());
        if (msg.getScenarioCount() != null) data.put("scenarioCount", msg.getScenarioCount());
        if (msg.getError() != null) {
            data.put("errorCode", msg.getError().getCode());
            data.put("errorMessage", msg.getError().getMessage());
        }
        QaEvent event = QaEvent.builder()
                .eventType("SCENARIO_GENERATE_FAILED")
                .reportId(reportId)
                .message("시나리오 생성 실패")
                .data(data)
                .build();
        redisPublisher.publishReportScenarioGenerate(reportId, event);
    }

    /** 스펙 §7-2: status="success" 면 성공. */
    private boolean isSuccess(String status) {
        return "success".equalsIgnoreCase(status);
    }
}
