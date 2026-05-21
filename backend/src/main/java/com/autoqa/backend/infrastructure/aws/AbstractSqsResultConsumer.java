package com.autoqa.backend.infrastructure.aws;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import lombok.extern.slf4j.Slf4j;
import software.amazon.awssdk.services.sqs.SqsClient;
import software.amazon.awssdk.services.sqs.model.DeleteMessageRequest;
import software.amazon.awssdk.services.sqs.model.Message;
import software.amazon.awssdk.services.sqs.model.ReceiveMessageRequest;
import software.amazon.awssdk.services.sqs.model.ReceiveMessageResponse;

/**
 * 결과 큐 long-polling 컨슈머 베이스.
 * 서브클래스가 큐 URL 과 메시지 타입, 처리 로직만 제공하면 된다.
 */
@Slf4j
public abstract class AbstractSqsResultConsumer<T> {

    protected final SqsClient sqsClient;
    protected final ObjectMapper objectMapper;

    private final String threadName;
    private final Class<T> messageType;
    private volatile boolean running = true;
    private ExecutorService executor;

    protected AbstractSqsResultConsumer(SqsClient sqsClient,
                                        ObjectMapper objectMapper,
                                        Class<T> messageType,
                                        String threadName) {
        this.sqsClient = sqsClient;
        this.objectMapper = objectMapper;
        this.messageType = messageType;
        this.threadName = threadName;
    }

    /** 구독할 결과 큐 URL. 빈 값이면 폴링하지 않는다. */
    protected abstract String queueUrl();

    /** 메시지 처리. 성공해야 SQS DeleteMessage 호출됨. */
    protected abstract void handle(T message) throws Exception;

    /**
     * 폴링 스레드 수. 핸들러가 긴 작업을 동기로 수행하는 컨슈머는 늘려서 다른 메시지가 대기하지 않게.
     * 기본 1. 서브클래스가 오버라이드.
     */
    protected int pollThreads() {
        return 1;
    }

    /**
     * SQS 메시지 가시성 타임아웃 (초). 핸들러 처리 시간 + 안전 마진 보다 커야 중복 처리/visibility 만료를 막을 수 있다.
     * 기본 60초.
     */
    protected int visibilityTimeoutSec() {
        return 60;
    }

    @PostConstruct
    public void start() {
        String url = queueUrl();
        if (url == null || url.isBlank()) {
            log.warn("{}: queue URL not configured, skip start", threadName);
            return;
        }
        int poolSize = Math.max(1, pollThreads());
        java.util.concurrent.atomic.AtomicInteger idx = new java.util.concurrent.atomic.AtomicInteger(0);
        executor = Executors.newFixedThreadPool(poolSize, r -> {
            Thread t = new Thread(r, threadName + "-" + idx.getAndIncrement());
            t.setDaemon(true);
            return t;
        });
        for (int i = 0; i < poolSize; i++) {
            executor.submit(this::pollLoop);
        }
        log.info("{}: started, polling {} with {} thread(s), visibilityTimeout={}s",
                threadName, url, poolSize, visibilityTimeoutSec());
    }

    @PreDestroy
    public void stop() {
        running = false;
        if (executor != null) {
            executor.shutdown();
            try {
                if (!executor.awaitTermination(30, TimeUnit.SECONDS)) {
                    executor.shutdownNow();
                }
            } catch (InterruptedException e) {
                executor.shutdownNow();
                Thread.currentThread().interrupt();
            }
        }
        log.info("{}: stopped", threadName);
    }

    private void pollLoop() {
        String url = queueUrl();
        int visibility = visibilityTimeoutSec();
        while (running) {
            try {
                ReceiveMessageRequest req = ReceiveMessageRequest.builder()
                        .queueUrl(url)
                        .maxNumberOfMessages(1)
                        .waitTimeSeconds(20)
                        .visibilityTimeout(visibility)
                        .build();
                ReceiveMessageResponse resp = sqsClient.receiveMessage(req);
                List<Message> messages = resp.messages();
                if (messages.isEmpty()) continue;

                for (Message m : messages) {
                    processOne(url, m);
                }
            } catch (Exception e) {
                if (!running) break;
                log.error("{}: receive failed, retry in 5s: {}", threadName, e.getMessage());
                sleep(5000);
            }
        }
    }

    private void processOne(String url, Message m) {
        try {
            T payload = objectMapper.readValue(m.body(), messageType);
            handle(payload);
            sqsClient.deleteMessage(DeleteMessageRequest.builder()
                    .queueUrl(url)
                    .receiptHandle(m.receiptHandle())
                    .build());
        } catch (Exception e) {
            log.error("{}: handle failed (will be retried by SQS): {}", threadName, e.getMessage(), e);
        }
    }

    private void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }
}
