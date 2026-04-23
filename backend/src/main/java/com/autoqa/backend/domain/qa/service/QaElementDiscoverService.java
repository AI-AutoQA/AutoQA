package com.autoqa.backend.domain.qa.service;

import java.util.List;
import java.util.Map;

import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.event.QaEvent;
import com.autoqa.backend.domain.qa.dto.message.PageElementDiscoverMessage;
import com.autoqa.backend.domain.qa.dto.response.ElementDiscoverResponse;
import com.autoqa.backend.domain.qa.enums.ElementDiscoverStatus;
import com.autoqa.backend.infrastructure.aws.QaSqsPublisher;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisPublisher;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 요소 탐색 서비스.
 * Redis 파이프라인 상태에서 페이지 목록을 읽어 SQS에 PAGE_ELEMENT_DISCOVER 발행.
 * DB 조회 없음 — 페이지 목록은 PAGE_DISCOVER_DONE 이벤트 수신 시 Redis에 저장된 것을 사용.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaElementDiscoverService {

    private final QaRedisStateService redisStateService;
    private final QaSqsPublisher sqsPublisher;
    private final QaRedisPublisher redisPublisher;

    public ElementDiscoverResponse requestElementDiscover(String reportId) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);

        List<QaPipelineState.PageInfo> pages = state.getPages();
        if (pages == null || pages.isEmpty()) {
            throw new IllegalArgumentException(
                    "No pages found for reportId=" + reportId + ". Wait for page discover to complete.");
        }

        publishEvent(reportId, "PAGE_ELEMENT_DISCOVER_STARTED", reportId, "요소 탐색 시작",
                Map.of("requestedPageCount", pages.size()));

        int published = 0;
        for (int i = 0; i < pages.size(); i++) {
            QaPipelineState.PageInfo page = pages.get(i);
            PageElementDiscoverMessage msg = PageElementDiscoverMessage.builder()
                    .reportId(reportId)
                    .pageIndex(i)
                    .pageUrl(page.getPageUrl())
                    .build();
            try {
                sqsPublisher.publishElementDiscover(msg);
                published++;
                publishEvent(reportId, "PAGE_ANALYSIS_STARTED", reportId,
                        "페이지 분석 요청: " + page.getPageUrl(),
                        Map.of("pageIndex", i, "pageUrl", page.getPageUrl()));
            } catch (Exception e) {
                log.error("Failed to publish PAGE_ELEMENT_DISCOVER for pageIndex={}: {}", i, e.getMessage());
            }
        }

        log.info("PAGE_ELEMENT_DISCOVER published {}/{} pages for reportId={}", published, pages.size(), reportId);

        return ElementDiscoverResponse.builder()
                .reportId(reportId)
                .elementDiscoverStatus(ElementDiscoverStatus.RUNNING)
                .requestedPageCount(pages.size())
                .completedPageCount(0)
                .failedPageCount(0)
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
        redisPublisher.publishReportElementDiscover(reportId, event);
    }
}
