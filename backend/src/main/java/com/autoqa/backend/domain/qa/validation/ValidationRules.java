package com.autoqa.backend.domain.qa.validation;

import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.Set;

import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.annotation.PostConstruct;
import lombok.Getter;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Suite 검증 규칙 (step type / matcher / signal / capture kind / capability) 로더.
 * <p>
 * playwright/config 의 JSON 4종 + capability registry 를 백엔드 resources/qa-validation 에
 * 미러링한 파일을 부팅 시 1회 로드해 메모리에 보유.
 * <p>
 * Playwright 측 단일 진실 공급원과의 동기화는 운영자가 두 디렉토리에 동일 변경을 적용해 유지.
 */
@Slf4j
@Component
@Getter
@RequiredArgsConstructor
public class ValidationRules {

    private final ObjectMapper objectMapper;

    private JsonNode stepContract;
    private JsonNode matcherRegistry;
    private JsonNode signalRegistry;
    private JsonNode captureKinds;
    private JsonNode capabilityRegistry;

    private Set<String> supportedStepTypes;
    private Set<String> supportedMatchers;
    private Set<String> supportedSignals;
    private Set<String> supportedCaptureKinds;
    private Set<String> supportedCapabilities;

    @PostConstruct
    public void load() {
        stepContract       = readJson("qa-validation/qa-step-contract.json");
        matcherRegistry    = readJson("qa-validation/qa-matcher-registry.json");
        signalRegistry     = readJson("qa-validation/qa-signal-registry.json");
        captureKinds       = readJson("qa-validation/qa-capture-kinds.json");
        capabilityRegistry = readJson("qa-validation/qa-capability-registry.json");

        supportedStepTypes    = fieldNames(stepContract.path("stepTypes"));
        supportedMatchers     = fieldNames(matcherRegistry.path("matchers"));
        supportedSignals      = fieldNames(signalRegistry.path("signals"));
        supportedCaptureKinds = fieldNames(captureKinds.path("captureKinds"));
        supportedCapabilities = fieldNames(capabilityRegistry.path("capabilities"));

        log.info("ValidationRules loaded: stepTypes={}, matchers={}, signals={}, captureKinds={}, capabilities={}",
                supportedStepTypes.size(), supportedMatchers.size(), supportedSignals.size(),
                supportedCaptureKinds.size(), supportedCapabilities.size());
    }

    public JsonNode stepContract(String stepType) {
        return stepContract.path("stepTypes").path(stepType);
    }

    public JsonNode matcher(String name) {
        return matcherRegistry.path("matchers").path(name);
    }

    public JsonNode capability(String name) {
        return capabilityRegistry.path("capabilities").path(name);
    }

    private JsonNode readJson(String classpath) {
        try (InputStream in = new ClassPathResource(classpath).getInputStream()) {
            return objectMapper.readTree(in);
        } catch (IOException e) {
            throw new IllegalStateException("Failed to load validation resource: " + classpath, e);
        }
    }

    private static Set<String> fieldNames(JsonNode node) {
        java.util.Set<String> out = new java.util.LinkedHashSet<>();
        node.fieldNames().forEachRemaining(out::add);
        return Collections.unmodifiableSet(out);
    }
}
