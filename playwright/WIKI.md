# Playwright 분석 / QA 실행 엔진 — 구조 가이드

이 문서는 `playwright/src` 하위의 분석(qa-analysis) + 실행(qa-execution) 엔진의 현재 구조와 주요 파일을 정리한다.

> 마지막 업데이트: 2026-05-22 — Raw/DSL 산출물, Codegen 학습 후보, auth-domain 분석 예외, QA 스크린샷 annotation 반영.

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
│  └─ training/                 # Codegen action 추출, selector 매칭, A급 후보 저장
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
    └─ pageReadiness.introOverlay, actionCandidates, assertionTargets, functionalPaths 포함
12. compactOutput.buildAnalysisSummary / siteAnalysisSummary
    └─ analysis-summary.json, site-summary.json 산출
```

### 2-2. BFS 크롤 (`crawl/crawlRunner.js`)

- 1개 브라우저 재사용, 페이지마다 새 context
- `MAX_PARALLEL_PAGES` (frontier 단위) / `MAX_PARALLEL_TRIGGERS` (트리거 단위) 환경변수
- `graph/graphModel.computePageIdentity` 가 hostname 정확 일치 + path 정규화로 dedup
- `crawl/authBootstrap.js` 가 로그인 도메인 휴리스틱 + 예외 허용
- root host 밖이라도 `login`, `auth`, `sso`, `nid` 등 인증 목적지로 판정되면 `scopeException: auth_domain` 으로 1단계 분석을 허용
- auth-domain 예외 페이지는 추가 탐색을 확장하지 않고 해당 로그인/인증 화면만 분석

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
5. **selfHealing** — 분석 selector가 깨진 경우 live DOM identity score로 후보를 재탐색

`locatorFallback` 은 Codegen action sequence에서 생성된 synthetic `codegen:*` nodeId도 지원한다. 이 경우 validator는 analysisRef page-context 검증을 건너뛰고 실행 시 fallback locator로 대상 요소를 찾는다.

### 3-5. 스텝 스크린샷 annotation

`runScenario.js` 의 `captureStepScreenshot` 은 실패 스텝뿐 아니라 성공한 상호작용/검증 스텝에도 설명 overlay를 주입한다.

- 적용 대상: `click`, `fill`, `select`, `check`, `uncheck`, `press`, `capture`, `scrollToElement`, `expect`, `expectedSignals` 보유 스텝
- 스크린샷에는 상단/하단 설명 배너와 대상 요소 하이라이트가 포함된다.
- `fill` 값은 보안상 표시하지 않고, `expect` 는 matcher, 기대값, 실제값을 짧게 표시한다.
- artifact metadata에는 `explanation`, `annotated`, `highlighted` 가 기록된다.
- 대상이 viewport 상단에 있으면 배너를 하단에 배치해 하이라이트를 가리지 않는다.
- 비활성화: `QA_STEP_SCREENSHOT_OVERLAY=false` 또는 suite/scenario policy `stepScreenshotOverlay:false`.

자세한 검수 기준은 `docs/qa-screenshot-annotations.md` 를 참고한다.

### 3-6. 인트로 / 페이지 안정화 (`runtime/waitForIntroMedia.js`)

- PHASE A: introOverlay 결정적 대기
  - 분석 리포트의 `pageReadiness.introOverlay.present:false` 면 PHASE A 자체 스킵
- PHASE B: 텍스트 + interactive + DOM mutation + URL quiet window (H1, 2026-04-24)
  - URL 이 `urlQuietMs`(기본 800ms / 인트로 없으면 500ms) 동안 변화 없어야 ready

### 3-7. 에러 코드 (`errors/errorCodes.js`)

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
| `QA_STEP_FOCUS_OVERLAY` | false | 실행 중 비디오용 focus overlay 표시 |
| `QA_STEP_SCREENSHOT_OVERLAY` | true | 성공 스텝 스크린샷 설명/하이라이트 overlay 표시 |
| `CHROME_PATH` | (없음) | system Chromium 경로 |
| `OUTPUT_MODE` | compact | compact \| debug |

---

## 5. 산출물

```
outputs/{jobId}/
├─ final-report.json        # compact 모드 페이지 분석 결과
├─ analysis-raw-v2.json     # Raw JSON v2 계약 산출물
├─ analysis-dsl.json        # DSL v1 JSON-compatible 산출물
├─ analysis-dsl.yaml        # AI/사람 전달용 DSL v1
├─ analysis-summary.json    # AI/사람 검토용 compact 분석 요약
├─ site-summary.json        # BFS 모드 사이트 패턴 요약
├─ baseline.png
├─ baseline-annotated.png
├─ initial-stabilization.json
└─ pages/{pageIdx}_{slug}/   # BFS 모드: 페이지별 분석 산출물
  ├─ final-report.json
  └─ analysis-summary.json

