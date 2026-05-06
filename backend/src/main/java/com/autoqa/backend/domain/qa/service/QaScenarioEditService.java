package com.autoqa.backend.domain.qa.service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import com.autoqa.backend.domain.qa.dto.request.ScenarioPreviewCreateRequest;
import com.autoqa.backend.domain.qa.dto.request.ScenarioPreviewUpdateRequest;
import com.autoqa.backend.domain.qa.dto.response.ScenarioPreviewResponse;
import com.autoqa.backend.infrastructure.external.dto.QaRedisScenarioData;
import com.autoqa.backend.infrastructure.redis.QaPipelineState;
import com.autoqa.backend.infrastructure.redis.QaRedisStateService;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * 시나리오 검토 단계에서 Redis qa:scenarios:{reportId} 데이터를 직접 편집한다.
 * 시나리오 결과 큐 컨슈머가 S3 의 qa-suite.json 을 다운로드해 이 키에 캐시했다고 가정.
 * Execute 호출 시 편집된 Redis 데이터를 그대로 사용하거나, 워커가 다시 S3 본문을 읽도록
 * 변경 내용을 S3 에 다시 올려도 된다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class QaScenarioEditService {

    private static final String SCENARIO_KEY_PREFIX = "qa:scenarios:";

    private final QaRedisStateService redisStateService;
    private final StringRedisTemplate stringRedisTemplate;
    private final ObjectMapper objectMapper;

    public ScenarioPreviewResponse listScenarios(String reportId) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);
        QaRedisScenarioData data = readScenarioData(reportId);
        return toResponse(reportId, state, data);
    }

    public ScenarioPreviewResponse addScenario(String reportId, ScenarioPreviewCreateRequest req) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);
        QaRedisScenarioData data = readScenarioData(reportId);

        int nextIndex = data.getScenarios().stream()
                .mapToInt(QaRedisScenarioData.ScenarioItem::getScenarioIndex)
                .max()
                .orElse(-1) + 1;

        QaRedisScenarioData.ScenarioItem item = new QaRedisScenarioData.ScenarioItem();
        item.setPageIndex(req.getPageIndex());
        item.setScenarioIndex(nextIndex);
        item.setName(req.getName());
        item.setSteps(req.getSteps() != null ? req.getSteps() : new ArrayList<>());

        data.getScenarios().add(item);
        data.setScenarioCount(data.getScenarios().size());
        writeScenarioData(reportId, data);

        log.info("Scenario added: reportId={}, scenarioIndex={}", reportId, nextIndex);
        return toResponse(reportId, state, data);
    }

    public int addReportScenario(String reportId, String scenarioName,
                                 List<Map<String, Object>> steps) {
        redisStateService.getOrThrow(reportId);
        QaRedisScenarioData data = readScenarioData(reportId);

        int nextIndex = data.getScenarios().stream()
                .mapToInt(QaRedisScenarioData.ScenarioItem::getScenarioIndex)
                .max()
                .orElse(-1) + 1;

        List<Map<String, Object>> safeSteps = steps != null ? steps : new ArrayList<>();

        QaRedisScenarioData.ScenarioItem item = new QaRedisScenarioData.ScenarioItem();
        item.setPageIndex(0);
        item.setScenarioIndex(nextIndex);
        item.setName(scenarioName);
        item.setSteps(safeSteps);

        data.getScenarios().add(item);
        data.setScenarioCount(data.getScenarios().size());
        writeScenarioData(reportId, data);

        log.info("Report scenario added: reportId={}, scenarioIndex={}, stepCount={}",
                reportId, nextIndex, safeSteps.size());
        return nextIndex;
    }

    public ScenarioPreviewResponse updateScenario(String reportId, int scenarioIndex,
                                                  ScenarioPreviewUpdateRequest req) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);
        QaRedisScenarioData data = readScenarioData(reportId);

        QaRedisScenarioData.ScenarioItem target = findByIndex(data, scenarioIndex);
        if (req.getName() != null) {
            target.setName(req.getName());
        }
        if (req.getSteps() != null) {
            target.setSteps(req.getSteps());
        }
        writeScenarioData(reportId, data);

        log.info("Scenario updated: reportId={}, scenarioIndex={}", reportId, scenarioIndex);
        return toResponse(reportId, state, data);
    }

    public ScenarioPreviewResponse deleteScenario(String reportId, int scenarioIndex) {
        QaPipelineState state = redisStateService.getOrThrow(reportId);
        QaRedisScenarioData data = readScenarioData(reportId);

        boolean removed = data.getScenarios()
                .removeIf(s -> s.getScenarioIndex() == scenarioIndex);
        if (!removed) {
            throw new EntityNotFoundException("Scenario not found: index=" + scenarioIndex);
        }
        data.setScenarioCount(data.getScenarios().size());
        writeScenarioData(reportId, data);

        log.info("Scenario deleted: reportId={}, scenarioIndex={}", reportId, scenarioIndex);
        return toResponse(reportId, state, data);
    }

    private QaRedisScenarioData readScenarioData(String reportId) {
        String redisKey = SCENARIO_KEY_PREFIX + reportId;
        String json = stringRedisTemplate.opsForValue().get(redisKey);
        if (json == null) {
            throw new EntityNotFoundException("Scenario data not found in Redis: " + redisKey);
        }
        try {
            QaRedisScenarioData data = objectMapper.readValue(json, QaRedisScenarioData.class);
            if (data.getScenarios() == null) {
                data.setScenarios(new ArrayList<>());
            }
            return data;
        } catch (Exception e) {
            throw new RuntimeException("Failed to parse scenario data: " + e.getMessage(), e);
        }
    }

    private void writeScenarioData(String reportId, QaRedisScenarioData data) {
        String redisKey = SCENARIO_KEY_PREFIX + reportId;
        try {
            String json = objectMapper.writeValueAsString(data);
            stringRedisTemplate.opsForValue().set(redisKey, json);
        } catch (Exception e) {
            throw new RuntimeException("Failed to write scenario data: " + e.getMessage(), e);
        }
    }

    private QaRedisScenarioData.ScenarioItem findByIndex(QaRedisScenarioData data, int scenarioIndex) {
        return data.getScenarios().stream()
                .filter(s -> s.getScenarioIndex() == scenarioIndex)
                .findFirst()
                .orElseThrow(() -> new EntityNotFoundException("Scenario not found: index=" + scenarioIndex));
    }

    private ScenarioPreviewResponse toResponse(String reportId, QaPipelineState state, QaRedisScenarioData data) {
        List<ScenarioPreviewResponse.ScenarioPreviewItem> items = new ArrayList<>();
        if (data.getScenarios() != null) {
            for (QaRedisScenarioData.ScenarioItem s : data.getScenarios()) {
                List<Object> steps = new ArrayList<>();
                if (s.getSteps() != null) {
                    for (Map<String, Object> step : s.getSteps()) {
                        steps.add(new HashMap<>(step));
                    }
                }
                items.add(ScenarioPreviewResponse.ScenarioPreviewItem.builder()
                        .scenarioIndex(s.getScenarioIndex())
                        .name(s.getName())
                        .steps(steps)
                        .build());
            }
        }
        return ScenarioPreviewResponse.builder()
                .reportId(reportId)
                .status(state.getStatus())
                .scenarioCount(data.getScenarioCount())
                .scenarios(items)
                .build();
    }
}
