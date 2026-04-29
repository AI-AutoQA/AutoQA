# AI ↔ Backend 인터페이스 명세서

> 작성일: 2026-04-28
> 대상: Backend / AI / Infra 팀
> 통신 채널: **SQS** (Backend → AI 작업 요청) · **S3** (입력/결과 페이로드 저장소) · **Redis** (AI → Backend 상태 및 결과 포인터)
>
> 본 명세는 `ai/inference/` 의 검증된 추론 로직과 `ai-server-handover.md` (인프라) 를 기준으로 한다.
> LoRA 어댑터: **`gemma4-stage3-v1-adapter`** (Docker 이미지에 포함)
> Base 모델: **Gemma-3** 계열 (EBS `/app/models/base/gemma4` 에 1회 다운로드 후 영구 캐시)

---

## 0. 전체 흐름

```
[Backend]                                                [AI Worker (EC2 On-Demand, stop/start)]
    │                                                              │
    │  ① S3 PUT  jobs/{job_id}/summary.json                        │
    │  ② S3 PUT  jobs/{job_id}/bref.json                           │
    │  ③ Redis SETEX qa:{job_id} {status:"queued",...}             │
    │  ④ SQS SendMessage(ai-queue, {job_id, s3_urls, ...})         │
    │                                                              │
    │              ⑤ EventBridge → Lambda(ai-starter) → EC2 Start  │
    │                                                              │
    │                                                  ⑥ SQS ReceiveMessage (long-poll 20s)
    │                                                  ⑦ Redis SETEX qa:{job_id} {status:"running"}
    │                                                  ⑧ Redis PUBLISH qa:events
    │                                                  ⑨ S3 GET summary.json + bref.json
    │                                                  ⑩ 추론 (Gemma + gemma4-stage3-v1-adapter)
    │                                                  ⑪ S3 PUT jobs/{job_id}/result/scenarios.json
    │                                                  ⑫ Redis SETEX qa:{job_id} {status:"success", ...}
    │                                                  ⑬ Redis PUBLISH qa:events
    │  ⑭ qa:events 수신 (또는 GET qa:{job_id})                     ⑮ SQS DeleteMessage
    │  ⑯ S3 GET result/scenarios.json → DB 저장                   │
    │                                                  (큐 빈 상태 15분 → EC2 self-Stop)
```

설계 원칙
- **큰 페이로드는 S3, 메시지는 포인터만** — SQS 256KB / Redis value 비대화 회피
- **Backend ↔ AI 직접 호출 없음** — AI EC2가 꺼져 있어도 SQS는 메시지를 큐에 보존
- **상태 enum 고정**: `queued` → `running` → (`success` | `fail`)
- **Redis 단일 키 (`qa:{job_id}`) JSON 값** — 상태 전이 시 전체 객체 덮어쓰기

---

## 1. SQS 명세

### 1-1. 큐 정보

| 항목 | 값 |
|---|---|
| 큐 이름 | `ai-queue` |
| 리전 | `ap-northeast-2` |
| Visibility Timeout | **600 초** (추론 30~60s + S3 IO + 여유) |
| Message Retention | 4 일 |
| DLQ | `ai-queue-dlq` (최대 수신 횟수 3회) |
| Long Polling | `WaitTimeSeconds=20` |
| (선택) 알림 큐 | Backend 가 Redis pub/sub 으로 충분하면 불필요 |

### 1-2. Backend → AI: Job 요청 메시지

**MessageBody 필드 정의**

| 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `job_id` | string (UUIDv4) | ✅ | Backend 발급. Redis 키 / S3 prefix 에 동일하게 사용 |
| `project_id` | string | ✅ | 프로젝트 식별자 (로깅/추적) |
| `requested_at` | ISO8601 UTC | ✅ | 큐 투입 시각 |
| `summary_s3_url` | s3://... | ✅ | `siteSummary` 입력 위치 |
| `bref_s3_url` | s3://... | ✅ | `scenarioBrief` 입력 위치 |
| `callback.result_s3_prefix` | s3://... | ✅ | 결과 업로드 prefix (워커가 그 아래에 `scenarios.json` 생성) |
| `options.max_new_tokens` | int | ❌ | 기본 4096 |
| `options.max_input_chars` | int | ❌ | 입력 슬리밍 임계 (기본 20000) |

**MessageBody 예시**

```json
{
  "job_id": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44",
  "project_id": "proj-gmarket-2026q2",
  "requested_at": "2026-04-28T10:30:00Z",
  "summary_s3_url": "s3://autoqa-artifacts-prod/jobs/8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44/summary.json",
  "bref_s3_url":    "s3://autoqa-artifacts-prod/jobs/8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44/bref.json",
  "callback": {
    "result_s3_prefix": "s3://autoqa-artifacts-prod/jobs/8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44/result/"
  },
  "options": {
    "max_new_tokens": 4096,
    "max_input_chars": 20000
  }
}
```

**MessageAttributes (선택)**

| 이름 | 타입 | 용도 |
|---|---|---|
| `job_id` | String | DLQ 후 추적 |
| `priority` | String | `normal` \| `high` |

### 1-3. 처리 규약

| 규칙 | 내용 |
|---|---|
| `DeleteMessage` 시점 | 추론 + S3 업로드 + Redis 갱신 **모두 성공한 뒤** |
| 실패 처리 | 메시지 미삭제 → SQS 자동 재시도 → 3회 후 DLQ |
| 재진입 | `qa:{job_id}.status == "success"` 면 즉시 delete, 추론 스킵 |
| 동시성 | `MaxNumberOfMessages = 1`, in-flight 1개 (GPU 1장 가정) |
| SIGTERM | 진행 중 메시지는 끝까지 처리, 그 후 종료 |

