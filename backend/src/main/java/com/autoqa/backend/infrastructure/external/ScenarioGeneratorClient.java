package com.autoqa.backend.infrastructure.external;

import com.autoqa.backend.infrastructure.external.dto.ScenarioGeneratorRequest;
import com.autoqa.backend.infrastructure.external.dto.ScenarioGeneratorResponse;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestTemplate;

/**
 * 외부 시나리오 생성 서버 HTTP 클라이언트.
 * qa.scenario-generator.url 미설정 시 mock 응답 반환 (dev fallback).
 */
@Slf4j
@Component
public class ScenarioGeneratorClient {

    private final RestTemplate restTemplate;

    @Value("${qa.scenario-generator.url:}")
    private String generatorUrl;

    @Autowired
    public ScenarioGeneratorClient(@Qualifier("scenarioRestTemplate") RestTemplate restTemplate) {
        this.restTemplate = restTemplate;
    }

    public ScenarioGeneratorResponse analyze(String s3Url, String jobId) {
        if (!StringUtils.hasText(generatorUrl)) {
            log.warn("qa.scenario-generator.url not configured. Using mock response for jobId={}", jobId);
            return buildMockResponse(jobId);
        }

        String url = generatorUrl + "/api/qa/analyze";
        ScenarioGeneratorRequest req = ScenarioGeneratorRequest.builder()
                .s3Url(s3Url)
                .jobId(jobId)
                .build();

        log.info("Calling scenario generator: url={}, jobId={}", url, jobId);

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        HttpEntity<ScenarioGeneratorRequest> entity = new HttpEntity<>(req, headers);

        ResponseEntity<ScenarioGeneratorResponse> resp = restTemplate.postForEntity(
                url, entity, ScenarioGeneratorResponse.class);

        ScenarioGeneratorResponse body = resp.getBody();
        log.info("Scenario generator response: status={}, jobId={}", body != null ? body.getStatus() : "null", jobId);
        return body;
    }

    private ScenarioGeneratorResponse buildMockResponse(String jobId) {
        ScenarioGeneratorResponse mock = new ScenarioGeneratorResponse();
        mock.setStatus("completed");
        mock.setJobId(jobId);
        mock.setRedisKey("qa:" + jobId);
        mock.setModelUsed("mock");
        mock.setFallback(true);
        return mock;
    }
}
