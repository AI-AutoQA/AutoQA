# 📌 AI 기반 탐색형 QA 플랫폼 - 오늘 정리 (2026-04-24)

## 1️⃣ Playwright 아키텍처 10문 10답 — 현재 코드베이스 준수 현황 점검

---

### Q1. 느린 가장 큰 이유가 "동적 후보군마다 새 브라우저/새 페이지를 계속 띄우는 것"인가?

**개념 답변:** 그렇다. 브라우저 컨텍스트는 가볍다고 하지만 매 후보마다 새 컨텍스트+새 페이지+새 내비게이션을 반복하면 비용이 누적된다.

**현재 코드 상태: ⚠️ 부분 준수**

- `triggerRunner.js` 는 동적 후보군(트리거 후보) 탐색 시 **매 후보마다 `createFreshContext` → `newPage` → `navigateTo` 를 반복**한다.
- `parallelTriggerRunner.js` 가 병렬로(기본 4 workers) 실행해 절대 시간은 줄였지만, 후보 수만큼 context 가 생성되는 구조는 유지된다.
- QA 실행(`runScenarioSuite.js`) 쪽은 **브라우저를 run 단위로 1개 재사용**하며 context 는 시나리오 단위로 분리 — 이 부분은 올바르다.

```
[분석 엔진] triggerRunner.js
  후보 N개 → N × (createFreshContext + newPage + goto) ← 개선 여지 있음

[QA 실행기] runScenarioSuite.js
  browser 1개 → 시나리오마다 createScenarioContext → ✅ 적절한 구조
```

---

### Q2. 동적 후보군 탐색은 새 창 없이 기존 창에서 계속 해도 되나?

**개념 답변:** 탐색 목적(DOM 파싱, href 수집, 스크롤 기반 노출 확인)이라면 같은 페이지 재사용이 맞다. 단, 고위험 상호작용만 격리.

**현재 코드 상태: ❌ 미준수**

- `triggerRunner.js` 는 탐색 목적임에도 매번 새 컨텍스트로 격리 실행한다.
- DOM 구조 파악이나 링크 수집 같은 **읽기 위주 분석**은 같은 페이지를 재사용해도 충분하다.
- 개선 방향: 클릭이 필요한 후보만 격리하고, 나머지는 현재 basePage 에서 evaluate 로 처리.

---

### Q3. QA 실행도 시나리오마다 새 창을 띄우지 말고 한 페이지에서 돌려도 되나?

**개념 답변:** 같은 시나리오 내부 step 은 같은 page 재사용. 서로 다른 시나리오끼리는 context reset.

**현재 코드 상태: ✅ 준수**

- `runScenarioSuite.js`: 브라우저 1개 재사용, 시나리오 단위로 `createScenarioContext` (새 context + 새 page)
- 같은 시나리오의 step 들은 `ctx.page` 를 공유해서 이어서 실행
- 쿠키/localStorage 오염이 시나리오 간에 전파되지 않는다

---

### Q4. 어떤 단위로 재사용하는 게 제일 좋나?

**개념 답변:**
- 브라우저: run 단위 1개 유지
- 컨텍스트: 시나리오 묶음(기능 흐름) 단위
- 페이지: 같은 시나리오 내 step 들이 공유

**현재 코드 상태: ✅ QA 실행기 준수 / ⚠️ 분석 엔진 부분 미준수**

| 단위 | QA 실행기 | 분석 엔진(트리거) |
|------|----------|----------------|
| 브라우저 | ✅ 1개 재사용 | ✅ 1개 재사용 |
| 컨텍스트 | ✅ 시나리오 단위 | ❌ 후보 단위 |
| 페이지 | ✅ step 간 공유 | ❌ 후보 단위 |

---

### Q5. 새 URL/모달/탭 상호작용이 잘 탐지되지 않는 건 왜인가?

**개념 답변:** SPA hydration 문제. 요소가 보여도 이벤트 리스너가 아직 붙지 않았을 수 있다. "보였다 = 상호작용 가능"으로 너무 빨리 판단하는 것이 원인.