---

## 2. S3 명세

### 2-1. 경로 규약

| 종류 | 경로 |
|---|---|
| 입력 summary | `s3://autoqa-artifacts-prod/jobs/{job_id}/summary.json` |
| 입력 bref | `s3://autoqa-artifacts-prod/jobs/{job_id}/bref.json` |
| 출력 결과 | `s3://autoqa-artifacts-prod/jobs/{job_id}/result/scenarios.json` |
| 실패 진단 | `s3://autoqa-artifacts-prod/jobs/{job_id}/result/error.json` |

버킷 / Content-Type: `application/json` 고정. 인코딩 UTF-8.

### 2-2. 입력 `summary.json` (워커 내부 키 = `siteSummary`)

> 스키마 버전: `summaryVersion: "1.2"` (Backend가 발급)

**최상위 필드**

| 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `summaryVersion` | string | ✅ | 스키마 버전 (예: `"1.2"`) |
| `site` | object | ✅ | 사이트 메타 (아래) |
| `pageGroups[]` | object[] | ✅ | URL 그룹별 통계 |
| `functionalPatterns[]` | object[] | ✅ | 사이트 전반의 기능 패턴 — 워커가 가장 많이 참고 |
| `assertionVocabulary` | string[] | ✅ | 검증 어휘 화이트리스트 |
| `scenarioClusters` | object | ✅ | 클러스터 → patternId 묶음 |
| `explorationPolicy` | object | ❌ | 크롤 정책 메타 |
| `executionNotes` | object | ✅ | 실행 시 주의사항 (auth/deferred 등) |
| `notes` | string[] | ❌ | 사람이 읽는 메모 |

**`site`**

| 필드 | 타입 | 설명 |
|---|---|---|
| `name` | string | 서비스 이름 |
| `rootHost` | string | 루트 호스트 (예: `www.gmarket.co.kr`) |
| `jobId` | string | 분석 작업 식별자 (예: `"2026-04-24T03-52-12-4250617b"`) |
| `analyzedPageCount` | int | 분석한 페이지 수 |
| `briefedPageCount` | int | brief 생성한 페이지 수 |

**`pageGroups[]`** : `{ group, count, examples[] }` — `examples[]` 는 path 문자열 배열

**`functionalPatterns[]`** (워커가 슬리밍 시 다음 키만 살림 — `_slim_site_summary` 기준)

| 필드 | 타입 | 설명 |
|---|---|---|
| `patternId` | string | 패턴 식별자 (예: `"auth-entry"`, `"search"`, `"primary-cta"`) |
| `type` | enum | `auth | form | cta | navigation | deferred_dynamic` |
| `subtype` | string | 세부 분류 (예: `"auth_entry"`, `"search_flow"`) |
| `description` | string | 영문 설명 |
| `scenarioHints` | string[] | 시나리오 힌트 |
| `assertionHints` | string[] | 검증 힌트 (`assertionVocabulary` 의 부분집합) |
| `recommendedTestTypes` | string[] | `smoke | e2e | regression | authSensitive | externalNavigation | deferredDynamic | contentDiscovery` |
| `recommendedScenarioCount` | int | 추천 생성 개수 |
| `scenarioPriority` | enum | `high | medium | low` |
| `executionComplexity` | enum | `simple | moderate | complex` |
| `requiresAuth` | bool | |
| `requiresDeferredInteraction` | bool | |
| `directGenerationAllowed` | bool | **false면 워커가 생성 자제** |
| `requiresPageBriefRecheck` | bool | |
| `recommendedExpansionMode` | enum | `direct_summary_to_scenario | summary_then_page_brief_recheck | manual_review_recommended` |
| `nextActionForGenerator` | enum | `generate_directly | fetch_representative_page_brief_then_generate | avoid_auto_generation` |
| `confidenceTier` | enum | `high | medium | low` |

> 그 외 진단성 필드(`observedCount`, `representativePaths`, `examples`, `classificationConfidence`, `exampleQuality`, `reviewNeeded`, `lowConfidenceReason`, `recommendationStrength`, `commonAcrossPages`, `representativePageGroups`, `preferredBriefFetchTargets` 등)는 워커가 무시하지만, Backend가 사람-검토용으로 보존해도 무방.

**`assertionVocabulary`** — 사이트에서 관찰된 검증 어휘. 예:
`auth_redirected | modal_opened | modal_closed | page_title_changed | region_expanded | slide_index_changed | tab_content_changed | url_changed | visible_content_changed`

**`scenarioClusters`** — 클러스터 → patternId 매핑. 예: `{ "smoke":["auth-entry"], "regression":["external-links","detail-entry",...], "needsBriefRecheck":["search","primary-cta",...] }`

**`executionNotes`** (워커가 참고하는 핵심 키)

| 필드 | 타입 | 설명 |
|---|---|---|
| `introOverlayPresent` | bool | 인트로 오버레이 존재 여부 |
| `introOverlayPageGroups` | string[] | 인트로 노출 페이지 그룹 |
| `authSensitivePatterns` | string[] | 인증 필요 patternId 목록 |
| `authSensitivePageGroups` | string[] | 인증 필요 페이지 그룹 |
| `deferredDynamicPatternCount` | int | |
| `deferredDynamicPatterns` | string[] | 동적 검증 필요 patternId |
| `routeFamilyCount` | int | |
| `externalNavigationPatternCount` | int | |
| `lowConfidencePatterns` | string[] | 신뢰도 낮은 patternId — 시나리오 과생성 주의 |

**예시 (실제 G마켓 분석 결과 일부 발췌)**

