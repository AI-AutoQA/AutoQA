package com.autoqa.backend.domain.qa.service;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.PageDiscoverMessage;
import com.autoqa.backend.domain.qa.dto.response.PageDiscoverResponse;
import com.autoqa.backend.infrastructure.aws.QaSqsPublisher;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 페이지 탐색 서비스.
 * UUID 생성 후 Redis에 파이프라인 상태 저장 → SQS PAGE_DISCOVER 발행.
 * 외부 페이지 탐색 서버가 BFS 수행 후 PAGE_DISCOVER_DONE 이벤트로 결과 전달.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaPageDiscoverService {

    private final QaRedisStateService redisStateService;
    private final QaSqsPublisher sqsPublisher;
    private final QaRedisPublisher redisPublisher;

    public PageDiscoverResponse discover(String pageUrl) {
        String reportId = UUID.randomUUID().toString();
        LocalDateTime now = LocalDateTime.now();

        QaPipelineState state = QaPipelineState.builder()
                .reportId(reportId)
                .pageUrl(pageUrl)
                .status("PAGE_DISCOVERING")
                .createdAt(now)
                .build();
        redisStateService.save(state);

        publishEvent(reportId, "PAGE_DISCOVER_STARTED", "페이지 탐색 요청 시작",
                Map.of("pageUrl", pageUrl));

        PageDiscoverMessage msg = PageDiscoverMessage.builder()
                .reportId(reportId)
                .pageUrl(pageUrl)
                .build();
        sqsPublisher.publishPageDiscover(msg);
        log.info("PAGE_DISCOVER published to SQS: reportId={}, pageUrl={}", reportId, pageUrl);

        return PageDiscoverResponse.builder()
                .reportId(reportId)
                .pageUrl(pageUrl)
                .status("RUNNING")
                .discoveredPageCount(0)
                .pages(List.of())
                .createdAt(now)
                .build();
    }

    private void publishEvent(String reportId, String eventType, String message, Object data) {
        QaEvent event = QaEvent.builder()
                .eventType(eventType)
                .reportId(reportId)
                .message(message)
                .data(data)
                .build();
        redisPublisher.publishReportPageDiscover(reportId, event);
    }
}
