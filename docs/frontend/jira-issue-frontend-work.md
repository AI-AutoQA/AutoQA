# Jira 자동 발급 — 프론트 협업 명세

> 실패/부분 실패 시나리오를 사용자 본인 Atlassian workspace 에 Jira 이슈로 자동 생성합니다. AI 추천 / 재현 step / 영상 / 스크린샷이 본문·첨부에 자동 포함됩니다.
> 단건 발급과 일괄 발급 두 가지 endpoint 제공.

---

## 1. Atlassian 계정 등록 — `PUT /api/users/me/jira-settings`

본인 Atlassian 계정 (email + api_token) 등록. 발급 endpoint 가 미등록 사용자에게 400 응답하면 프론트가 이 endpoint 로 먼저 등록 후 재시도하는 단계별 흐름.

### 요청
```json
PUT /api/users/me/jira-settings
{
  "email": "garoo98@naver.com",
  "api_token": "ATATT3xFfGF0..."
}
```

### 응답
- **200** — 등록 완료 (`data: null`)
- **400** — 이미 등록된 사용자 / 필드 누락
- **이미 등록된 사용자가 재호출하면 400**. 수정은 추후 "계정 수정" 일반 기능에서 처리 예정 (현재 미구현)

### 보안
- `api_token` 평문은 AWS Secrets Manager 에만 저장. DB / 로그 / 응답 어디에도 노출 X.

---

## 2. 단건 발급 — `POST /api/qa/scenarios/{scenarioId}/jira-issue`

시나리오 1건을 Jira 이슈 1건으로 발급.

### 요청 body — 보고서 상태에 따라 분기

| 상태 | body | 비고 |
|---|---|---|
| 보고서 첫 발급 | `{ "base_url": "...", "project_key": "...", "issue_type": "Task" }` | base_url + project_key 필수, issue_type 생략 시 `Task` 자동 |
| 같은 보고서 다음 시나리오 | `{}` | qa_report 저장값 자동 재사용 |
| 이미 발급된 시나리오 | `{}` | 기존 issue key 반환 (idempotent) |

### 응답

**200 — 신규 발급:**
```json
{
  "success": true,
  "data": { "key": "AUTO-142", "id": "10247", "url": "https://.../browse/AUTO-142" }
}
```

**200 — 이미 발급된 시나리오 (idempotent):**
```json
{ "success": true, "data": { "key": "AUTO-142", "id": null, "url": "..." } }
```
`id === null` 으로 신규 vs 기존 구분.

### 에러 (400 / 403 / 404 / 500)

| HTTP | 조건 | message |
|---|---|---|
| 400 | 사용자 Jira 미등록 | `"Jira 연동 필요. PUT /api/users/me/jira-settings 로 ..."` |
| 400 | 보고서 첫 발급인데 base_url/project_key 누락 | `"첫 발급 시 base_url / project_key 필요..."` |
| 400 | 이미 발급된 보고서가 base_url 등 또 보냄 | `"이미 발급된 보고서입니다. body 에서 ... 제거하세요."` |
| 400 | 통과/스킵 시나리오 발급 시도 | `"Jira 발급은 통과/스킵 시나리오에는 불가합니다 ..."` |
| 403 | 다른 user 의 시나리오 | AccessDenied |
| 404 | 시나리오 없음 | `"QaScenario not found: ..."` |
| 500 | Jira API 호출 실패 | `"Jira 호출 실패 (elapsed=...ms): ..."` |

---

## 3. 일괄 발급 (신규) — `POST /api/qa/reports/{reportId}/jira-issues-bulk`

보고서 단위로 다수 시나리오를 한 번에 비동기 발급. 진행률은 WebSocket 으로 실시간 push.