**현재 코드 상태: ⚠️ 부분 준수**

- `waitForIntroMedia.js` 의 PHASE B 가 텍스트 안정화 + mutation quiet 으로 hydration 을 간접 감지한다 — 좋은 접근이지만 완전하지는 않다.
- `executeClickStep.js` 등에서 클릭 전 요소의 `isEnabled` / `isEditable` 같은 hydration 상태를 별도로 확인하는 코드는 없다.
- `waitForIntroMedia` 가 `minInteractiveElements=0`(인트로 없을 때) 으로 설정되어 있어 interactive 요소 수를 무시하고 ready 로 판단할 수 있다.

---

### Q6. 새 URL 이동은 어떻게 더 안정적으로 잡아야 하나?

**개념 답변:** `page.waitForURL()` 로 기대 URL 패턴을 직접 기다려야 한다. "클릭 후 2초 대기"보다 훨씬 정확하다.

**현재 코드 상태: ✅ 준수**

- `observeUrlChanged.js`: `page.waitForURL(url => url.href !== urlBefore, { timeout })` — 클릭 전에 promise 를 등록하고 클릭 후 resolve 대기
- `builtInMatchers.js`: `urlContains` 어서션에서도 `page.waitForURL(url => url.href.includes(value), { timeout })` 사용
- step JSON 의 `expectedSignals.urlChanged` 가 이 observer 와 연결되어 있다

---

### Q7. 새 탭이나 팝업은 어떻게 잡아야 하나?

**개념 답변:** `page.waitForEvent('popup')` 또는 `browserContext.waitForEvent('page')` 로 명시적으로 잡아야 한다.

**현재 코드 상태: ❌ 미구현**

- 코드베이스 전체에 `waitForEvent('popup')` 또는 `waitForEvent('page')` 패턴이 존재하지 않는다.
- 새 탭으로 열리는 링크 클릭 시 해당 탭을 QA 흐름에서 이어받아 처리하는 로직이 없다.
- **개선 필요**: `executeClickStep.js` 에서 클릭 전 `context.waitForEvent('page')` 를 병렬 등록하고, 새 탭이 감지되면 해당 page 로 전환하는 분기 추가.

---

### Q8. 모달이나 alert 같은 건 어떻게 해야 하나?

**개념 답변:**
- 브라우저 기본 dialog(`alert`/`confirm`/`prompt`/`beforeunload`): `page.on('dialog', handler)` 필수
- HTML 모달: DOM locator 로 처리

**현재 코드 상태: ⚠️ HTML 모달만 처리, 브라우저 dialog 미처리**

- `dismissOverlay.js`, `popupDismisser.js`: HTML 모달(`[role="dialog"]`, `.modal`, `dialog[open]` 등)을 selector 로 닫는다 — ✅
- `page.on('dialog', ...)` 핸들러 등록 코드가 존재하지 않는다 — ❌
- `alert()`/`confirm()` 이 발생하면 Playwright 는 기본적으로 dismiss 하지만, `beforeunload` dialog 는 pending 상태로 페이지가 멈출 수 있다.
- **개선 필요**: `buildExecutionContext.js` 에서 `page.on('dialog', d => d.dismiss())` 를 기본 등록.

---

### Q9. iframe 때문에 기능 탐지가 안 되는 경우는?

**개념 답변:** `frameLocator()` 로 iframe 내부에 접근해야 한다. 겉 페이지에서 locator 가 안 잡히면 "없는 요소"가 아니라 "frame 안에 있는 요소"일 수 있다.

**현재 코드 상태: ❌ 미구현**

- `frameLocator()` 사용 코드가 없다.
- `inspectFrames()` 로 cross-origin iframe 개수는 집계하지만, 실제 iframe 내부 요소를 locator 로 접근하는 코드는 없다.
- same-origin iframe 안의 버튼/폼은 현재 QA 에서 전혀 잡히지 않는다.

