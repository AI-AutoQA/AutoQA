# Playwright 분석 / QA 실행 엔진 — 구조 가이드

이 문서는 `playwright/src` 하위의 분석(qa-analysis) + 실행(qa-execution) 엔진의 현재 구조와 주요 파일을 정리한다.

> 마지막 업데이트: 2026-04-24 — `web.md` 의 9개 개선 항목 적용 후 갱신..

---

## 1. 디렉터리 개요

```
playwright/src/
├─ index.js                     # 진입점 (라우팅 등)
├─ routes/                      # HTTP 라우트
├─ core/
│  ├─ shared/                   # popupDismisser, concurrencyPool 등 공통 유틸
│  ├─ qa-analysis/              # 페이지 분석 + BFS 크롤
│  │  ├─ runAnalysis.js         # 단일 페이지 분석 오케스트레이션
│  │  ├─ browser.js             # Playwright 브라우저/컨텍스트 헬퍼
│  │  ├─ phase1/                # 정적 추출 + 동적 트리거 + compact 모델
│  │  ├─ phase3/                # next-queue 빌드 (preflight, normalizeUrl)
│  │  ├─ graph/                 # 페이지 식별 + 그래프 모델
│  │  ├─ crawl/                 # BFS 크롤 + auth bootstrap
│  │  └─ ...
│  └─ qa-execution/             # 시나리오 실행
│     ├─ runScenarioSuite.js    # 스위트 실행 오케스트레이션 (병렬 시나리오)
│     ├─ runScenario.js         # 단일 시나리오 실행
│     ├─ defaultsResolver.js    # runType / executionPolicy 머지
│     ├─ buildExecutionContext.js  # browser / context / dialog 핸들러
│     ├─ scenarioLoader.js      # suite + 분석리포트 로더
│     ├─ steps/                 # step 타입별 executor
│     ├─ assertions/            # 어서션 매처 레지스트리
│     ├─ target-resolution/     # nodeId → Locator 해석
│     ├─ runtime/               # waitForIntroMedia, runtimeState
│     ├─ signals/               # urlChanged, networkRequest 등 신호
│     ├─ report/                # buildRunReport, buildSummary
│     └─ errors/                # errorCodes + normalizePlaywrightError
```

---

## 2. 분석 엔진 흐름

### 2-1. 단일 페이지 분석 (`runAnalysis.js`)

```
1. navigate (browser → context → page → goto)
2. pageStabilizer       — 모달 / 쿠키 배너 / autoplay 미디어 dismiss
3. introOverlayDetector — 인트로 비디오/캔버스 탐지 + dismiss
4. installMutationTracker
5. extractStaticNodes   — DOM raw 추출
6. classifyNodes        — 카테고리 분류
7. labelFilter          — QA 의미 있는 요소만 추림
8. autoDynamicDetector  — 캐러셀/티커 등 background 영역 식별
9. discoverTriggerCandidates
10. parallelTriggerRunner
    └─ 워커별 컨텍스트 재사용 (M1, 2026-04-24 적용)
       env: TRIGGER_REUSE_CONTEXT=false 로 끌 수 있음
11. compactOutput.buildCompactReport
    └─ pageReadiness.introOverlay 섹션 포함
12. compactOutput.buildScenarioBrief (M2, 2026-04-24 적용)
    └─ scenario-brief.json 별도 파일
```

### 2-2. BFS 크롤 (`crawl/crawlRunner.js`)

- 1개 브라우저 재사용, 페이지마다 새 context
- `MAX_PARALLEL_PAGES` (frontier 단위) / `MAX_PARALLEL_TRIGGERS` (트리거 단위) 환경변수
- `graph/graphModel.computePageIdentity` 가 hostname 정확 일치 + path 정규화로 dedup
- `crawl/authBootstrap.js` 가 로그인 도메인 휴리스틱 + 예외 허용

---