# legacy/debug cleanup 대상: 현재 정상 산출물로 보지 않음
outputs/{jobId}/pages/{pageIdx}_{slug}/trigger-results/
├─ {triggerId}-after.png
├─ {triggerId}-annotated.png
└─ {triggerId}-diff-debug.json

outputs/training/{datasetId}/a-grade-candidates/{sampleId}/
├─ source-codegen.spec.ts
├─ action-sequence.dsl.json
├─ selector-match-report.json
├─ suite.json
├─ analysis-raw-v2.json
├─ analysis-dsl.json
├─ analysis-dsl.yaml
├─ conversion-report.json
├─ suite-validation.json
├─ execution/suite-report.json
├─ manifest.json
└─ training-pair.json

outputs/qa-runs/{runId}/
├─ {scenarioSafeId}/
│  ├─ result.json            # 시나리오 리포트 (errorClassification 포함)
│  ├─ {step}.png             # 캡처 (성공 click/expect 등은 설명 + 하이라이트 포함)
│  └─ video.webm             # record=true 일 때
└─ ...
```

---

## 6. 최근 변경 (2026-05-22)

- **S1**: `analysis-raw-v2`, `analysis-dsl`, `training-pair`, `codegen-action-sequence` schema 추가
- **S2**: 단일 분석/BFS 크롤에서 Raw JSON v2와 DSL JSON/YAML 산출
- **S3**: Codegen 샘플 빌더 UI와 `/training/codegen/*` API 추가, 초안 자동 저장 및 도메인별 bundle 지원
- **S4**: `/qa/validate`, `/qa/run` 이 `codegen-action-sequence` 입력을 `suite.json` 으로 자동 변환
- **S5**: auth/login 도메인 예외 탐색과 Naver 로그인 우선순위 보정
- **S6**: hidden CAPTCHA 준비 필드를 visible challenge로 오판하지 않도록 수정
- **S7**: locatorFallback, selectors/locators 호환, self-healing 후보 상세 리포트 보강
- **S8**: 성공한 QA click/fill/expect 스텝 스크린샷에 설명 배너와 대상 하이라이트 추가

## 7. 이전 변경 (2026-04-24)

- **H1**: `waitForIntroMedia` 에 URL quiet window (기본 800ms) 추가 — SPA 라우팅/리다이렉트 중 ready 오판 방지
- **H2**: `normalizePlaywrightError` 에 `auth_required` / `render_unstable` / `out_of_scope` 패턴 매핑 추가
- **H3**: `buildExecutionContext` 가 `page.on('dialog')` 자동 등록 / `executeClickStep` 이 `context.waitForEvent('page')` 로 새 탭 감지 후 닫고 URL 로깅
- **M1**: `parallelTriggerRunner` 워커가 컨텍스트를 재사용 (`TRIGGER_REUSE_CONTEXT=false` 로 비활성화 가능)
- **M2**: `compactOutput.buildAnalysisSummary` / `siteAnalysisSummary` 흐름 — `analysis-summary.json`, `site-summary.json` 산출
- **M3**: `defaultsResolver` 에 `runType` 프로파일 + `applySelection` 추가, `runScenarioSuite` 가 `runType` / `selection` 인자 지원
- **L1**: `target-resolution/resolveInFrames.js` 신규 — `page.frames()` 순회 fallback

---

## 8. 알려진 한계

- 트리거 컨텍스트 재사용은 navigation 발생 시 baseUrl 재진입 비용 발생 (그래도 fresh-context 비용보다 저렴)
- `frameLocator` 는 cross-origin iframe 의 일부 셀렉터 전략에서 제한적일 수 있음
- 그래프 시각화는 아직 D3.js 기반 인터랙션이 완전하지 않음 (L2 미적용)
- 영문 long-form 주석이 일부 파일에 남아 있어 가독성 정리 필요