---

### Q10. 지금 가장 현실적인 개선 방향은?

**개념 답변:**
1. 동적 후보군 탐색: 새 컨텍스트 대신 현재 페이지 재사용
2. 실제 클릭이 필요한 후보만 선별 격리 실행
3. QA 실행: 시나리오 내 step 은 같은 page 유지 (이미 준수)
4. `waitForURL`, `waitForEvent('popup'|'page')`, `page.on('dialog')`, `frameLocator()` 분기 추가
5. SPA hydration 확인 — 클릭 전 `isEnabled` 체크 강화

**현재 코드 상태: ⚠️ 부분 준수**

- ✅ 이미 됨: QA 실행 재사용 구조, `waitForURL` 기반 URL 변화 감지
- ❌ 아직 안 됨: 새 탭/팝업 감지, 브라우저 dialog 핸들러, iframe 접근, 분석 트리거 컨텍스트 재사용

---

## 2️⃣ 준수 현황 요약표

| 질문 | 항목 | 준수 여부 |
|------|------|---------|
| Q1 | 동적 후보군 새 브라우저/페이지 반복 | ⚠️ 트리거마다 새 context (개선 여지) |
| Q2 | 탐색 목적 후보는 페이지 재사용 | ❌ 미적용 |
| Q3 | QA step은 같은 page 재사용 | ✅ 적용됨 |
| Q4 | 브라우저/컨텍스트/페이지 재사용 단위 | ✅ QA 실행기 / ⚠️ 분석 엔진 |
| Q5 | SPA hydration 후 상호작용 가능 확인 | ⚠️ 간접 감지만 있음 |
| Q6 | `waitForURL` 기반 URL 변화 감지 | ✅ 적용됨 |
| Q7 | 새 탭/팝업 `waitForEvent` 감지 | ❌ 미구현 |
| Q8 | 브라우저 dialog `page.on('dialog')` | ❌ 미구현 |
| Q9 | iframe 내부 `frameLocator()` 접근 | ❌ 미구현 |
| Q10 | 전체 개선 방향 | ✅ QA 구조 / ❌ 팝업·iframe·트리거 |

---

## 3️⃣ 우선순위별 개선 목록

### 🔴 High (QA 정확성 직접 영향)
1. **브라우저 dialog 핸들러** — `buildExecutionContext.js` 에 `page.on('dialog', d => d.dismiss())` 기본 등록
2. **새 탭/팝업 감지** — `executeClickStep.js` 에서 클릭 전 `context.waitForEvent('page')` 병렬 등록

### 🟡 Medium (성능 영향)
3. **분석 트리거 컨텍스트 재사용** — `triggerRunner.js` 를 DOM-only 후보와 click-required 후보로 분기, DOM-only 는 basePage evaluate 로 처리

### 🟢 Low (커버리지 확장)
4. **iframe 지원** — same-origin iframe 탐지 후 `frameLocator()` 재시도 로직 추가

---

## 4️⃣ 느낀 점

- 코드를 작성할 때 "동작하면 됐다"와 "Playwright 가 권장하는 방식으로 동작한다"는 전혀 다른 이야기다. 특히 새 탭, 브라우저 dialog, iframe 은 안 잡으면 그냥 조용히 실패하거나 멈추기 때문에 반드시 명시적으로 처리해야 한다.
- `waitForURL` 을 이미 사용하고 있어서 URL 변화 감지는 올바른 방향이었다. 앞으로 추가할 기능도 "2초 대기" 같은 sleep 이 아니라 Playwright 의 event-driven wait API 를 최대한 활용해야 한다.
- 분석 엔진의 트리거 탐색이 매 후보마다 새 context 를 만드는 이유가 "격리" 때문이라는 것은 이해하지만, 탐색 목적의 분석은 상태 오염 위험이 낮으므로 재사용 전략을 도입해 속도를 올릴 수 있다.

---

