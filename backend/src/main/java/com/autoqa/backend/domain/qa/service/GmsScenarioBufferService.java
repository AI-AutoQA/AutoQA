package com.autoqa.backend.domain.qa.service;

import com.autoqa.backend.infrastructure.aws.S3JsonClient;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * GMS 로 만든 사용자 시나리오를 Redis 에 버퍼링.
 *
 * 키:
 *   qa:gms-buffer:{reportId}  — Redis List, scenario JSON 문자열 (RPUSH)
 *   qa:gms-meta:{reportId}    — Redis Hash, sitePrefix + 카테고리별 max index 캐시
 *
 * 흐름:
 *   - append: 첫 호출 시 S3 suite 다운로드해서 메타 캐시, 이후엔 캐시만 사용
 *   - flush:  S3 suite 재다운로드 → buffer 전체 append → 업로드 → 버퍼/메타 DEL
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class GmsScenarioBufferService {

    private static final String BUFFER_KEY_PREFIX = "qa:gms-buffer:";
    private static final String META_KEY_PREFIX = "qa:gms-meta:";

    /** scenarioId 패턴: {SITE}-{CAT_CODE}-{NNN} (카테고리 코드는 E2E 처럼 숫자 포함 가능) */
    private static final Pattern SCENARIO_ID_PATTERN =
            Pattern.compile("^([A-Z0-9]+)-([A-Z0-9]+)-(\\d{3,})$");

    private final QaRedisStateService redisStateService;
    private final StringRedisTemplate stringRedisTemplate;
    private final S3JsonClient s3JsonClient;
    private final ObjectMapper objectMapper;

    /**
     * 시나리오를 버퍼에 push 하고, 부여된 scenarioId 를 반환한다.
     * scenarioJson 에 scenarioId 가 없으면 메타에서 다음 인덱스를 가져와 부여 후 주입한다.
     */
    public String appendScenario(String reportId, String categoryCode, ObjectNode scenarioJson) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);
        ensureMetaCached(reportId, state);

        String sitePrefix = readMeta(reportId, "sitePrefix");
        if (sitePrefix == null || sitePrefix.isBlank()) {
            sitePrefix = "USER";
        }

        int nextIndex = bumpCategoryIndex(reportId, categoryCode);
        String scenarioId = String.format("%s-%s-%03d", sitePrefix, categoryCode, nextIndex);
        scenarioJson.put("scenarioId", scenarioId);

        String json;
        try {
            json = objectMapper.writeValueAsString(scenarioJson);
        } catch (Exception e) {
            throw new RuntimeException("Failed to serialize scenario JSON", e);
        }
        stringRedisTemplate.opsForList().rightPush(BUFFER_KEY_PREFIX + reportId, json);

        log.info("GMS scenario buffered: reportId={}, scenarioId={}", reportId, scenarioId);
        return scenarioId;
    }

    /**
     * QaExecuteService 에서 호출. S3 suite 를 다시 받아서 buffer 의 모든 시나리오를
     * suite.scenarios 끝에 append 후 업로드. 이후 버퍼/메타 삭제.
     * 버퍼가 비어 있으면 no-op.
     */
    public void flushToS3(String reportId, String suiteS3Url) {
        String bufferKey = BUFFER_KEY_PREFIX + reportId;
        Long size = stringRedisTemplate.opsForList().size(bufferKey);
        if (size == null || size == 0) {
            log.debug("GMS buffer empty, skip flush: reportId={}", reportId);
            return;
        }

        List<String> bufferJsons = stringRedisTemplate.opsForList().range(bufferKey, 0, -1);
        if (bufferJsons == null || bufferJsons.isEmpty()) {
            return;
        }

        JsonNode suite = s3JsonClient.downloadJson(suiteS3Url);
        if (!(suite instanceof ObjectNode suiteObj)) {
            throw new IllegalStateException("Suite root is not a JSON object: " + suiteS3Url);
        }
        ArrayNode scenarios = suiteObj.withArray("scenarios");

        int appended = 0;
        for (String json : bufferJsons) {
            try {
                JsonNode item = objectMapper.readTree(json);
                scenarios.add(item);
                appended++;
            } catch (Exception e) {
                log.error("Skip malformed buffer item: reportId={}, raw={}", reportId, json, e);
            }
        }

        s3JsonClient.uploadJson(suiteS3Url, suiteObj);
        stringRedisTemplate.delete(bufferKey);
        stringRedisTemplate.delete(META_KEY_PREFIX + reportId);

        log.info("GMS buffer flushed to S3: reportId={}, appended={}, suiteUrl={}",
                reportId, appended, suiteS3Url);
    }

    // ─── 메타 캐시 ─────────────────────────────────────────

    private void ensureMetaCached(String reportId, QaPipelineState state) {
        String metaKey = META_KEY_PREFIX + reportId;
        Boolean exists = stringRedisTemplate.hasKey(metaKey);
        if (Boolean.TRUE.equals(exists)) {
            return;
        }

        String suiteS3Url = state.getSuiteS3Url();
        if (suiteS3Url == null || suiteS3Url.isBlank()) {
            throw new EntityNotFoundException(
                    "Suite S3 URL not set for reportId=" + reportId
                            + ". AI 워커 시나리오 생성이 완료되지 않았습니다.");
        }

        JsonNode suite = s3JsonClient.downloadJson(suiteS3Url);
        Map<String, String> meta = new HashMap<>();
        meta.put("sitePrefix", deriveSitePrefix(suite));

        if (suite.has("scenarios") && suite.get("scenarios").isArray()) {
            for (JsonNode s : suite.get("scenarios")) {
                String sid = s.path("scenarioId").asText("");
                Matcher m = SCENARIO_ID_PATTERN.matcher(sid);
                if (m.matches()) {
                    String cat = m.group(2);
                    int idx = Integer.parseInt(m.group(3));
                    String key = "max:" + cat;
                    int prev = meta.containsKey(key) ? Integer.parseInt(meta.get(key)) : 0;
                    if (idx > prev) {
                        meta.put(key, String.valueOf(idx));
                    }
                }
            }
        }

        stringRedisTemplate.opsForHash().putAll(metaKey, meta);
        log.info("GMS meta cached: reportId={}, sitePrefix={}, entries={}",
                reportId, meta.get("sitePrefix"), meta.size());
    }

    private String deriveSitePrefix(JsonNode suite) {
        String siteName = suite.path("analysisContext").path("siteName").asText("");
        if (!siteName.isBlank()) {
            return siteName.toUpperCase().replaceAll("[^A-Z0-9]", "");
        }
        String suiteId = suite.path("suiteId").asText("");
        if (!suiteId.isBlank()) {
            int dash = suiteId.indexOf('-');
            return (dash > 0 ? suiteId.substring(0, dash) : suiteId).toUpperCase();
        }
        return "USER";
    }

    private int bumpCategoryIndex(String reportId, String categoryCode) {
        String metaKey = META_KEY_PREFIX + reportId;
        String field = "max:" + categoryCode;
        Long newValue = stringRedisTemplate.opsForHash().increment(metaKey, field, 1L);
        return newValue != null ? newValue.intValue() : 1;
    }

    private String readMeta(String reportId, String field) {
        Object v = stringRedisTemplate.opsForHash().get(META_KEY_PREFIX + reportId, field);
        return v != null ? v.toString() : null;
    }
}