```json
{
  "summaryVersion": "1.2",
  "site": {
    "name": "G마켓 - 지금부터의 마켓",
    "rootHost": "www.gmarket.co.kr",
    "jobId": "2026-04-24T03-52-12-4250617b",
    "analyzedPageCount": 20,
    "briefedPageCount": 20
  },
  "pageGroups": [
    { "group": "misc", "count": 19, "examples": ["/n/emartmall", "/n/biz", "/n/emartmall/sale"] },
    { "group": "home", "count": 1,  "examples": ["/"] }
  ],
  "functionalPatterns": [
    {
      "patternId": "auth-entry",
      "type": "auth",
      "subtype": "auth_entry",
      "description": "Login / signup / logout entry points. Requires authenticated execution.",
      "scenarioHints": ["auth_entry_flow"],
      "assertionHints": ["auth_redirected", "url_changed"],
      "recommendedTestTypes": ["smoke", "authSensitive"],
      "recommendedScenarioCount": 1,
      "scenarioPriority": "high",
      "executionComplexity": "moderate",
      "requiresAuth": true,
      "requiresDeferredInteraction": false,
      "directGenerationAllowed": true,
      "requiresPageBriefRecheck": false,
      "recommendedExpansionMode": "direct_summary_to_scenario",
      "nextActionForGenerator": "generate_directly",
      "confidenceTier": "high"
    },
    {
      "patternId": "search",
      "type": "form",
      "subtype": "search_flow",
      "description": "Search input + submit pattern that produces a result page.",
      "scenarioHints": ["search_flow"],
      "assertionHints": ["url_changed", "visible_content_changed"],
      "recommendedTestTypes": ["smoke", "e2e"],
      "recommendedScenarioCount": 1,
      "scenarioPriority": "high",
      "executionComplexity": "moderate",
      "requiresAuth": false,
      "requiresDeferredInteraction": false,
      "directGenerationAllowed": false,
      "requiresPageBriefRecheck": true,
      "recommendedExpansionMode": "summary_then_page_brief_recheck",
      "nextActionForGenerator": "fetch_representative_page_brief_then_generate",
      "confidenceTier": "low"
    },
    {
      "patternId": "tabs-and-accordions",
      "type": "deferred_dynamic",
      "subtype": "deferred_tab_or_accordion",
      "description": "Tab and accordion toggles. Validation of revealed content is deferred to QA execution.",
      "scenarioHints": ["interaction_state_change"],
      "assertionHints": ["tab_content_changed", "region_expanded"],
      "recommendedTestTypes": ["regression", "deferredDynamic"],
      "recommendedScenarioCount": 2,
      "scenarioPriority": "medium",
      "executionComplexity": "moderate",
      "requiresAuth": false,
      "requiresDeferredInteraction": true,
      "directGenerationAllowed": false,
      "requiresPageBriefRecheck": true,
      "recommendedExpansionMode": "manual_review_recommended",
      "nextActionForGenerator": "avoid_auto_generation",
      "confidenceTier": "low"
    }
  ],
  "assertionVocabulary": [
    "auth_redirected", "modal_closed", "modal_opened", "page_title_changed",
    "region_expanded", "slide_index_changed", "tab_content_changed",
    "url_changed", "visible_content_changed"
  ],
  "scenarioClusters": {
    "smoke": ["auth-entry"],
    "regression": ["external-links", "detail-entry", "modals", "footer-navigation", "expand-more"],
    "e2e": ["auth-entry", "detail-entry"],
    "deferredDynamic": ["carousels", "modals", "tabs-and-accordions"],
    "authSensitive": ["auth-entry"],
    "externalNavigation": ["external-links"],
    "contentDiscovery": ["detail-entry", "expand-more"],
    "needsBriefRecheck": ["search", "primary-cta", "carousels", "global-navigation", "tabs-and-accordions"]
  },
  "explorationPolicy": {
    "dynamicExpansionDuringCrawl": false,
    "deferredDynamicTotal": 42,
    "note": "Exploration is candidate-discovery only. All deferred_dynamic patterns must be validated by the QA executor."
  },
  "executionNotes": {
    "introOverlayPresent": false,
    "introOverlayPageGroups": [],
    "authSensitivePatterns": ["auth-entry"],
    "authSensitivePageGroups": ["home", "misc"],
    "deferredDynamicPatternCount": 3,
    "deferredDynamicPatterns": ["carousels", "modals", "tabs-and-accordions"],
    "routeFamilyCount": 2,
    "externalNavigationPatternCount": 1,
    "lowConfidencePatterns": ["search", "primary-cta", "carousels", "global-navigation", "tabs-and-accordions"]
  },
  "notes": [
    "Auth-sensitive patterns: auth-entry. Run with an authenticated session.",
    "3 deferred_dynamic pattern(s) require runtime verification by the QA executor.",
    "Low-confidence patterns flagged for review: search, primary-cta, carousels, global-navigation, tabs-and-accordions."
  ]
}
```

### 2-3. 입력 `bref.json` (워커 내부 키 = `scenarioBrief`)

> 스키마 버전: `briefVersion: "2.1"`

**최상위 필드**

| 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `briefVersion` | string | ✅ | 스키마 버전 |
| `jobId` | string | ✅ | summary.json 의 `site.jobId` 와 동일 — **결과 `analysisContext.analysisJobId` 로 들어감** |
| `page` | object | ✅ | 페이지 메타 (`url`, `title`, `hostname`, `normalizedPath`) |
| `pageReadiness` | object | ❌ | `requiresWaitBeforeAssertions`, `introPresent`, `recommendedWaitMs` |
| `actionCandidates[]` | object[] | ✅ | 인터랙션 후보 — **`autoScenarioEligible:true` 인 것만 워커가 사용** |
| `assertionTargets[]` | object[] | ❌ | 검증 대상 |
| `elements[]` | object[] | ✅ | 페이지 요소 (텍스트 매처 value 룩업에 사용) |
| `nextCandidates[]` | object[] | ❌ | 다음 크롤 후보 — **워커는 사용 안함**, 무시 |
| `handoffPolicy` | object | ❌ | 사람-검토용 메타 |
| `explorationPolicy` | object | ❌ | 사람-검토용 메타 |
| `counts` | object | ❌ | 통계 |