# 📌 추가 정리 — QA 자동화 시스템 개선점 점검

분석 → BFS → AI 시나리오 → Playwright 실행 → 리포트 흐름 전체에 대한 개선 항목을 코드베이스 실제 상태와 대조해 정리한다.

---

## 5️⃣ 페이지 분석 단계

### 5-1. 렌더링 안정화 강화 — ✅ 대체로 준수

- `playwright/src/core/qa-analysis/phase1/pageStabilizer.js` 가 모달, 쿠키 배너, autoplay 미디어를 staged dismiss(클릭 → Esc → CSS hide) 로 정리한다.
- `playwright/src/core/qa-analysis/phase1/introOverlayDetector.js` 가 인트로 비디오/캔버스 오버레이를 탐지·해제한다.
- `playwright/src/core/qa-execution/runtime/waitForIntroMedia.js` 의 PHASE B 가 텍스트 안정화 + mutation quiet 으로 hydration 을 간접 감지한다.
- ⚠️ 부족: `networkidle` 외에 **URL quiet window** 를 명시적으로 측정하는 루틴은 아직 없음. evaluate probe 도 mutation 기반에 가깝다.

### 5-2. 의미 없는 요소 제거 — ✅ 준수

- `playwright/src/core/qa-analysis/labelFilter.js` 가 raw vs labeled 를 분리하고 카테고리 점수(0~8) + parent-child dedup + repeated-item dedup 으로 의미 있는 요소만 라벨링한다.
- `LOW_VALUE_CHILD_CATEGORIES`(layout/banner/heading 등) 는 컨테이너 내부에서 자동 제거된다.
- `ALWAYS_PRESERVE_CATEGORIES`(login, modal, search, form, button, input, checkbox, dropdown, tab) 는 절대 삭제되지 않아 QA 핵심 요소가 누락되지 않는다.

### 5-3. 동적 탐색 결과 정교화 — ✅ 준수

- `playwright/src/core/qa-analysis/phase1/mutationTracker.js` 가 `addedNodes` / `removedNodes` / `attributeName` 을 MutationObserver 로 기록한다.
- `triggerRunner.js` 가 trigger 전후 mutation diff 를 사용해 changedRegion 만 스크린샷·라벨링한다.
- 베이스라인 대비 delta-only labeling 은 적용되어 있다.

---

## 6️⃣ 탐색 엔진

### 6-1. BFS 전체 탐색 구조 — ✅ 준수

- `playwright/src/core/qa-analysis/crawl/crawlRunner.js` 가 frontier 기반 BFS 로 큐를 실제로 소비한다.
- `playwright/src/core/qa-analysis/graph/graphModel.js` 의 `computePageIdentity` 가 hostname 정확 일치 + path 정규화 + parametric segment 치환으로 dedup 한다.
- visited 는 `dedupKey` 로 추적되어 재방문이 차단된다.

### 6-2. 탐색 속도 개선 — ⚠️ 부분 준수

- ✅ `crawlRunner.js` 가 `MAX_PARALLEL_PAGES` (frontier 단위) 와 `MAX_PARALLEL_TRIGGERS` (trigger 단위) 를 환경변수/요청옵션으로 받아 병렬 처리한다.
- ✅ trigger 후보는 `parallelTriggerRunner.js` 가 worker pool 로 처리한다.
- ❌ 동적 후보군 탐색은 여전히 **후보마다 새 context** 를 사용 (`triggerRunner.js:137 createFreshContext`). "기존 페이지 재사용" 전환은 미적용.
- ❌ 대표 샘플링 / adaptive wait 는 아직 도입 전.

### 6-3. 로그인 예외 처리 — ✅ 준수

- `playwright/src/core/qa-analysis/crawl/authBootstrap.js` 가 `AUTH_PATH_PATTERNS` / `AUTH_HOST_PATTERNS` 휴리스틱으로 로그인 도메인을 감지한다.
- 콘텐츠 BFS 는 exact-host 유지, 로그인 서브도메인은 auth exception 으로 허용하는 분리 구조.
- `credentials` 는 `attemptGenericLogin` 에만 전달되며 절대 파일에 기록되지 않는다.

