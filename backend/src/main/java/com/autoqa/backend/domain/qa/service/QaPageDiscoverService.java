package com.autoqa.backend.domain.qa.service;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.PageDiscoverMessage;
import com.autoqa.backend.domain.qa.dto.response.PageDiscoverResponse;
import com.autoqa.backend.domain.qa.enums.DiscoverStatus;
import com.autoqa.backend.infrastructure.aws.QaSqsPublisher;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 페이지 탐색 서비스.
 * UUID를 생성하여 Redis에 파이프라인 상태 저장 후 SQS에 PAGE_DISCOVER 발행.
 * 실제 BFS 탐색은 외부 서버가 수행하며, 완료 시 QaRedisSubscriber가 Redis 상태 갱신.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaPageDiscoverService {

    private final QaRedisStateService redisStateService;
    private final QaSqsPublisher sqsPublisher;
    private final QaRedisPublisher redisPublisher;

    public PageDiscoverResponse discover(String targetUrl) {
        String reportId = UUID.randomUUID().toString();
        LocalDateTime now = LocalDateTime.now();

        QaPipelineState state = QaPipelineState.builder()
                .reportId(reportId)
                .targetUrl(targetUrl)
                .createdAt(now)
                .build();
        redisStateService.save(state);

        publishEvent(reportId, "PAGE_DISCOVER_STARTED", reportId, "페이지 탐색 요청 시작",
                Map.of("targetUrl", targetUrl));

        PageDiscoverMessage msg = PageDiscoverMessage.builder()
                .reportId(reportId)
                .targetUrl(targetUrl)
                .build();
        sqsPublisher.publishPageDiscover(msg);
        log.info("PAGE_DISCOVER published to SQS: reportId={}, targetUrl={}", reportId, targetUrl);

        return PageDiscoverResponse.builder()
                .reportId(reportId)
                .targetUrl(targetUrl)
                .discoverStatus(DiscoverStatus.RUNNING)
                .discoveredPageCount(0)
                .pages(List.of())
                .createdAt(now)
                .build();
    }

    private void publishEvent(String reportId, String eventType, String reportIdData,
                              String message, Object data) {
        QaEvent event = QaEvent.builder()
                .eventType(eventType)
                .reportId(reportIdData)
                .message(message)
                .data(data)
                .build();
        redisPublisher.publishReportPageDiscover(reportId, event);
    }
}