**`actionCandidates[]`** (워커가 슬리밍 시 살리는 키 — `_slim_brief` 기준)

| 필드 | 타입 | 설명 |
|---|---|---|
| `nodeId` | string | 노드 식별자 (예: `"node-59"`) — 결과 step 의 `targetRef.nodeId` 로 그대로 사용됨 |
| `category` | string | `login | search | button | input | form | tab | modal | link | ...` |
| `purpose` | string | `auth_entry | search_submit | search_input | primary_cta | secondary_cta | form_submit | modal_open | tab_switch | ...` |
| `importance` | enum | `high | medium | low` |
| `interactionModel` | enum | `auth_required_action | form_interaction | static_action | deferred_dynamic_check` |
| `scenarioHints` | string[] | |
| `assertionHints` | string[] | summary 의 `assertionVocabulary` 부분집합 |
| `text` | string | 후보의 실제 텍스트 (없을 수 있음) |
| `group` | string | `header | main | aside | unknown | ...` |
| `targetUrl` | string | 클릭 시 이동 URL (있을 때만) |
| `autoScenarioEligible` | bool | **워커는 `true` 만 사용** |

> 추가 진단 필드(`candidateConfidence`, `confidenceBasis`, `reviewNeeded`, `exclusionReason`)는 Backend가 보존해도 무방하나 워커는 무시.
> 위 14필드 외에 워커 내부 화이트리스트에 없는 키도 모두 무시.

**`assertionTargets[]`** : `{ nodeId, category, tag, text, importance }`
**`elements[]`** : `{ nodeId, category, importance, text, purpose }` — 텍스트 매처(`toContainText` 등) value 자동 채우기에 사용됨

**예시 (실제 G마켓 홈 brief 일부 발췌, autoScenarioEligible=true 후보 위주)**

```json
{
  "briefVersion": "2.1",
  "jobId": "2026-04-24T03-52-12-4250617b",
  "page": {
    "url": "https://www.gmarket.co.kr/",
    "title": "G마켓 - 지금부터의 마켓",
    "hostname": "www.gmarket.co.kr",
    "normalizedPath": "/"
  },
  "pageReadiness": {
    "requiresWaitBeforeAssertions": false,
    "introPresent": false,
    "recommendedWaitMs": null
  },
  "actionCandidates": [
    {
      "nodeId": "node-59",
      "category": "login",
      "purpose": "auth_entry",
      "importance": "high",
      "interactionModel": "auth_required_action",
      "scenarioHints": ["auth_entry_flow"],
      "assertionHints": ["auth_redirected", "url_changed"],
      "autoScenarioEligible": true,
      "text": "로그인",
      "group": "unknown",
      "targetUrl": "https://signinssl.gmarket.co.kr/login/login?url=https%3A%2F%2Fwww.gmarket.co.kr%2F"
    },
    {
      "nodeId": "node-61",
      "category": "login",
      "purpose": "auth_entry",
      "importance": "high",
      "interactionModel": "auth_required_action",
      "scenarioHints": ["auth_entry_flow"],
      "assertionHints": ["auth_redirected", "url_changed"],
      "autoScenarioEligible": true,
      "text": "회원가입",
      "group": "unknown",
      "targetUrl": "https://sslmember2.gmarket.co.kr/Registration/MemberRegistrationBuyer"
    },
    {
      "nodeId": "node-15",
      "category": "search",
      "purpose": "search_submit",
      "importance": "high",
      "interactionModel": "form_interaction",
      "scenarioHints": ["search_flow"],
      "assertionHints": ["url_changed", "visible_content_changed"],
      "autoScenarioEligible": true,
      "group": "unknown"
    },
    {
      "nodeId": "node-300",
      "category": "button",
      "purpose": "primary_cta",
      "importance": "high",
      "interactionModel": "static_action",
      "scenarioHints": ["hero_banner_interaction"],
      "assertionHints": ["visible_content_changed"],
      "autoScenarioEligible": true,
      "text": "오늘드림",
      "group": "main"
    },
    {
      "nodeId": "node-37",
      "category": "button",
      "purpose": "secondary_cta",
      "importance": "high",
      "interactionModel": "static_action",
      "scenarioHints": ["cta_interaction"],
      "assertionHints": ["visible_content_changed"],
      "autoScenarioEligible": true,
      "text": "전체 카테고리",
      "group": "unknown"
    }
  ],
  "assertionTargets": [
    { "nodeId": "node-648", "category": "heading", "tag": "h2", "text": "G마켓 서비스", "importance": "low" }
  ],
  "elements": [
    { "nodeId": "node-15",  "category": "search", "importance": "high",   "purpose": "search_submit" },
    { "nodeId": "node-17",  "category": "input",  "importance": "medium", "purpose": "search_input" },
    { "nodeId": "node-37",  "category": "button", "importance": "high",   "text": "전체 카테고리", "purpose": "secondary_cta" },
    { "nodeId": "node-59",  "category": "login",  "importance": "high",   "text": "로그인",        "purpose": "auth_entry" },
    { "nodeId": "node-61",  "category": "login",  "importance": "high",   "text": "회원가입",      "purpose": "auth_entry" }
  ]
}
```

