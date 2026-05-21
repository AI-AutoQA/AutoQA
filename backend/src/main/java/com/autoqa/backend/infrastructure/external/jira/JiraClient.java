package com.autoqa.backend.infrastructure.external.jira;

import java.time.Duration;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import lombok.extern.slf4j.Slf4j;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * Jira Cloud REST API v2 클라이언트. issue 생성 + URL 조립.
 * <p>
 * 모델 2 (사용자별 token) — properties 박지 않고 호출자가 매번 baseUrl/email/apiToken 전달.
 * 각 사용자가 자기 Atlassian workspace 에 발급할 수 있게 동적 인증.
 * <p>
 * v2 endpoint ({@code /rest/api/2/issue}): description 이 plain text (markdown wiki syntax).
 * v3 는 ADF 라 변환 부담 큼 — v2 사용으로 단순화.
 */
@Slf4j
@Component
public class JiraClient {

    private static final Duration TIMEOUT = Duration.ofSeconds(15);

    private final RestClient client;

    public JiraClient() {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout((int) Math.min(TIMEOUT.toMillis(), 10_000));
        factory.setReadTimeout((int) TIMEOUT.toMillis());
        // baseUrl 미설정 — 호출 시 absolute URL 사용 (사용자별 다름)
        this.client = RestClient.builder()
                .requestFactory(factory)
                .defaultHeader("Content-Type", MediaType.APPLICATION_JSON_VALUE)
                .defaultHeader("Accept", MediaType.APPLICATION_JSON_VALUE)
                .build();
    }

    /**
     * Jira 이슈 생성. 호출자가 인증정보 + project/issueType 직접 전달.
     */
    public CreatedIssue createIssue(JiraAuth auth, String projectKey, String issueType,
                                    String summary, String description) {
        if (auth == null || isBlank(auth.baseUrl()) || isBlank(auth.email()) || isBlank(auth.apiToken())) {
            throw new IllegalStateException("Jira 인증정보 미완성 (baseUrl/email/apiToken 모두 필요)");
        }
        if (isBlank(projectKey)) {
            throw new IllegalArgumentException("Jira project_key 가 필요합니다. user 의 default_project_key 등록 또는 요청 body 에 project_key 명시.");
        }
        if (isBlank(issueType)) {
            issueType = "Bug";
        }

        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("project", Map.of("key", projectKey));
        fields.put("summary", summary);
        fields.put("description", description);
        // issuetype 이 숫자면 id 로, 아니면 name 으로 — locale 별 한글/영문 라벨 회피 위해 id 권장.
        if (issueType.matches("\\d+")) {
            fields.put("issuetype", Map.of("id", issueType));
        } else {
            fields.put("issuetype", Map.of("name", issueType));
        }
        Map<String, Object> body = Map.of("fields", fields);

        String url = trimTrailingSlash(auth.baseUrl()) + "/rest/api/2/issue";
        String basic = "Basic " + Base64.getEncoder().encodeToString(
                (auth.email() + ":" + auth.apiToken()).getBytes());

        long startMs = System.currentTimeMillis();
        try {
            // Spring Boot 4 + Jackson 3.x 에서 JsonNode deserialize 가 깨져서 Map 으로 받음.
            @SuppressWarnings("unchecked")
            Map<String, Object> response = client.post()
                    .uri(url)
                    .header("Authorization", basic)
                    .body(body)
                    .retrieve()
                    .body(Map.class);
            long elapsed = System.currentTimeMillis() - startMs;
            if (response == null) {
                throw new IllegalStateException("Jira 응답이 비어 있습니다 (elapsed=" + elapsed + "ms)");
            }
            String key = response.get("key") == null ? null : response.get("key").toString();
            String id  = response.get("id")  == null ? null : response.get("id").toString();
            if (key == null) {
                throw new IllegalStateException("Jira 응답에 key 없음: " + response);
            }
            String issueUrl = issueUrl(auth.baseUrl(), key);
            log.info("Jira issue created: key={}, id={}, project={}, baseUrl={}, elapsed={}ms",
                    key, id, projectKey, auth.baseUrl(), elapsed);
            return new CreatedIssue(key, id, issueUrl);
        } catch (RestClientException e) {
            long elapsed = System.currentTimeMillis() - startMs;
            log.error("Jira create issue 실패: baseUrl={}, project={}, elapsed={}ms, msg={}",
                    auth.baseUrl(), projectKey, elapsed, e.getMessage());
            throw new IllegalStateException("Jira 호출 실패 (elapsed=" + elapsed + "ms): " + e.getMessage(), e);
        }
    }

    /** 이슈 key 로 브라우저용 URL 조립. */
    public String issueUrl(String baseUrl, String key) {
        if (key == null || isBlank(baseUrl)) return null;
        return trimTrailingSlash(baseUrl) + "/browse/" + key;
    }

