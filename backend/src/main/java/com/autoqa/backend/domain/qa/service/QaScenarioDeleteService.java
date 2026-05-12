package com.autoqa.backend.domain.qa.service;

import com.autoqa.backend.domain.qa.dto.response.ScenarioDeleteResponse;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.connection.RedisStringCommands.SetOption;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.types.Expiration;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;

/**
 * AI 워커가 채워둔 Redis 시나리오 데이터에서 1건을 제거.
 *
 * 키:
 *   qa:scenarios:{reportId}:scenarios — JSON 배열 (시나리오 본체)
 *   qa:scenarios:{reportId}:meta      — JSON 객체 (suiteId/title/.../scenario_count)
 *
 * - scenarios 배열에서 scenarioId 일치 항목 제거 → SET KEEPTTL
 * - meta.scenario_count 갱신 → SET KEEPTTL
 * - /execute 호출 시점에 meta + scenarios 합쳐서 S3 에 업로드 (별도 서비스 책임)
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaScenarioDeleteService {

    private static final String SCENARIOS_KEY_FORMAT = "qa:scenarios:%s:scenarios";
    private static final String META_KEY_FORMAT = "qa:scenarios:%s:meta";

    private final StringRedisTemplate stringRedisTemplate;
    private final ObjectMapper objectMapper;
    private final GmsDescriptionService gmsDescriptionService;

    public ScenarioDeleteResponse deleteScenario(String reportId, String scenarioId) {
        String scenariosKey = String.format(SCENARIOS_KEY_FORMAT, reportId);
        String metaKey = String.format(META_KEY_FORMAT, reportId);

        String scenariosJson = stringRedisTemplate.opsForValue().get(scenariosKey);
        if (scenariosJson == null) {
            throw new EntityNotFoundException(
                    "Scenarios not found in Redis: reportId=" + reportId);
        }

        ArrayNode scenarios = parseAsArray(scenariosJson);

        boolean removed = false;
        for (int i = 0; i < scenarios.size(); i++) {
            String sid = scenarios.get(i).path("scenarioId").asText("");
            if (scenarioId.equals(sid)) {
                scenarios.remove(i);
                removed = true;
                break;
            }
        }
        if (!removed) {
            throw new EntityNotFoundException(
                    "Scenario not found: reportId=" + reportId + ", scenarioId=" + scenarioId);
        }

        try {
            setKeepTtl(scenariosKey, objectMapper.writeValueAsString(scenarios));
        } catch (Exception e) {
            throw new RuntimeException("Failed to write scenarios JSON: " + e.getMessage(), e);
        }

        updateMetaCount(metaKey, scenarios.size());

        // GMS description 캐시에서 같은 scenarioId 제거 (캐시 없으면 no-op)
        try {
            gmsDescriptionService.removeFromCache(reportId, scenarioId);
        } catch (Exception e) {
            log.warn("Failed to remove GMS description cache entry: reportId={}, scenarioId={}, reason={}",
                    reportId, scenarioId, e.getMessage());
        }

        log.info("Scenario deleted: reportId={}, scenarioId={}, remaining={}",
                reportId, scenarioId, scenarios.size());

        return ScenarioDeleteResponse.builder()
                .scenarioId(scenarioId)
                .status("DELETED")
                .remainingCount(scenarios.size())
                .build();
    }

    private ArrayNode parseAsArray(String json) {
        try {
            JsonNode parsed = objectMapper.readTree(json);
            if (!(parsed instanceof ArrayNode arr)) {
                throw new IllegalStateException("Scenarios JSON is not an array");
            }
            return arr;
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new RuntimeException("Failed to parse scenarios JSON: " + e.getMessage(), e);
        }
    }

    private void updateMetaCount(String metaKey, int newCount) {
        String metaJson = stringRedisTemplate.opsForValue().get(metaKey);
        if (metaJson == null) {
            log.warn("Meta key missing, skip count update: key={}", metaKey);
            return;
        }
        try {
            JsonNode parsed = objectMapper.readTree(metaJson);
            if (parsed instanceof ObjectNode metaObj) {
                metaObj.put("scenario_count", newCount);
                setKeepTtl(metaKey, objectMapper.writeValueAsString(metaObj));
            } else {
                log.warn("Meta JSON is not an object, skip count update: key={}", metaKey);
            }
        } catch (Exception e) {
            // 메타 갱신 실패는 삭제 성공을 막지 않음 — 로그만 남기고 통과
            log.warn("Failed to update meta.scenario_count: key={}, msg={}", metaKey, e.getMessage());
        }
    }

    /** Redis SET ... KEEPTTL — 기존 TTL 유지하며 값만 갱신. */
    private void setKeepTtl(String key, String value) {
        stringRedisTemplate.execute((RedisCallback<Boolean>) conn ->
                conn.stringCommands().set(
                        key.getBytes(StandardCharsets.UTF_8),
                        value.getBytes(StandardCharsets.UTF_8),
                        Expiration.keepTtl(),
                        SetOption.upsert()
                )
        );
    }
}