**주의사항**
- `autoScenarioEligible: false` 후보는 워커가 통째로 무시 — Backend가 사람 검토용으로 함께 보내도 무방하지만 시나리오 생성에는 반영되지 않음.
- 입력 합본(siteSummary + scenarioBrief 직렬화) 길이가 `max_input_chars`(기본 20000) 를 넘으면 워커가 `importance` 기준 자동 슬리밍 (`low` 먼저 제거 → 그래도 넘으면 `high` 우선 이진탐색).
- `nextCandidates`, `handoffPolicy`, `explorationPolicy`, `counts` 는 워커가 사용하지 않음. 크기 줄이기 위해 Backend 가 미리 빼고 보내는 편을 권장.

### 2-4. 출력 `result/scenarios.json` (QA Execution Contract)

**최상위 래퍼**

| 필드 | 타입 | 설명 |
|---|---|---|
| `jobId` | string | 요청의 `job_id` 와 동일 |
| `status` | `"completed"` \| `"failed"` | 추론 결과 |
| `ts` | int (epoch sec) | 결과 생성 시각 |
| `result` | object | QA Suite 본문 (status=completed 일 때) 또는 `{raw_output, parse_error:true}` |

**`result` (QA Suite) 구조**

| 필드 | 타입 | 설명 |
|---|---|---|
| `suiteId` | string | 스위트 식별자 |
| `title`, `description` | string | |
| `analysisContext.analysisJobId` | string | bref 의 `jobId` |
| `analysisContext.finalUrl` | string | bref 의 `page.url` |
| `analysisContext.pageTitle` | string | bref 의 `page.title` |
| `environment.baseURL` | string | `https://{rootHost}` |
| `environment.locale` | string | `ko-KR` |
| `environment.viewport` | object | `{width,height}` |
| `defaults.executionPolicy` | object | 실행 정책 (timeoutMs 등) |
| `defaults.safety` | object | 안전 플래그 |
| `scenarios[]` | object[] | 시나리오 배열 (1~5개) |

**`scenarios[]` 항목**

| 필드 | 타입 | 설명 |
|---|---|---|
| `scenarioId` | string | 시나리오 ID (예: `"GMARKET-AUTH-001"`) |
| `title` | string | Redis 에 노출할 제목 |
| `priority` | enum | `"P0"` \| `"P1"` \| `"P2"` |
| `tags` | string[] | `@smoke`, `@e2e`, `@regression`, `@authSensitive`, `@externalNavigation`, `@cta`, ... — summary 의 `scenarioClusters` 키에 대응 |
| `data` | object | 시나리오 데이터 (`${data.X}` 템플릿 참조용) |
| `preconditions[]` | step[] | 보통 `goto` 1개 (`url:"/"`) |
| `steps[]` | step[] | 본 단계 |

**Step 화이트리스트** (모델·정규화기가 강제)

- `step.type` (12종): `goto | click | fill | press | select | check | uncheck | waitFor | scrollToElement | scroll | expect | capture`
- `assertion.matcher` (13종): `toBeVisible | toBeHidden | toHaveText | toContainText | toHaveURL | toContainURL | toHaveValue | toHaveAttribute | toHaveCountGreaterThan | toSatisfyAny | textOrAriaStateChanged | toChangeFromStored | toHaveScrollYLessThanOrEqual`
- `expectedSignals[].type` (7종): `urlChanged | urlChangedOptional | domChanged | domChangedOptional | scrollChanged | networkRequest | elementVisible`
- `capture.kind` (10종): `text | innerText | textContent | value | attribute | aria | screenshot | visible | url | scrollY`

**예시 (성공) — 위 §2-2/§2-3 예시 입력에 대한 산출물**