## 3. QA 실행 엔진 흐름

### 3-1. 스위트 실행 (`runScenarioSuite.js`)

```
1. validateSuite
2. resolveDefaults
   └─ runType (smoke/regression/full/e2e) 프로파일 머지 (M3, 2026-04-24)
3. applySelection
   └─ scenarioIds > selection.tags > runType 자동 필터
4. launchBrowser (1회)
5. processWithConcurrency
   └─ 시나리오마다 createScenarioContext (새 context)
       └─ page.on('dialog', dismiss) 자동 등록 (H3, 2026-04-24)
       └─ runScenario
           └─ executeStep × N
6. buildSuiteReport
```

### 3-2. runType 프로파일 (M3)

| runType | timeoutMs | retryCount | stopOnFailure | 병렬 |
|---------|-----------|------------|---------------|-----|
| smoke      | 8 000 | 0 | true  | 4 |
| regression | 10 000 | 1 | false | 2 |
| full       | 12 000 | 2 | false | 2 |
| e2e        | 20 000 | 0 | true  | 1 |

- `suite.runType` 또는 API `runType` 인자로 지정
- `suite.defaults.executionPolicy` / `scenarioOverrides` 가 항상 우선

### 3-3. step executor 와 신호

`steps/executeStep.js` 가 step.type 별로 분기:

| step.type | 파일 |
|-----------|------|
| goto       | `executeGotoStep.js` |
| click      | `executeClickStep.js` (popup `waitForEvent('page')` 자동 감지 — H3) |
| fill       | `executeFillStep.js` |
| press      | `executePressStep.js` |
| select / check / uncheck | `executeSelectStep.js`, `executeCheckStep.js`, `executeUncheckStep.js` |
| scroll / scrollToElement | `executeScrollStep.js`, `executeScrollToElementStep.js` |
| waitFor    | `executeWaitForStep.js` |
| capture    | `executeCaptureStep.js` |
| expect     | `executeExpectStep.js` |

신호 (`signals/`):
- `observeUrlChanged.js` — `page.waitForURL` 기반
- `observeDomChanged.js`
- `observeNetworkRequest.js`
- `observeScrollChanged.js`

### 3-4. target-resolution 순서

`target-resolution/resolveTarget.js`:

1. **analysisRef** — `nodeId` 로 분석 리포트 elementMap 조회
2. **bboxCoordinate** — analysisRef 내부에서 자동 폴백
3. **locatorFallback** — 스텝에 선언된 fallback selectors
4. **iframe frameLocator** — page.frames() 순회 (L1, 2026-04-24)

### 3-5. 인트로 / 페이지 안정화 (`runtime/waitForIntroMedia.js`)

- PHASE A: introOverlay 결정적 대기
  - 분석 리포트의 `pageReadiness.introOverlay.present:false` 면 PHASE A 자체 스킵
- PHASE B: 텍스트 + interactive + DOM mutation + URL quiet window (H1, 2026-04-24)
  - URL 이 `urlQuietMs`(기본 800ms / 인트로 없으면 500ms) 동안 변화 없어야 ready

### 3-6. 에러 코드 (`errors/errorCodes.js`)

| 코드 | 트리거 패턴 |
|------|------------|
| `target_not_found` | "no element", "not found", "failed to find" |
| `target_not_visible` | "not visible", "hidden", "not attached" |
| `timeout` | "Timeout", "waiting for" |
| `assertion_failed` | (default) |
| `navigation_blocked` | "Navigation", "net::ERR" |
| `out_of_scope` | "cross-origin", "denied by scope" (2026-04-24 추가) |
| `auth_required` | 401/403, "requires login" (2026-04-24 추가) |
| `context_destroyed` | "context was destroyed", "Target closed" |
| `render_unstable` | "unstable", "hydrat", "still mutating" (2026-04-24 추가) |
| `modal_blocked` | "intercepts pointer events" |
| `capture_failed` | (수동 분류) |
| `unsupported_step` / `unsupported_matcher` | 스키마 검증 실패 |