---

## 7️⃣ 그래프 / 시각화

### 7-1. 그래프 가독성 — ✅ 준수

- `playwright/src/core/qa-analysis/phase1/compactOutput.js` 의 `LOW_VALUE_LINK_GROUPS = {'footer'}` 가 footer 링크를 제외해 boilerplate 노이즈를 줄인다.
- ⚠️ 다만 header/nav/sidebar 링크 분리는 아직 명시적으로 적용되어 있지 않음 — 그룹 분류는 있지만 그래프 edge 단계에서 약하게 표시하는 처리는 추가 필요.

### 7-2. 시각화 방식 — ⚠️ 미확인

- `playwright/src/core/qa-analysis/crawl/graphVisualizer.js` 가 그래프 산출물을 만들지만 D3.js 기반 인터랙션(zoom/pan/drag/legend/filter) 까지 갖춰져 있는지는 별도 확인 필요.
- 3D 그래프 의존이 남아 있다면 D3.js HTML 기반으로 재구성하는 것이 우선순위.

---

## 8️⃣ JSON 구조 / 데이터 모델

### 8-1. compact page model — ✅ 준수

- `compactOutput.js` 가 `KEEP_CATEGORIES` 기반으로 기능 중심 compact JSON 을 생성한다.
- `OUTPUT_MODE=compact` 가 기본값이며 debug 모드에서만 raw 확장 정보가 포함된다.
- 이번 작업으로 `pageReadiness.introOverlay` 섹션이 추가되어 AI 가 인트로 정보까지 읽을 수 있게 됐다.

### 8-2. displayPath / internal id 분리 — ✅ 준수

- `graphModel.js` 가 다음을 분리한다:
  - `nodeId` (랜덤 UUID)
  - `dedupKey` (`hostname + normalizedPath`)
  - `normalizedPath` (parametric segment 치환된 경로)
  - `displayPath` (UI 노출용 percent-decoded 경로)
  - `representativeUrl` (실제 URL)
- `displayPath` 만 그래프/리포트 라벨로 사용하도록 주석에 명시되어 있다.

---

## 9️⃣ AI 시나리오 생성

### 9-1. 분석 단계와 AI 단계 분리 — ✅ 준수

- AI 는 raw DOM JSON 이 아니라 `compactOutput.js` 가 만든 기능 중심 brief 만 읽는다.
- `ai/app/routers/scenario.py` + `ai/app/model_service.py` 가 시나리오 생성 엔드포인트를 담당.
- ⚠️ 단, "기능 그룹화 / 중복 제거 / 대표 행동 추출" 로직은 compact 단계에서 어느 정도 처리되지만 별도의 `scenario-brief` 산출물은 아직 명시적으로 만들어지지 않음.

### 9-2. 시나리오 개수 최적화 — ⚠️ 부분 준수

- ✅ `smoke` / `regression` / `custom` 타입 구분이 `scenario.py` 스키마에 존재.
- ❌ "기능군 기준 시나리오 묶기", "후보 시나리오 ↔ 상세 시나리오 분리 단계" 는 아직 도입 전.

---

## 🔟 QA 실행 엔진

### 10-1. 선언형 JSON DSL — ✅ 준수

- `playwright/src/core/qa-execution/runScenario.js` 가 `preconditions` + `steps` JSON 만 해석한다.
- AI 는 Playwright 코드를 직접 생성하지 않는다.
- step type, locator resolution, matcher, signal 계약은 각각:
  - `playwright/config/qa-step-contract.json`
  - `playwright/config/qa-matcher-registry.json`
  - `playwright/config/qa-signal-registry.json` 으로 명시.

### 10-2. 모듈 분리 — ✅ 준수

