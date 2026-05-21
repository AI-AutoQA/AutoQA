package com.autoqa.backend.infrastructure.redis;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.util.concurrent.TimeUnit;

/**
 * 사용자가 시나리오 생성 시 참고하라고 입력한 자연어 프롬프트를 Redis 에 저장한다.
 * AI 서버가 GET qa:user-prompt:{reportId} 로 직접 조회 (계약: docs/qa-user-prompt-contract.md).
 *
 * - 빈 / 공백 입력은 SET 자체를 하지 않으므로 AI 측은 null 한 가지만 체크하면 충분하다.
 * - TTL 24h (qa:pipeline / qa:scenarios 와 동일).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class QaUserPromptStore {

    private static final String KEY_PREFIX = "qa:user-prompt:";
    private static final long TTL_HOURS = 24;

    private final StringRedisTemplate stringRedisTemplate;

    public void save(String reportId, String userPrompt) {
        if (userPrompt == null || userPrompt.isBlank()) {
            return;
        }
        stringRedisTemplate.opsForValue()
                .set(KEY_PREFIX + reportId, userPrompt, TTL_HOURS, TimeUnit.HOURS);
        log.debug("User prompt saved: reportId={}, length={}", reportId, userPrompt.length());
    }

    public void delete(String reportId) {
        stringRedisTemplate.delete(KEY_PREFIX + reportId);
    }
}
