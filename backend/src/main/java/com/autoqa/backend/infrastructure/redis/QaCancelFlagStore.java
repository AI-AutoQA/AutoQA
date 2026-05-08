package com.autoqa.backend.infrastructure.redis;

import lombok.RequiredArgsConstructor;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.util.concurrent.TimeUnit;

/**
 * QA 파이프라인 취소 플래그.
 * 사용자가 /api/qa/cancel 호출 시 SET. 결과 큐 핸들러가 발견하면 다음 단계로 전이하지 않고
 * CANCELLED 상태로 마감한다 (in-flight 외부 워커 작업은 자연 종료).
 *
 * 키: qa:cancel:{reportId}
 * TTL: 24h
 */
@Component
@RequiredArgsConstructor
public class QaCancelFlagStore {

    private static final String KEY_PREFIX = "qa:cancel:";
    private static final long TTL_HOURS = 24;

    private final StringRedisTemplate redisTemplate;

    public void set(String reportId) {
        redisTemplate.opsForValue().set(KEY_PREFIX + reportId, "1", TTL_HOURS, TimeUnit.HOURS);
    }

    public boolean isCancelled(String reportId) {
        return Boolean.TRUE.equals(redisTemplate.hasKey(KEY_PREFIX + reportId));
    }

    public void clear(String reportId) {
        redisTemplate.delete(KEY_PREFIX + reportId);
    }
}