| 역할 | 파일 |
|------|------|
| scenario loader | `playwright/src/core/qa-execution/scenarioLoader.js` |
| validator | `playwright/src/core/qa-execution/validateScenario*.js` |
| execution context | `playwright/src/core/qa-execution/buildExecutionContext.js` |
| target resolver | `playwright/src/core/qa-execution/target-resolution/` |
| step executors | `playwright/src/core/qa-execution/steps/execute*.js` |
| assertion registry | `playwright/src/core/qa-execution/assertions/builtInMatchers.js` |
| runtime variable store | `playwright/src/core/qa-execution/runtime/runtimeState.js` |
| report builder | `playwright/src/core/qa-execution/report/buildRunReport.js` |
| error classifier | `playwright/src/core/qa-execution/errorCodes.js` |

### 10-3. 시나리오 실행 정책 분리 — ⚠️ 부분 준수

- ✅ `runScenarioSuite.js` 가 `defaults`(retryCount, timeout 등) 를 별도 스키마로 받음.
- ⚠️ `runType` / `selection` / `executionPolicy` 가 명시적인 최상위 필드로 분리되어 있지 않음. smoke/full/regression/e2e 프로필이 실행 요청 스키마 단계에서 구분되지는 않는다.

---

## 1️⃣1️⃣ 실행 결과 리포트

### ✅ 대체로 준수

- `report/buildRunReport.js` 가 시나리오 정보, 단계별 진행, 캡처값, validation warning, humanNotes, suite 통계까지 포함한다.
- `report/buildHumanReadableNotes.js` 가 사람이 읽을 수 있는 노트를 생성.
- `errorCodes.js` 가 실패 분류 코드를 정의.
- ⚠️ 부족한 항목:
  - URL before/after, locator resolution 결과는 step-level 로 일부 기록되지만 통일된 필드명으로 노출되지는 않음.
  - 실패 분류에 `auth_required`, `context_destroyed`, `render_unstable`, `blocked_by_modal`, `out_of_scope` 같은 시맨틱 코드가 모두 정의되어 있는지는 `errorCodes.js` 확장 점검 필요.

---

## 1️⃣2️⃣ 리팩토링 / 문서화

- ✅ phase1, phase3, crawl, graph, qa-execution 디렉터리로 역할별 분리는 진행됨.
- ✅ 오케스트레이션 파일(`runAnalysis.js`, `crawlRunner.js`, `runScenario.js`) 이 흐름 위주로 정리되어 있음.
- ⚠️ 일부 파일에 영어 long comment 가 많아 가독성 저하 — 정리 대상.
- ⚠️ WIKI.md 가 현재 코드 구조(특히 `pageReadiness.introOverlay`, `parallelTriggerRunner`, `errorCodes`) 와 동기화되어 있지 않을 가능성 — 갱신 필요.

---

## 1️⃣3️⃣ 종합 우선순위

### 🔴 High (정확성 / 사용자 신뢰)
1. 분석 단계 **URL quiet window** 명시 측정 추가 (5-1)
2. 실행 리포트 실패 분류 코드 표준화 (`auth_required`, `blocked_by_modal`, `out_of_scope` 등) (11)
3. 새 탭/팝업 (`waitForEvent('page')`) 및 브라우저 dialog (`page.on('dialog')`) 처리 — 1️⃣ 섹션 Q7/Q8 과 동일

### 🟡 Medium (성능 / 비용)
4. **트리거 탐색 페이지 재사용** — `triggerRunner.js` 의 read-only 후보는 basePage evaluate 로 처리 (6-2)
5. AI 시나리오 brief 산출물 분리 + 기능군 기준 묶음 (9-1, 9-2)
6. `runType` / `executionPolicy` 최상위 스키마 분리 (10-3)

### 🟢 Low (확장)
7. iframe `frameLocator` 지원 — Q9
8. 그래프 시각화 D3.js HTML 재구성 + header/nav 약하게 표시 (7-1, 7-2)
9. WIKI.md 최신화 + long English comment 정리 (12)

