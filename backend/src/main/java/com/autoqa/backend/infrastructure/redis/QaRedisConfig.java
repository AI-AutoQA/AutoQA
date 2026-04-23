package com.autoqa.backend.infrastructure.redis;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.listener.PatternTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;

/**
 * QA 파이프라인 전용 Redis Pub/Sub 구독 컨테이너.
 * 기존 RedisConfig/RedisMessageListenerContainer(autoqa:progress:*)와 독립 운영.
 */
@Configuration
public class QaRedisConfig {

    @Bean(name = "qaRedisMessageListenerContainer")
    public RedisMessageListenerContainer qaRedisMessageListenerContainer(
            RedisConnectionFactory factory,
            QaRedisSubscriber qaRedisSubscriber) {
        RedisMessageListenerContainer container = new RedisMessageListenerContainer();
        container.setConnectionFactory(factory);
        // qa:* 패턴 구독 (요소 탐색 서버, 시나리오 생성 서버, Node 실행 서버 이벤트)
        container.addMessageListener(qaRedisSubscriber, new PatternTopic("qa:*"));
        return container;
    }
}