```json
{
  "jobId": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44",
  "status": "completed",
  "ts": 1714300512,
  "result": {
    "suiteId": "GMARKET-HOMEPAGE-001",
    "title": "G마켓 메인 페이지 핵심 진입/CTA 검증",
    "description": "로그인 / 회원가입 진입, 검색 플로우, 주요 CTA 가시화를 검증하는 스위트",
    "analysisContext": {
      "analysisJobId": "2026-04-24T03-52-12-4250617b",
      "finalUrl": "https://www.gmarket.co.kr/",
      "pageTitle": "G마켓 - 지금부터의 마켓"
    },
    "environment": {
      "baseURL": "https://www.gmarket.co.kr",
      "locale": "ko-KR",
      "viewport": { "width": 1920, "height": 1080 }
    },
    "defaults": {
      "executionPolicy": {
        "stopOnFailure": false, "maxStepRetries": 1,
        "timeoutMs": 15000, "expectTimeoutMs": 5000,
        "captureOnFailure": true, "captureOnSuccess": false
      },
      "safety": {
        "allowExternalNavigation": false, "allowFileUpload": false,
        "allowDestructiveAction": false, "allowSensitiveAuthAction": false
      }
    },
    "scenarios": [
      {
        "scenarioId": "GMARKET-AUTH-001",
        "title": "로그인 버튼 가시성 검증",
        "priority": "P0",
        "tags": ["@smoke", "@authSensitive"],
        "data": {},
        "preconditions": [
          { "stepId": "pre-1", "type": "goto", "name": "메인 페이지 진입",
            "url": "/", "timeoutMs": 15000 }
        ],
        "steps": [
          { "stepId": "s1", "type": "waitFor", "name": "로그인 버튼 노출 대기",
            "targetRef": { "nodeId": "node-59" },
            "resolution": { "preferred": "analysisRef", "strict": false },
            "waitFor": { "kind": "visible" }, "timeoutMs": 5000 },
          { "stepId": "s2", "type": "expect", "name": "로그인 버튼 가시 검증",
            "assertion": {
              "matcher": "toBeVisible",
              "targetRef": { "nodeId": "node-59" },
              "resolution": { "preferred": "analysisRef", "strict": false }
            },
            "timeoutMs": 5000 }
        ]
      },
      {
        "scenarioId": "GMARKET-AUTH-002",
        "title": "회원가입 진입 클릭 후 URL 변경 검증",
        "priority": "P1",
        "tags": ["@regression", "@authSensitive"],
        "data": {},
        "preconditions": [
          { "stepId": "pre-1", "type": "goto", "name": "메인 페이지 진입",
            "url": "/", "timeoutMs": 15000 }
        ],
        "steps": [
          { "stepId": "s1", "type": "click", "name": "회원가입 클릭",
            "targetRef": { "nodeId": "node-61" },
            "resolution": { "preferred": "analysisRef", "strict": false },
            "expectedSignals": [{ "type": "urlChanged", "required": true }],
            "timeoutMs": 5000 },
          { "stepId": "s2", "type": "expect", "name": "회원가입 페이지 URL 검증",
            "assertion": { "matcher": "toContainURL", "value": "MemberRegistrationBuyer" },
            "timeoutMs": 5000 }
        ]
      },
      {
        "scenarioId": "GMARKET-SEARCH-003",
        "title": "검색 폼 제출 후 결과 페이지 이동",
        "priority": "P1",
        "tags": ["@e2e", "@search"],
        "data": { "keyword": "노트북" },
        "preconditions": [
          { "stepId": "pre-1", "type": "goto", "name": "메인 페이지 진입",
            "url": "/", "timeoutMs": 15000 }
        ],
        "steps": [
          { "stepId": "s1", "type": "fill", "name": "검색어 입력",
            "targetRef": { "nodeId": "node-17" },
            "resolution": { "preferred": "analysisRef", "strict": false },
            "input": { "valueTemplate": "${data.keyword}" },
            "timeoutMs": 5000 },
          { "stepId": "s2", "type": "click", "name": "검색 제출",
            "targetRef": { "nodeId": "node-15" },
            "resolution": { "preferred": "analysisRef", "strict": false },
            "expectedSignals": [{ "type": "urlChanged", "required": true }],
            "timeoutMs": 5000 },
          { "stepId": "s3", "type": "expect", "name": "검색 결과 URL 검증",
            "assertion": { "matcher": "toContainURL", "value": "/search" },
            "timeoutMs": 5000 }
        ]
      },
      {
        "scenarioId": "GMARKET-CTA-004",
        "title": "전체 카테고리 버튼 클릭 후 콘텐츠 변경 검증",
        "priority": "P1",
        "tags": ["@regression", "@cta"],
        "data": {},
        "preconditions": [
          { "stepId": "pre-1", "type": "goto", "name": "메인 페이지 진입",
            "url": "/", "timeoutMs": 15000 }
        ],
        "steps": [
          { "stepId": "s1", "type": "click", "name": "전체 카테고리 클릭",
            "targetRef": { "nodeId": "node-37" },
            "resolution": { "preferred": "analysisRef", "strict": false },
            "expectedSignals": [{ "type": "domChanged", "required": true }],
            "timeoutMs": 5000 },
          { "stepId": "s2", "type": "expect", "name": "전체 카테고리 영역 가시 검증",
            "assertion": {
              "matcher": "toBeVisible",
              "targetRef": { "nodeId": "node-37" },
              "resolution": { "preferred": "analysisRef", "strict": false }
            },
            "timeoutMs": 5000 }
        ]
      }
    ]
  }
}
```