### 요청 body
```json
{
  "scenario_ids": [1, 2, 3],          // 선택 — 미명시 시 보고서의 미발급 실패 시나리오 자동 선택
  "base_url": "https://...",          // 보고서 첫 발급에만 필수
  "project_key": "AUTO",              // 동상
  "issue_type": "Task"                // optional, default Task
}
```
- `scenario_ids` 미명시 → 백엔드가 status ≠ PASSED/SKIPPED, `fail_count + partial_count > 0`, 미발급 (jira_issue_key 없음) 인 시나리오 자동 선택
- 보고서 첫 발급이면 base_url/project_key 필수. 이미 발급된 보고서면 body 에서 제거

### 응답

**202 Accepted — 트리거 성공:**
```json
{
  "success": true,
  "data": {
    "job_id": "uuid-v4-...",
    "total": 15,
    "ws_topic": "/topic/qa/jira-bulk/{job_id}",
    "status_url": "/api/qa/jira-bulk-jobs/{job_id}"
  }
}
```
즉시 응답 — 실제 발급은 백그라운드에서 진행.

**400** — 사용자 미등록 / 보고서 첫 발급 필드 누락 / 발급 대상 시나리오 없음 (단건과 동일 에러 형식)
**409** — 같은 보고서에 이미 진행 중인 job 있음 (`"이미 진행 중인 일괄 발급이 있습니다."`)

### 진행률 — WebSocket 구독 (권장)

STOMP subscribe to topic `/topic/qa/jira-bulk/{job_id}`.

**시나리오별 이벤트 (각 시나리오 완료 시 1회):**
```json
{
  "event_type": "SCENARIO_COMPLETED",
  "scenario_id": 142,
  "status": "SUCCESS",                // 또는 "SKIPPED" / "FAILED"
  "key": "AUTO-211",
  "url": "https://...",
  "error": null,
  "done": 12,
  "total": 50
}
```

**전체 완료 이벤트 (마지막 1회):**
```json
{
  "event_type": "SUMMARY",
  "total": 50, "done": 50,
  "success_count": 48, "skipped_count": 1, "failed_count": 1
}
```

### 진행률 — 폴링 (WS fallback)

WS 연결 끊겼을 때 또는 페이지 재진입 시 `GET /api/qa/jira-bulk-jobs/{job_id}` 로 현재 상태 조회.

```json
{
  "success": true,
  "data": {
    "job_id": "...",
    "status": "RUNNING",         // 또는 "COMPLETED"
    "total": 50,
    "done": 12,
    "success_count": 11,
    "skipped_count": 1,
    "failed_count": 0,
    "results": [
      { "scenario_id": 1, "status": "SUCCESS", "key": "AUTO-211", "url": "...", "error": null },
      ...
    ]
  }
}
```
- 상태 TTL: **1시간** (Redis 만료 후 404)
- `404` 면 job 만료 또는 invalid jobId

### 발급 페이스

시나리오 사이 1.5초 sleep (Atlassian Cloud rate limit `~50/min` 보호).
50개 시나리오 = 약 75초 + Jira API 시간 ≈ 90~120초 소요 예상.

---

## 4. 시나리오 재발급 (S14P31A101-300 추가) — `POST /api/qa/scenarios/{scenarioId}/jira-issue/reissue`

이미 발급된 시나리오에 같은 project 설정으로 새 Jira 이슈 생성. 주 케이스: Jira UI 에서 이슈가 실수로 삭제됐을 때.

### 요청
```json
POST /api/qa/scenarios/{scenarioId}/jira-issue/reissue
body: {}
```
- body 받지 않음 (qa_report 저장값 그대로 사용)
- 사전조건: 시나리오에 jira_issue_key 가 이미 있어야 함

### 응답 (200)
```json
{
  "success": true,
  "data": {
    "key": "AUTO-300",
    "id": "10300",
    "url": "https://.../browse/AUTO-300",
    "previousKey": "AUTO-211",
    "reissueCount": 1
  }
}
```
- `previousKey` — 이전 발급된 키 (Jira 측에 그대로 남음 → UI 에서 "이전 이슈는 Jira 에서 직접 close 하세요" 안내)
- `reissueCount` — 누적 재발급 횟수 (1~3)