    /**
     * issuetype 입력 ({@code "Bug"} / {@code "작업"} / {@code "10002"} 등)을 항상 사용 가능한 id 로 변환.
     * <p>
     * Jira Cloud 는 workspace locale 에 따라 issuetype name 이 번역돼 들어가는데 (예: 한국어 workspace 는
     * 영문 "Task" 가 아니라 "작업"), 사용자가 "Bug" 라고 입력해도 한국어 workspace 에서는 invalid 가 된다.
     * createmeta 로 실제 사용 가능한 issuetypes 을 조회해서 name / untranslatedName 매칭 후 id 반환.
     * <p>
     * 매칭 실패 시 입력값을 그대로 돌려줘서 {@link #createIssue} 가 기존처럼 name 기반 호출하게 함.
     */
    public String resolveIssueTypeId(JiraAuth auth, String projectKey, String userInput) {
        if (isBlank(userInput)) return userInput;
        if (userInput.matches("\\d+")) return userInput; // 이미 id

        String url = trimTrailingSlash(auth.baseUrl())
                + "/rest/api/2/issue/createmeta?projectKeys=" + projectKey
                + "&expand=projects.issuetypes";
        String basic = "Basic " + Base64.getEncoder().encodeToString(
                (auth.email() + ":" + auth.apiToken()).getBytes());

        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> response = client.get()
                    .uri(url)
                    .header("Authorization", basic)
                    .retrieve()
                    .body(Map.class);
            if (response == null) return userInput;

            @SuppressWarnings("unchecked")
            List<Map<String, Object>> projects = (List<Map<String, Object>>) response.get("projects");
            if (projects == null || projects.isEmpty()) return userInput;
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> issueTypes = (List<Map<String, Object>>) projects.get(0).get("issuetypes");
            if (issueTypes == null) return userInput;

            String target = userInput.trim();
            for (Map<String, Object> t : issueTypes) {
                String name = String.valueOf(t.get("name"));
                String untranslated = t.get("untranslatedName") == null ? null
                        : String.valueOf(t.get("untranslatedName"));
                if (target.equalsIgnoreCase(name) || target.equalsIgnoreCase(untranslated)) {
                    String id = String.valueOf(t.get("id"));
                    log.info("Jira issuetype resolved: input={}, id={}, name={}", userInput, id, name);
                    return id;
                }
            }
            log.warn("Jira issuetype 매칭 실패, 입력값 그대로 사용: input={}, project={}, available={}",
                    userInput, projectKey,
                    issueTypes.stream().map(t -> t.get("name") + "/" + t.get("id")).toList());
            return userInput;
        } catch (RestClientException e) {
            log.warn("createmeta 호출 실패, 입력값 그대로 사용: input={}, msg={}", userInput, e.getMessage());
            return userInput;
        }
    }

    /**
     * 이슈에 파일 첨부. multipart/form-data + Jira 필수 헤더 {@code X-Atlassian-Token: no-check}.
     * 실패해도 예외 던지지 않음 (이슈 생성은 이미 성공한 상태) — 로그만 남기고 false.
     */
    public boolean uploadAttachment(JiraAuth auth, String issueKey, String fileName, byte[] bytes) {
        if (bytes == null || bytes.length == 0 || isBlank(issueKey) || isBlank(fileName)) {
            return false;
        }
        String url = trimTrailingSlash(auth.baseUrl()) + "/rest/api/2/issue/" + issueKey + "/attachments";
        String basic = "Basic " + Base64.getEncoder().encodeToString(
                (auth.email() + ":" + auth.apiToken()).getBytes());

        ByteArrayResource resource = new ByteArrayResource(bytes) {
            @Override
            public String getFilename() {
                return fileName;
            }
        };
        MultiValueMap<String, Object> form = new LinkedMultiValueMap<>();
        form.add("file", resource);

        try {
            client.post()
                    .uri(url)
                    .header("Authorization", basic)
                    .header("X-Atlassian-Token", "no-check")
                    .contentType(MediaType.MULTIPART_FORM_DATA)
                    .body(form)
                    .retrieve()
                    .toBodilessEntity();
            log.info("Jira attachment uploaded: issue={}, file={}, size={}B", issueKey, fileName, bytes.length);
            return true;
        } catch (RestClientException e) {
            log.warn("Jira attachment 업로드 실패: issue={}, file={}, msg={}",
                    issueKey, fileName, e.getMessage());
            return false;
        }
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }

    private static String trimTrailingSlash(String s) {
        if (s == null) return null;
        return s.endsWith("/") ? s.substring(0, s.length() - 1) : s;
    }

    /** 사용자별 Jira 인증정보 캐리어. */
    public record JiraAuth(String baseUrl, String email, String apiToken) {}

    public record CreatedIssue(String key, String id, String url) {}
}