**입력 → 출력 매핑 요약**
- `summary.site.jobId` (`"2026-04-24T03-52-12-..."`) = `bref.jobId` → `result.analysisContext.analysisJobId`
- `bref.page.url` → `result.analysisContext.finalUrl`
- `bref.page.title` → `result.analysisContext.pageTitle`
- `summary.site.rootHost` → `result.environment.baseURL` (https:// prefix)
- `bref.actionCandidates[].nodeId` → `result.scenarios[].steps[].targetRef.nodeId`
- `summary.functionalPatterns[].patternId` → `result.scenarios[].tags` (예: `auth-entry` → `@authSensitive`)
- `summary.executionNotes.authSensitivePatterns` → `defaults.safety.allowSensitiveAuthAction` 결정에 영향 (기본 false 유지)

**예시 (모델 출력 JSON 파싱 실패)**

```json
{
  "jobId": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44",
  "status": "failed",
  "ts": 1714300512,
  "result": {
    "raw_output": "여기 시나리오입니다:\n{ \"suiteId\": ...   ← 잘림",
    "parse_error": true
  }
}
```

### 2-5. `result/error.json` — 추론 실패 진단 (S3 fetch 실패, OOM 등)

| 필드 | 타입 | 설명 |
|---|---|---|
| `job_id` | string | |
| `error_code` | string | enum (§5 참조) |
| `message` | string | 사용자 노출 가능한 한 줄 요약 |
| `exception_type` | string | 예: `botocore.exceptions.ClientError` |
| `traceback` | string | 최대 4KB 까지 |
| `retry_count` | int | 현재까지 재시도 횟수 |
| `ts` | int | epoch sec |

**예시**

```json
{
  "job_id": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44",
  "error_code": "S3_FETCH_FAILED",
  "message": "summary.json 다운로드 실패 (NoSuchKey)",
  "exception_type": "botocore.exceptions.ClientError",
  "traceback": "Traceback (most recent call last):\n  File \"...\", ...",
  "retry_count": 2,
  "ts": 1714300333
}
```

---

## 3. Redis 명세

### 3-1. 키 / 자료형 / TTL

| 항목 | 값 |
|---|---|
| 키 | `qa:{job_id}` |
| 자료형 | **String (JSON 직렬화)** |
| TTL | `REDIS_TTL_SECONDS` (기본 86400 = 24h) |
| 인코딩 | UTF-8, `ensure_ascii=false` |
| Pub/Sub 채널 | `qa:events` |
| 갱신 방식 | 상태 전이 시 **전체 객체 덮어쓰기** (`SETEX`) — 부분 갱신 안함 |

### 3-2. Value 스키마 (status 별)

**공통 필드**

| 필드 | 타입 | 설명 |
|---|---|---|
| `job_id` | string | |
| `status` | enum | `queued` \| `running` \| `success` \| `fail` |
| `updated_at` | ISO8601 UTC | 마지막 상태 갱신 시각 |

#### A. `queued` — Backend 가 SQS 송신 직후 기록

| 필드 | 타입 | 설명 |
|---|---|---|
| `queued_at` | ISO8601 | 큐 투입 시각 |
| `summary_s3_url` | s3://... | (선택) 디버깅용 |
| `bref_s3_url` | s3://... | (선택) |

**예시**
```json
{
  "job_id": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44",
  "status": "queued",
  "updated_at": "2026-04-28T10:30:00Z",
  "queued_at": "2026-04-28T10:30:00Z",
  "summary_s3_url": "s3://autoqa-artifacts-prod/jobs/8b4e7c2a-.../summary.json",
  "bref_s3_url":    "s3://autoqa-artifacts-prod/jobs/8b4e7c2a-.../bref.json"
}
```

#### B. `running` — 워커가 추론 시작 시

| 필드 | 타입 | 설명 |
|---|---|---|
| `started_at` | ISO8601 | 추론 시작 시각 |
| `worker_id` | string | EC2 instance id |

**예시**
```json
{
  "job_id": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44",
  "status": "running",
  "updated_at": "2026-04-28T10:31:32Z",
  "started_at": "2026-04-28T10:31:32Z",
  "worker_id": "i-0abc123def456789"
}
```

#### C. `success` — 결과 업로드 + 상태 갱신 완료

| 필드 | 타입 | 설명 |
|---|---|---|
| `started_at` | ISO8601 | |
| `completed_at` | ISO8601 | |
| `result_s3_url` | s3://... | 결과 JSON 위치 |
| `suite_id` | string | `result.suiteId` |
| `scenario_count` | int | `result.scenarios.length` |
| `scenario_titles[]` | object[] | 시나리오 요약 (아래 키만) |
| `stats.inference_seconds` | float | |
| `stats.tokens_generated` | int | |

`scenario_titles[]` 항목: `{ scenario_id, title, priority }`
**본문(steps 등)은 절대 포함하지 않는다 — Redis는 포인터 + 요약 전용.**

**예시**
```json
{
  "job_id": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44",
  "status": "success",
  "updated_at": "2026-04-28T10:35:12Z",
  "started_at": "2026-04-28T10:31:32Z",
  "completed_at": "2026-04-28T10:35:12Z",
  "result_s3_url": "s3://autoqa-artifacts-prod/jobs/8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44/result/scenarios.json",
  "suite_id": "GMARKET-HOMEPAGE-001",
  "scenario_count": 4,
  "scenario_titles": [
    { "scenario_id": "GMARKET-AUTH-001",   "title": "로그인 버튼 가시성 검증",                      "priority": "P0" },
    { "scenario_id": "GMARKET-AUTH-002",   "title": "회원가입 진입 클릭 후 URL 변경 검증",           "priority": "P1" },
    { "scenario_id": "GMARKET-SEARCH-003", "title": "검색 폼 제출 후 결과 페이지 이동",              "priority": "P1" },
    { "scenario_id": "GMARKET-CTA-004",    "title": "전체 카테고리 버튼 클릭 후 콘텐츠 변경 검증",   "priority": "P1" }
  ],
  "stats": {
    "inference_seconds": 47.3,
    "tokens_generated": 1820
  }
}
```

#### D. `fail` — 처리 실패

| 필드 | 타입 | 설명 |
|---|---|---|
| `started_at` | ISO8601 | (있을 수도/없을 수도) |
| `failed_at` | ISO8601 | |
| `error.code` | string | enum (§5) |
| `error.message` | string | 사용자 노출 한 줄 |
| `error.retry_count` | int | |
| `error_s3_url` | s3://... | (선택) error.json 위치 |

**예시**
```json
{
  "job_id": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44",
  "status": "fail",
  "updated_at": "2026-04-28T10:33:00Z",
  "started_at": "2026-04-28T10:31:32Z",
  "failed_at":  "2026-04-28T10:33:00Z",
  "error": {
    "code": "MODEL_TIMEOUT",
    "message": "추론 시간 초과 (>120s)",
    "retry_count": 2
  },
  "error_s3_url": "s3://autoqa-artifacts-prod/jobs/8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44/result/error.json"
}
```

### 3-3. Pub/Sub 채널 `qa:events`

워커는 **상태 전이마다 1회 PUBLISH**. 페이로드는 최소화 — 상세는 `qa:{job_id}` 키에서 조회.

**메시지 형식**

| 필드 | 타입 | 설명 |
|---|---|---|
| `job_id` | string | |
| `status` | enum | `running` \| `success` \| `fail` |
| `ts` | int (epoch sec) | |

**예시**
```json
{ "job_id": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44", "status": "running", "ts": 1714300292 }
{ "job_id": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44", "status": "success", "ts": 1714300512 }
{ "job_id": "8b4e7c2a-1f3d-4c91-9a55-6b2e0d8c1f44", "status": "fail",    "ts": 1714300380 }
```

> Backend 는 `SUBSCRIBE qa:events` → 이벤트 수신 시 `GET qa:{job_id}` 로 디테일 조회 → 사용자 소켓에 push.
> Pub/Sub 미사용 시 Backend 가 직접 `GET qa:{job_id}` 폴링 (간단하지만 지연·부하 존재).

---

## 4. 환경변수 (워커 컨테이너)

| 이름 | 예시 | 설명 |
|---|---|---|
| `SQS_AI_URL` | `https://sqs.ap-northeast-2.amazonaws.com/.../ai-queue` | 입력 큐 |
| `AWS_REGION` | `ap-northeast-2` | |
| `S3_RESULT_BUCKET` | `autoqa-artifacts-prod` | 결과 업로드 기본 버킷 |
| `REDIS_HOST` / `REDIS_PORT` | `10.0.x.x` / `6379` | 외부 EC2 |
| `REDIS_PASSWORD` | (옵션) | |
| `REDIS_TTL_SECONDS` | `86400` | |
| `REDIS_PUBSUB_CHANNEL` | `qa:events` | |
| `BASE_MODEL_PATH` | `/app/models/base/gemma4` | EBS, base 모델 |
| `LORA_PATH` | `/app/models/lora/gemma4-stage3-v1-adapter` | 이미지 내부, 1차 MVP LoRA |
| `MAX_NEW_TOKENS` | `4096` | |
| `MAX_INPUT_CHARS` | `20000` | 입력 슬리밍 임계 |
| `IDLE_TIMEOUT_SEC` | `900` | 큐 빈 상태 15분 → self-Stop |
| `HF_TOKEN` | (최초 1회) | base 모델 다운로드용 |

---

## 5. 에러 코드

| code | 설명 | SQS 재시도 |
|---|---|---|
| `S3_FETCH_FAILED` | summary/bref 다운로드 실패 | ✅ |
| `INVALID_INPUT` | 입력 JSON 파싱/스키마 오류 | ❌ (DLQ 직행 권장) |
| `MODEL_LOAD_FAILED` | base 또는 LoRA 로드 실패 | ✅ |
| `MODEL_TIMEOUT` | 추론 시간 초과 | ✅ |
| `OOM` | GPU 메모리 부족 | ⚠️ (옵션 축소 후) |
| `S3_UPLOAD_FAILED` | 결과 업로드 실패 | ✅ |
| `UNKNOWN` | 그 외 | ✅ |

---

## 6. 시퀀스 예시 (전 구간 타임라인)

```
T+0.0s   Backend  PUT s3://.../summary.json, bref.json
T+0.1s   Backend  SETEX qa:8b4e... {status:"queued", ...}
T+0.2s   Backend  SQS SendMessage(ai-queue, {job_id:8b4e..., s3_urls...})
T+0.5s   EventBridge → Lambda(ai-starter) → ec2:StartInstances

(이미 EC2 가 켜져 있으면 ↓ 까지 ~1초)
T+45s    EC2 부팅 완료, docker compose up, 모델 로드 (이미 EBS 캐시됨, 1~2분)
T+90s    워커  SQS ReceiveMessage 성공
T+90s    워커  SETEX qa:8b4e... {status:"running", started_at:..., worker_id:i-0abc...}
         워커  PUBLISH qa:events {job_id, status:"running", ts}
T+91s    워커  GET s3://.../summary.json, bref.json
T+92s    워커  preprocess → prompt → generate → normalize_qa_output
T+340s   워커  PUT s3://.../result/scenarios.json
T+341s   워커  SETEX qa:8b4e... {status:"success", result_s3_url, suite_id, scenario_titles[], stats}
         워커  PUBLISH qa:events {job_id, status:"success", ts}
         워커  SQS DeleteMessage
T+341s   Backend  qa:events 수신 → GET qa:8b4e... → 사용자 소켓 push
T+342s   Backend  GET s3://.../result/scenarios.json → DB 저장
...
T+15min  큐 빈 상태 15분 지속 → 워커가 ec2:StopInstances 자기 자신 호출
```

---

## 7. 구현 체크리스트

**Backend**
- [ ] `job_id` 발급 (UUIDv4)
- [ ] `summary.json` / `bref.json` 을 §2-2/2-3 스키마로 S3 업로드
- [ ] `SETEX qa:{job_id} {status:"queued",...}`
- [ ] `SQS SendMessage(ai-queue)` (§1-2 형식 준수)
- [ ] `SUBSCRIBE qa:events` 또는 `GET qa:{job_id}` 폴링
- [ ] `success` 수신 시 `result_s3_url` 다운로드 → DB 저장
- [ ] `fail` 수신 시 사용자에게 에러 코드 매핑된 메시지 노출

**AI 워커**
- [ ] SQS long-poll 루프 (`MaxNumberOfMessages=1`, `WaitTimeSeconds=20`)
- [ ] 부팅 1회: base(EBS) + `gemma4-stage3-v1-adapter` LoRA 로드
- [ ] idempotency: `qa:{job_id}.status == "success"` 면 즉시 `DeleteMessage`
- [ ] `running` / `success` / `fail` 각 단계마다 `SETEX` + `PUBLISH qa:events`
- [ ] 성공 시에만 `DeleteMessage`
- [ ] SIGTERM 안전 종료
- [ ] idle 15분 시 self-Stop (`ec2:StopInstances`)

**Infra (확인용)**
- [ ] `ai-queue` + `ai-queue-dlq` (maxReceiveCount=3)
- [ ] `ai-starter` Lambda (큐에 메시지 발생 시 EC2 Start)
- [ ] EC2 IAM Role: `sqs:Receive/DeleteMessage`, `s3:GetObject/PutObject`, `ec2:StopInstances`(self), `ssm:*`
- [ ] EBS 마운트: `/app/models/base/gemma4`
- [ ] ECR 이미지에 `models/lora/gemma4-stage3-v1-adapter` 포함
- [ ] Redis 보안그룹: AI EC2 ↔ Redis EC2 6379 허용