### 에러
| HTTP | 조건 | message |
|---|---|---|
| 400 | 미발급 시나리오에 reissue 시도 | `"재발급은 이미 발급된 시나리오에서만 가능합니다..."` |
| 400 | reissue 3회 도달 | `"재발급 횟수 한도 도달 (max 3회). 보고서 발급 초기화 후 다시 시도하세요."` |
| 400 | user 미등록 | `"Jira 연동 필요..."` |
| 403 | 다른 user 의 시나리오 | AccessDenied |

### UX
- 시나리오 카드: `[Jira 에서 보기]` 옆에 `[재발급]` 메뉴
- 확인 모달: "이전 이슈 `{previousKey}` 은 Jira 에 그대로 남습니다. 새 이슈를 생성하시겠습니까?"
- 응답 받으면 카드의 key 갱신 + 새 url 노출

---

## 5. 보고서 Jira 발급 초기화 (S14P31A101-300 추가) — `DELETE /api/qa/reports/{reportId}/jira-issues`

보고서 단위 발급 초기화. 보고서의 모든 시나리오 jira_issue_key NULL + qa_report.jira_* NULL → 사용자가 새 project_key 로 다시 발급 가능. 주 케이스: 보고서 전체가 잘못된 project 에 발급된 경우.

### 요청
```
DELETE /api/qa/reports/{reportId}/jira-issues
```
body 없음.

### 응답 (200)
```json
{
  "success": true,
  "data": {
    "reportId": "seed-000001",
    "clearedScenarioCount": 5,
    "resetCount": 1,
    "previousKeys": ["AUTO-211", "AUTO-212", "AUTO-213"]
  }
}
```
- `clearedScenarioCount` — jira_issue_key 가 비워진 시나리오 수
- `resetCount` — 누적 초기화 횟수 (1~2)
- `previousKeys` — 이전 발급됐던 키들 (Jira 측에 그대로 남음 → 사용자가 직접 close 안내용)

### 에러
| HTTP | 조건 |
|---|---|
| 400 | reset 2회 도달 (`"초기화 횟수 한도 도달 (max 2회)"`) |
| 403 | 다른 user 의 보고서 |
| 404 | 보고서 없음 |

### UX
- 보고서 페이지 메뉴: `[Jira 발급 초기화]`
- 확인 모달: "Jira 에 만들어진 이슈 N개는 그대로 남으니 직접 close 해주세요. 계속하시겠습니까?"
- 응답의 `previousKeys` 목록을 사용자에게 안내 (Jira 정리 가이드)
- 초기화 후 → 사용자가 새 base_url/project_key 입력 → 다시 발급 (단건 또는 일괄)

---

## 6. 발급 정책 요약 (S14P31A101-300)

| 케이스 | 사용할 endpoint |
|---|---|
| 처음 발급 | `POST /api/qa/scenarios/{id}/jira-issue` (단건) 또는 `POST /api/qa/reports/{id}/jira-issues-bulk` (일괄) |
| 더블 클릭 / 네트워크 재시도 | 자동 idempotent (백엔드가 막음 — 기존 키 반환) |
| Jira 측 이슈 1개 삭제됨 → 다시 만들고 싶음 | reissue (max 3회) |
| 보고서 전체 잘못된 project 로 발급됨 → 다른 project 로 옮기고 싶음 | reset → 다시 일괄 발급 (max 2회 reset = 보고서당 총 발급 시도 3회) |

---

## 7. issue_type 선택 UI

- **노출:** `Task` / `Bug` 2개만 (라디오/select)
- **default:** `Task`
- 백엔드의 `resolveIssueTypeId` 가 createmeta API 로 한국어 locale workspace 의 `작업` / `버그` 자동 매핑 — 영문 그대로 보내면 됨

---

## 8. 발급된 이슈에 자동 포함되는 데이터

프론트가 추가 정보 보낼 필요 X. 백엔드가 `qa_scenario` / `qa_step` / `qa_report` 에서 자동 구성:

