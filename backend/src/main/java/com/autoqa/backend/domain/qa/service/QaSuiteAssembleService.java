package com.autoqa.backend.domain.qa.service;

import com.autoqa.backend.infrastructure.aws.S3JsonClient;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * Redis 의 시나리오 데이터를 합쳐 S3 suite.json 으로 업로드.
 *
 * 입력 Redis 키:
 *   qa:scenarios:{reportId}:meta       — JSON 객체 (suiteId/title/.../scenario_count)
 *   qa:scenarios:{reportId}:scenarios  — JSON 배열 (시나리오 본체)
 *
 * 출력 (S3 suite.json):
 *   meta 에서 워커 전용 필드 (job_id, model_used, fallback, scenario_count) 제거 후
 *   끝에 "scenarios" 키로 scenarios 배열 합치기.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaSuiteAssembleService {

    private static final String META_KEY_FORMAT = "qa:scenarios:%s:meta";
    private static final String SCENARIOS_KEY_FORMAT = "qa:scenarios:%s:scenarios";

    /** S3 업로드 시 meta 에서 제거할 워커 전용 필드. */
    private static final List<String> WORKER_ONLY_META_FIELDS = List.of(
            "job_id", "model_used", "fallback", "scenario_count"
    );

    private final StringRedisTemplate stringRedisTemplate;
    private final S3JsonClient s3JsonClient;
    private final ObjectMapper objectMapper;

    /**
     * Redis 의 meta + scenarios 를 합쳐 suiteS3Url 에 PUT.
     * 업로드 성공 시 Redis 두 키 (meta, scenarios) 를 DEL 한다.
     * 업로드 실패 시 Redis 는 그대로 두어 재시도 가능.
     */
    public void assembleAndUpload(String reportId, String suiteS3Url) {
        ObjectNode meta = readMeta(reportId);
        ArrayNode scenarios = readScenarios(reportId);

        WORKER_ONLY_META_FIELDS.forEach(meta::remove);
        meta.set("scenarios", scenarios);

        s3JsonClient.uploadJson(suiteS3Url, meta);

        Long deleted = stringRedisTemplate.delete(List.of(
                String.format(META_KEY_FORMAT, reportId),
                String.format(SCENARIOS_KEY_FORMAT, reportId)
        ));

        log.info("Suite assembled and uploaded: reportId={}, scenarioCount={}, redisKeysDeleted={}, url={}",
                reportId, scenarios.size(), deleted, suiteS3Url);
    }

    private ObjectNode readMeta(String reportId) {
        String key = String.format(META_KEY_FORMAT, reportId);
        String json = stringRedisTemplate.opsForValue().get(key);
        if (json == null) {
            throw new EntityNotFoundException(
                    "Meta not found in Redis: reportId=" + reportId
                            + ". AI 워커 시나리오 생성이 완료되지 않았습니다.");
        }
        try {
            JsonNode parsed = objectMapper.readTree(json);
            if (!(parsed instanceof ObjectNode obj)) {
                throw new IllegalStateException("Meta JSON is not an object: " + key);
            }
            return obj;
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new RuntimeException("Failed to parse meta JSON: " + e.getMessage(), e);
        }
    }

    private ArrayNode readScenarios(String reportId) {
        String key = String.format(SCENARIOS_KEY_FORMAT, reportId);
        String json = stringRedisTemplate.opsForValue().get(key);
        if (json == null) {
            throw new EntityNotFoundException(
                    "Scenarios not found in Redis: reportId=" + reportId);
        }
        try {
            JsonNode parsed = objectMapper.readTree(json);
            if (!(parsed instanceof ArrayNode arr)) {
                throw new IllegalStateException("Scenarios JSON is not an array: " + key);
            }
            return arr;
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new RuntimeException("Failed to parse scenarios JSON: " + e.getMessage(), e);
        }
    }
}