`report/buildSummary.js` 가 `errorClassification` 으로 코드별 카운트 집계.

---

## 4. 환경변수

| 변수 | 기본값 | 의미 |
|------|--------|------|
| `MAX_PAGES` | 20 | BFS 최대 페이지 수 |
| `MAX_DEPTH` | 5 | BFS 최대 depth |
| `MAX_PARALLEL_PAGES` | 3 | frontier level 동시 분석 페이지 수 |
| `MAX_PARALLEL_TRIGGERS` | 4 | 트리거 후보 동시 실행 |
| `MAX_PARALLEL_PREFLIGHT_CHECKS` | 8 | preflight HTTP 동시 검사 |
| `TRIGGER_REUSE_CONTEXT` | true | 워커 컨텍스트 재사용 (false 로 끌 수 있음) |
| `TRIGGER_SETTLE_MAX_MS` | 5000 | 트리거 mutation settle 최대 |
| `TRIGGER_QUIET_MS` | 600 | mutation quiet 인정 시간 |
| `QA_MAX_PARALLEL_SCENARIOS` | 1 | 시나리오 동시 실행 |
| `CHROME_PATH` | (없음) | system Chromium 경로 |
| `OUTPUT_MODE` | compact | compact \| debug |

---

## 5. 산출물

```
outputs/{jobId}/
├─ final-report.json        # compact 모드 페이지 분석 결과
├─ scenario-brief.json      # AI 시나리오 생성용 요약 (M2)
├─ baseline.png
├─ baseline-annotated.png
├─ trigger-results/
│  ├─ {triggerId}-after.png
│  ├─ {triggerId}-annotated.png
│  └─ {triggerId}-diff-debug.json
├─ initial-stabilization.json
└─ pages/{pageIdx}_{slug}/   # BFS 모드: 페이지별 분석 산출물

outputs/qa-runs/{runId}/
├─ {scenarioSafeId}/
│  ├─ result.json            # 시나리오 리포트 (errorClassification 포함)
│  ├─ {step}.png             # 캡처
│  └─ video.webm             # record=true 일 때
└─ ...
```

---

## 6. 최근 변경 (2026-04-24)

- **H1**: `waitForIntroMedia` 에 URL quiet window (기본 800ms) 추가 — SPA 라우팅/리다이렉트 중 ready 오판 방지
- **H2**: `normalizePlaywrightError` 에 `auth_required` / `render_unstable` / `out_of_scope` 패턴 매핑 추가
- **H3**: `buildExecutionContext` 가 `page.on('dialog')` 자동 등록 / `executeClickStep` 이 `context.waitForEvent('page')` 로 새 탭 감지 후 닫고 URL 로깅
- **M1**: `parallelTriggerRunner` 워커가 컨텍스트를 재사용 (`TRIGGER_REUSE_CONTEXT=false` 로 비활성화 가능)
- **M2**: `compactOutput.buildScenarioBrief` 신규 — `scenario-brief.json` 별도 산출
- **M3**: `defaultsResolver` 에 `runType` 프로파일 + `applySelection` 추가, `runScenarioSuite` 가 `runType` / `selection` 인자 지원
- **L1**: `target-resolution/resolveInFrames.js` 신규 — `page.frames()` 순회 fallback

---

## 7. 알려진 한계

- 트리거 컨텍스트 재사용은 navigation 발생 시 baseUrl 재진입 비용 발생 (그래도 fresh-context 비용보다 저렴)
- `frameLocator` 는 cross-origin iframe 의 일부 셀렉터 전략에서 제한적일 수 있음
- 그래프 시각화는 아직 D3.js 기반 인터랙션이 완전하지 않음 (L2 미적용)
- 영문 long-form 주석이 일부 파일에 남아 있어 가독성 정리 필요