| 섹션 | 내용 |
|---|---|
| Summary | `[QA Failed] {시나리오 이름}` |
| Description — 시나리오 기본 | 이름, external id, 상태, 실패/부분 step 카운트, 소요시간 |
| Description — 재현 방법 | 모든 step 번호 매김. 실패 step 은 `*(FAILED)*` 강조 |
| Description — 실패 step 상세 | 기대 결과 / 에러 메시지 / 에러 코드 / 로그 |
| Description — AI 추천 개선안 | `qa_scenario.recommendation` (GMS 자연어 한 문단) |
| Description — 시나리오 실행 영상 | S3 presigned URL (1시간 만료) |
| Attachments | 실패 step 스크린샷 (최대 5개, 단일 10MB) |

---

## 9. UX 흐름 권장

### 단건 발급
```
실패 시나리오 카드 → [Jira 발급] 버튼
   │
   ├─ scenario.jiraIssueKey 있음 → [Jira 에서 보기] 링크만 노출
   │
   └─ 없음:
         POST jira-issue body {}
            │
            ├─ 400 "Jira 연동 필요" → 모달 1 (email/api_token) → PUT jira-settings → 재시도
            ├─ 400 "첫 발급 시 base_url..." → 모달 2 (base_url/project_key/issue_type) → 재시도
            └─ 200 → url 새 탭 + 카드에 key 표시
```

### 일괄 발급
```
보고서 페이지 → [실패 시나리오 일괄 발급] 버튼
   │
   POST bulk body {}
      │
      ├─ 400 / 한 가지 동일 분기 (위 단건과 동일 분기 로직)
      └─ 202 → ws_topic 구독 + progress bar 표시
                 │
                 SCENARIO_COMPLETED 이벤트마다 카드 갱신 (key 추가)
                 SUMMARY 이벤트 시 완료 표시
```

---

## 10. 현재 상태 / 남은 일

| 측면 | 상태 |
|---|---|
| 백엔드 단건 발급 endpoint | 완료 |
| 백엔드 일괄 발급 endpoint + WS push | 완료 |
| 백엔드 polling fallback endpoint | 완료 |
| 백엔드 createmeta 기반 issue_type 매핑 | 완료 |
| 백엔드 실패 step 스크린샷 첨부 | 완료 |
| 프론트 — 시나리오 응답 `jira_issue_key` 노출 확인 | 협의 필요 |
| 프론트 발급 모달 UI (단건) | 미구현 |
| 프론트 일괄 발급 UI + WS 구독 + 진행률 표시 | 미구현 |
| email/api_token 수정 endpoint | 추후 "계정 수정" 일반 기능에서 통합 예정 |

---

## 11. 참고

- 컬럼 배치
  - `users`: `jira_email`, `jira_secret_ref` (token 평문은 Secrets Manager)
  - `qa_report`: `jira_base_url`, `jira_project_key`, `jira_issue_type` (첫 발급 시 memoize)
  - `qa_scenario`: `jira_issue_key` (idempotent), `recommendation` (GMS 추천)
- 일괄 발급 job 상태는 Redis 에 1시간 TTL 로 보관 (`autoqa:jira-bulk:{jobId}`)
- 백엔드 코드
  - 단건: [`QaScenarioJiraService`](../../backend/src/main/java/com/autoqa/backend/domain/qa/service/QaScenarioJiraService.java)
  - 일괄: [`QaScenarioJiraBulkService`](../../backend/src/main/java/com/autoqa/backend/domain/qa/service/QaScenarioJiraBulkService.java), [`JiraBulkController`](../../backend/src/main/java/com/autoqa/backend/domain/qa/controller/JiraBulkController.java)
  - Jira REST: [`JiraClient`](../../backend/src/main/java/com/autoqa/backend/infrastructure/external/jira/JiraClient.java)
- Jira Cloud REST API v2 사용 (description 은 wiki markup)
