# Playwright 트러블슈팅 모음

AutoQA 서비스 개발 과정에서 마주친 Playwright 관련 문제와 해결 방법을 정리합니다.

---

## 1. SPA 분석 중 "Execution context was destroyed" 오류

### 문제

`page.evaluate()` 실행 도중 SPA 라우터가 `history.pushState` / `location.replace`를 호출해 V8 실행 컨텍스트가 파괴되는 문제.

- React Router, Vue Router, Next.js, Angular Router, meta[http-equiv=refresh] 등 모든 SPA 프레임워크에서 재현
- 증상: `"refs.set is not a function"`, `"Execution context was destroyed"`, `"Target page, context or browser has been closed"`
- 특히 로그인 직후 세션 유효성 검사 타이머(setTimeout)와 함께 발생 빈도 높음

### 원인

`page.route()` 기반 네트워크 차단은 브라우저가 이미 네비게이션을 커밋한 뒤에 실행되므로 V8 컨텍스트 파괴를 막지 못한다. JS 레벨 `pushState` / `replaceState`는 네트워크 요청 자체를 생성하지 않아 `route()`가 아예 보지 못한다.

### 해결

`addInitScript`로 페이지 JS보다 먼저 실행되는 네비게이션 게이팅 레이어를 주입한다.

```js
// spaNavigationDefense.js 핵심 구조
// Phase A (auth 완료 전): ALLOW 모드 — 초기 인증 리다이렉트 허용
// Phase B (분석 시작 전): LOCK 모드 — pushState / location 변경 차단

await page.addInitScript(() => {
  window.__navDefense = { locked: false, blocked: [] };
  const origPush = history.pushState.bind(history);
  history.pushState = function (...args) {
    if (window.__navDefense.locked) {
      window.__navDefense.blocked.push({ type: 'pushState', args });
      return;
    }
    return origPush(...args);
  };
  // replaceState, location.assign, location.replace, location.href setter 동일 패치
});

// 분석 시작 직전에 Lock
await page.evaluate(() => { window.__navDefense.locked = true; });
```

`addInitScript`는 같은 context 내 모든 후속 네비게이션에도 지속되므로, 로그인 후 2차 goto()에도 방어 스크립트가 유지된다.

---

## 2. 렌더링 완료 판단 오류 (단순 networkidle 대기의 한계)

### 문제

`page.waitForLoadState('networkidle')` 만으로 분석을 시작하면 다음 케이스에서 빈 DOM 또는 스켈레톤 UI를 수집하는 문제.

- SPA 라우트 전환 중 분석 시작
- skeleton / spinner / loading placeholder가 여전히 표시 중
- lazy-load 섹션 미채움 상태
- DOMContentLoaded 이후 스크립트가 DOM 재배치하는 경우

### 해결

6개 시그널을 복합으로 판단하는 `renderReadinessChecker` 구현.

```
Signal 1 — 페이지 title 존재 (non-empty)
Signal 2 — body에 최소 minElementCount(기본 20)개 이상 가시 요소
Signal 3 — skeleton / spinner / loading 클래스 키워드가 maxLoadingRatio(4%) 미만
Signal 4 — layoutStabilityWindowMs(800ms) 동안 body 높이 + 요소 수 변화 없음
Signal 5 — networkidle (2s timeout, 실패 시 degraded 모드로 진행)
Signal 6 — 의미 있는 콘텐츠 컨테이너(main, article, section) 존재
```

최대 8초(maxInitialWaitMs) 대기 후 조건 미충족 시에도 degraded 모드로 진행하여 타임아웃으로 인한 전체 크롤 실패를 방지한다.

---

## 3. Phase 0 (페이지 안정화) — body / html 요소 블로커 오탐

### 문제

body, html 요소가 viewport의 100% 이상 영역을 덮는다는 이유로 블로킹 오버레이로 오인되어 `visibility: hidden` 처리되는 문제. 페이지 전체가 숨겨져 분석 불가 상태가 됨.

### 원인

블로커 탐지 로직이 viewport 점유율 기준 점수만으로 판단할 때 루트 요소가 고득점을 받음.

### 해결

루트 요소(`body`, `html`, `#root`, `#app`, `#__next`) 및 main content wrapper로 판단되는 최상위 단일 자식 요소를 블로커 후보에서 명시적으로 제외.

```js
const ROOT_SELECTORS = new Set(['body', 'html', '#root', '#app', '#__next', 'main']);

function isRootElement(el) {
  if (ROOT_SELECTORS.has(el.tagName.toLowerCase())) return true;
  if (ROOT_SELECTORS.has('#' + el.id))               return true;
  // 전체 document의 유일한 자식이면 wrapper로 간주
  if (document.body.children.length === 1 && document.body.children[0] === el) return true;
  return false;
}
```

---

## 4. 브라우저 실행 경로 환경별 불일치 (로컬 vs ECS Fargate)

### 문제

로컬 Windows 개발 환경에서는 Playwright 관리 Chromium 또는 시스템 Chrome이 정상 실행되었으나, ECS Fargate 컨테이너에서는 실행 파일 경로를 찾지 못해 `Error: Failed to launch the browser process` 발생.

### 원인

- Playwright 관리 Chromium: `npm run install:browsers` 실행 여부에 따라 경로가 달라짐
- `--no-sandbox` 플래그 없이 컨테이너 내 root 실행 시 Chromium이 sandbox 오류로 종료

### 해결

Chromium 실행 경로를 환경 변수로 오버라이드할 수 있도록 변경하고, fallback 체인을 정의.

```js
function resolveExecutablePath() {
  // 1순위: 명시적 환경 변수
  const envPath = process.env.CHROME_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envPath && existsSync(envPath)) return envPath;

  // 2순위: Windows 시스템 Chrome 자동 탐지
  for (const p of SYSTEM_CHROME_PATHS) {
    if (existsSync(p)) return p;
  }

  // 3순위: Playwright 관리 바이너리 (경로 미발견 시 throw)
  return undefined;
}
```

ECS Task Definition에서 컨테이너 환경 변수로 `CHROME_PATH`를 주입하고, launch 옵션에 `--no-sandbox`, `--disable-setuid-sandbox`, `--disable-dev-shm-usage`를 반드시 포함.

---

## 5. 크롤 중 스크린샷 S3 업로드 지연 (일괄 업로드의 문제)

### 문제

크롤 완료 후 모든 스크린샷을 일괄 S3 업로드하는 방식에서, 크롤 시간(수분)이 지난 뒤에야 Frontend에서 진행 중인 페이지 이미지를 볼 수 있는 UX 문제. 업로드 중 실패 시 전체 결과가 손실될 위험도 존재.

### 해결

페이지 분석 완료 즉시 S3에 업로드하고, presigned URL을 WebSocket 이벤트로 실시간 발행하는 방식으로 전환.

```js
// crawlRunner.js — 페이지 분석 직후
if (isS3Configured()) {
  const signedUrl = await uploadPageScreenshotImmediate({
    jobId,
    pageIndex,
    screenshotPath: pageArtifactDir,
  });

  // Redis Pub/Sub → WebSocket으로 실시간 이벤트 발행
  await realtimeEvents.emit('page_screenshot_ready', {
    jobId,
    pageIndex,
    url: pageUrl,
    screenshotUrl: signedUrl,
  });
}
```

presigned URL 유효 시간은 기본 1시간으로 설정하여 분석 완료 후 결과 확인에 충분한 시간을 확보.

---

## 6. Self-Healing Locator — 요소 탐색 실패 대응

### 문제

QA 시나리오 실행 시 분석 당시의 CSS selector가 배포 후 변경되어 `page.locator(selector)` 가 요소를 찾지 못하는 문제. `TimeoutError: Waiting for locator to be visible`로 step 실패.

### 원인

CSS class명, data-testid, aria attribute 등이 배포 사이클마다 변경되는 경우 분석 시점 selector가 무효화됨.

### 해결

`resolveWithHealing.js`로 DOM을 재스캔하고 원본 요소의 identity(text, ariaLabel, placeholder, role)를 기준으로 대안을 자동 선택.

```
탐색 순서:
  1. analysisRef (분석 시점 elementMap nodeId 기반) — 가장 정확
  2. locatorFallback (CSS → aria-label → placeholder → text 순 시도)
  3. iframe 스캔 (embedded frame 내부 요소)
  4. self-healing (live DOM 재스캔 + identity 점수 매칭) — 최후 수단

identity 점수 기준:
  text 완전 일치   → +4
  text 부분 포함   → +1
  ariaLabel 일치  → +3
  placeholder 일치 → +3
  role 일치        → +2
  tagName 일치     → +1

SCORE_THRESHOLD(3) 이상인 첫 번째 후보를 사용
```

self-healing 성공 시 step 결과에 `healingUsed: true` 플래그를 기록하여 locator 품질 저하 모니터링에 활용.

---

## 7. href 퍼센트 인코딩 불일치로 인한 중복 노드 생성

### 문제

한글 경로(`/페이지/소개`)와 퍼센트 인코딩 경로(`/%ED%8E%98%EC%9D%B4%EC%A7%80/%EC%86%8C%EA%B0%9C`)가 동일 페이지임에도 그래프에서 별도 노드로 처리되어 동일 페이지가 중복 분석되는 문제.

### 원인

anchor의 `href` 속성에서 추출한 URL과 실제 네비게이션 후 `page.url()`이 반환하는 URL의 인코딩 방식이 다름.

### 해결

URL 정규화 단계에서 `decodeURIComponent` → 재인코딩의 단일 표준 형식으로 통일.

```js
// urlCompare.js
function normalizeUrlForDedup(raw) {
  try {
    const url = new URL(raw);
    // pathname의 각 세그먼트를 decode 후 encodeURIComponent로 재인코딩
    url.pathname = url.pathname
      .split('/')
      .map(seg => encodeURIComponent(decodeURIComponent(seg)))
      .join('/');
    // 숫자·UUID 세그먼트는 {id}로 치환 (중복 노드 추가 방지)
    url.pathname = url.pathname.replace(
      /\/[0-9a-f]{8}-[0-9a-f-]{27}|\/\d+(?=\/|$)/gi,
      '/{id}'
    );
    url.search   = '';  // query 무시
    url.hash     = '';  // fragment 무시
    return url.href;
  } catch {
    return raw;
  }
}
```

그래프 dedup key는 `hostname + normalizedPath` 조합을 사용.

---

## 8. 버튼 클릭 후 URL 네비게이션 race condition

### 문제

버튼 클릭이 내부적으로 URL 변경을 유발할 때 `Promise.all([page.click(), page.waitForNavigation()])` 패턴에서 간헐적으로 네비게이션이 클릭보다 먼저 완료되어 `waitForNavigation`이 이전 네비게이션을 잡거나, 네비게이션이 발생하지 않는 경우 영원히 대기하는 문제.

### 해결

`waitForNavigation` 대신 URL 변화 폴링 방식으로 전환하고, exponential backoff 재시도 적용.

```js
async function clickAndWaitForUrlChange(page, locator, { timeout = 5000 } = {}) {
  const prevUrl = page.url();
  await locator.click();

  let delay = 100;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (page.url() !== prevUrl) return { navigated: true, url: page.url() };
    await sleep(delay);
    delay = Math.min(delay * 2, 1000);  // 100 → 200 → 400 → 800 → 1000ms
  }
  return { navigated: false, url: page.url() };
}
```

---

## 9. 커스텀 Assertion Matcher — toHaveNoConsoleErrors / toHaveNoNetworkErrors

### 문제

Playwright 기본 matcher로는 JS 콘솔 오류(`console.error`)와 네트워크 4xx/5xx 응답을 단언할 방법이 없어, 기능은 동작하지만 내부 오류가 있는 상태를 통과로 처리하는 문제.

### 해결

step 실행 시작 시 page 이벤트 리스너를 등록하고, assertion 시점에 누적된 로그를 검사하는 커스텀 matcher 구현.

```js
// runtimeState.js — step 실행 전 수집 시작
page.on('console',  msg => { if (msg.type() === 'error') state.consoleErrors.push(msg.text()); });
page.on('response', res => { if (res.status() >= 400)    state.networkErrors.push({ url: res.url(), status: res.status() }); });

// builtInMatchers.js
async toHaveNoConsoleErrors(_page, _locator, _assertion, state) {
  if (state.consoleErrors.length === 0) return ok();
  return fail(ERROR_CODES.ASSERTION_FAILED,
    `콘솔 오류 ${state.consoleErrors.length}건 감지: ${state.consoleErrors.slice(0, 3).join(' | ')}`,
    { actual: state.consoleErrors });
},

async toHaveNoNetworkErrors(_page, _locator, _assertion, state) {
  const errors = state.networkErrors.filter(e => e.status >= 400);
  if (errors.length === 0) return ok();
  return fail(ERROR_CODES.ASSERTION_FAILED,
    `네트워크 오류 ${errors.length}건: ${errors.map(e => `${e.status} ${e.url}`).slice(0, 3).join(' | ')}`,
    { actual: errors });
},
```

---

## 10. CSS / Font 무한 로딩으로 인한 분석 품질 저하

### 문제

Google Fonts 등 외부 폰트 리소스 로딩이 네트워크 환경에 따라 지연되거나 실패하면 페이지 렌더링이 blocking 상태로 멈추어 `networkidle` 조건이 충족되지 않는 문제.

### 해결

분석 컨텍스트에서 font 리소스를 차단하고 시스템 기본 폰트로 fallback.

```js
// createFreshContext 내 resource blocking 옵션
await context.route('**/*', (route) => {
  const type = route.request().resourceType();
  if (BLOCK_RESOURCE_TYPES.has(type)) {
    return route.abort();
  }
  // 외부 폰트 CDN 차단 (fonts.googleapis.com, fonts.gstatic.com 등)
  const url = route.request().url();
  if (FONT_CDN_PATTERN.test(url)) return route.abort();
  return route.continue();
});
```

분석 품질보다 크롤 안정성이 중요한 경우 `BLOCK_ANALYSIS_RESOURCES=true` 환경 변수로 image, media, font 전체 차단 가능.

---

## 11. 이중 인증 크롤 — storageState 세션 재사용

### 문제

익명 크롤 후 인증 크롤을 수행할 때마다 로그인 폼 자동화를 반복 실행하면 rate limit, CAPTCHA 트리거, 불필요한 세션 중복 생성 문제 발생.

### 해결

최초 1회만 `authFlow.attemptGenericLogin()`을 수행하고, 성공 시 `storageState`(cookies + localStorage)를 파일로 저장. 이후 인증이 필요한 모든 페이지 컨텍스트에 동일 storageState 재적용.

```
크롤 흐름:
  1. 익명 크롤 (storageState 없음)
     → auth-gated 페이지 감지 시 authFlow 트리거
  2. authFlow: 로그인 폼 자동화 → storageState 저장
     → 실패 시 그대로 익명 크롤 계속 (non-fatal)
  3. 인증 크롤: 모든 신규 컨텍스트에 storageState 적용
     → 인증 크롤 완료 후 storageState 파일 즉시 삭제
```

세션 정보는 작업 디렉터리 내에만 임시 저장하며, 크롤 완료 후 파일과 AWS Secrets Manager 항목을 모두 삭제하여 자격증명 노출을 최소화.

---

## 12. ECS Fargate 콜드스타트로 인한 첫 요청 지연

### 문제

SQS 메시지 기반으로 Worker가 0 → 1대 스케일아웃될 때, ECS Task 기동(컨테이너 pull + Node.js 프로세스 초기화 + Chromium 초기화)에 40~60초 소요. 첫 번째 QA 실행이 눈에 띄게 느려지는 UX 문제.

### 해결 (Pinned ECS Task 예열)

ECS 서비스와 별개로 상시 1대를 유지하는 "pinned" Task를 운영하고, pinned Task가 대기 상태에서 SQS 메시지를 먼저 수신할 수 있도록 설정.

- 실제 스케일아웃은 SQS 메시지 수가 임계치를 넘을 때만 추가 Task를 기동
- 최초 요청은 pinned Task가 거의 즉시 처리
- 비용: pinned Task 유휴 비용 (Fargate 최소 스펙 기준 월 수 달러 수준)

---

## 13. SPA onClick 전용 컨테이너 — 크롤 누락

### 문제

React Router의 `navigate()`를 사용하는 `<div onClick>` 패턴에서 크롤러가 해당 페이지로 이어지는 경로를 탐지하지 못하는 문제.

```jsx
// <a href> 없이 navigate()만 사용하는 카드 컴포넌트
<Card
  className="cursor-pointer ..."
  onClick={() => navigate(`/qa/result/${e.id}`)}
>
  <h3>{e.title}</h3>  {/* 텍스트는 자식 요소에만 존재 */}
</Card>
```

- `staticAnalysis.js`의 `getDirectText(el)`은 직접 텍스트만 수집 → 카드 div의 `text = ''`
- `selectNavigationTriggerCandidates`에서 `!text → continue`로 즉시 스킵
- `resolveProbeLocator`에서도 `!text → return null`로 즉시 실패
- `functionalClassifier`가 `glass`, `card` 등 커스텀 클래스를 `unknown`으로 분류하여 interactive 판정 불가

### 해결

`cursor-pointer` 클래스를 가진 비장식적 비링크 요소를 `isClickableContainer`로 감지하고, `selectorHint` 기반 CSS 선택자로 로케이터 폴백 추가.

```js
// selectNavigationTriggerCandidates — isClickableContainer 감지
const DECORATIVE_TAGS = new Set(['span', 'i', 'b', 'em', 'strong', 'svg', 'path',
  'img', 'picture', 'p', 'a', 'button', 'input', 'select', 'textarea']);

const isClickableContainer =
  !text &&
  node.visibility?.interactiveVisible === true &&
  Array.isArray(node.classList) &&
  node.classList.includes('cursor-pointer') &&
  !DECORATIVE_TAGS.has(tag);

if (!text && !isClickableContainer) continue;  // 기존: !text → continue

// dedup key는 텍스트 대신 selectorHint 사용 → 같은 CSS 형태 카드는 1회만 probe
const dedupeLabel = text || (node.selectorHint ?? tag);
```

```js
// resolveProbeLocator — selectorHint CSS 선택자 폴백
if (!text && !selectorHint) return null;  // 기존: !text → return null

if (selectorHint) {
  const tag = candidate.target?.tagName ?? 'div';
  const fallbacks = [
    page.locator(selectorHint).first(),
    page.locator(`${tag}.cursor-pointer`).first(),
    page.locator(`.cursor-pointer`).first(),
  ];
  for (const locator of fallbacks) {
    try {
      if (await locator.count() > 0 && await locator.isVisible()) return locator;
    } catch {}
  }
}
```

`staticAnalysis.js`의 `buildSelectorHint(el)`이 전체 classList를 포함한 CSS 선택자(`div.glass.cursor-pointer.px-7...`)를 `selectorHint`에 저장하므로, 이를 폴백 로케이터로 활용한다.

---

## 14. CSS 무한 애니메이션으로 인한 스크린샷 타임아웃

### 문제

`animation: spin 1s linear infinite` 같은 무한 CSS 애니메이션이 있는 페이지에서 `page.screenshot()` 호출이 타임아웃 또는 과도한 지연으로 실패하는 문제.

- 로딩 스피너, 배경 gradient 애니메이션, particle 효과 등에서 발생
- Playwright `screenshot()`은 기본적으로 CSS 애니메이션이 완료될 때까지 대기하는데, 무한 루프는 완료되지 않음
- 특히 분석 대상 서비스에 무한 CSS keyframe이 여럿 있으면 모든 스크린샷 단계에서 발생

### 해결

모든 `page.screenshot()` 호출에 `animations: 'disabled'` 옵션 추가.

```js
// 수정 전
await page.screenshot({ path: baselinePng, fullPage: false });

// 수정 후
await page.screenshot({ path: baselinePng, fullPage: false, animations: 'disabled' });
```

`animations: 'disabled'`는 스크린샷 캡처 시점에 CSS/Web 애니메이션을 즉시 정지 상태로 고정한다. 시각적 결과물에는 영향 없고 (첫 프레임 기준으로 캡처), 무한 루프로 인한 대기를 완전히 제거한다.

환경 변수 `BLOCK_ANALYSIS_RESOURCES=true` 설정 시 font/image/media 전체 차단과 함께 사용하면 네트워크 및 렌더링 양쪽에서 크롤 안정성을 높일 수 있다.

---

## 정리

| 문제 유형 | 핵심 원인 | 해결 방향 |
|-----------|-----------|-----------|
| SPA V8 컨텍스트 파괴 | history.pushState가 분석 중 실행 | addInitScript로 네비게이션 게이팅 |
| 렌더링 미완 상태 분석 | networkidle 단일 조건 부족 | 6-signal 복합 readiness gate |
| body/html 블로커 오탐 | viewport 점유율 단순 비교 | 루트 요소 명시적 제외 |
| 컨테이너 Chrome 경로 오류 | 환경별 바이너리 경로 불일치 | CHROME_PATH 환경 변수 fallback |
| 스크린샷 업로드 지연 | 크롤 완료 후 일괄 업로드 | 페이지별 즉시 업로드 + presigned URL |
| Locator 실패 | 배포 후 selector 변경 | CSS → aria → text self-healing |
| URL 중복 노드 | 퍼센트 인코딩 불일치 | decodeURIComponent 정규화 |
| 버튼 클릭 race condition | waitForNavigation 타이밍 | URL 폴링 + exponential backoff |
| 오류 감지 불가 | 기본 matcher 미지원 | toHaveNoConsoleErrors/NetworkErrors |
| 폰트 로딩 blocking | 외부 CDN 지연 | resource type 기반 차단 |
| 세션 반복 로그인 | 컨텍스트마다 재인증 | storageState 1회 저장·재사용 |
| 첫 요청 지연 | ECS Task 콜드스타트 | Pinned Task 상시 예열 |
| SPA onClick 컨테이너 크롤 누락 | `<a href>` 없는 `div.cursor-pointer` + 자식 텍스트만 존재 | isClickableContainer 감지 + selectorHint 폴백 |
| 스크린샷 무한 대기 | CSS 무한 keyframe 애니메이션 | `animations: 'disabled'` 옵션 추가 |

---

## 15. 크롤 중단 이벤트 — 도메인 이탈 / 자동화 차단 시 사유·스크린샷 누락

### 문제

크롤 도중 아래 3가지 조건으로 분석이 중단될 때, 프론트엔드가 중단 이유를 알 수 없고 디버깅이 어려운 문제.

1. **도메인 경계 이탈** — 요청 URL의 호스트가 `rootHost`와 다를 때 (`stopped_out_of_scope`)
2. **렌더 후 리다이렉트 이탈** — 페이지가 렌더링된 뒤 최종 URL 호스트가 `rootHost`를 벗어날 때 (`stopped_redirect_out_of_scope`)
3. **자동화 차단 감지** — CAPTCHA, bot-detection 오버레이 등이 감지될 때 (`manual_verification_required`)

### 원인

- 중단 시점의 `reason` 필드가 영문 코드 또는 null로만 채워져 운영 중 로그 파악이 어려움
- 자동화 차단 감지 시 화면 캡처가 없어 어떤 오버레이가 걸렸는지 확인 불가
- S3 업로드가 없어 이미 컨테이너가 종료된 뒤 스크린샷에 접근 불가

### 해결

각 중단 케이스에 한국어 `failureReason`과 즉시 S3 업로드를 추가.

```js
// runAnalysis.js — 케이스별 한국어 stopReason
// 1. 도메인 경계
const stopReason = `요청 호스트 ${requestHost}가 루트 호스트 ${rootHost}와 일치하지 않습니다`;

// 2. 렌더 후 리다이렉트
const stopReason = `최종 렌더링된 URL이 ${finalRenderedHost}로 이동하여 루트 호스트 ${rootHost}를 벗어났습니다`;

// 3. 자동화 차단 감지
reason: `자동화 차단 감지: ${automationChallenge.challengeTypes.join(', ') || '알 수 없는 유형'}`;
```

```js
// crawlRunner.js — 중단 시 스크린샷 즉시 S3 업로드
case 'stopped_out_of_scope':
case 'stopped_redirect_out_of_scope':
  if (isS3Configured() && result.domainBoundaryScreenshotPath) {
    const s3Result = await uploadPageScreenshotImmediate({ jobId, artifactSafeName, localImagePath });
    if (s3Result) outOfScopeUpdate.screenshotPresignedUrl = s3Result.presignedUrl;
  }

case 'manual_verification_required':
  if (isS3Configured() && result.challengeScreenshotPath) {
    const s3Result = await uploadPageScreenshotImmediate({ jobId, artifactSafeName, localImagePath });
    if (s3Result) manualUpdate.screenshotPresignedUrl = s3Result.presignedUrl;
  }
```

3가지 중단 케이스 모두 `offendingUrl`(이탈을 유발한 URL) 필드를 함께 반환하여 프론트엔드에서 어떤 링크가 문제인지 표시 가능.

---

## 16. 팝업 자동 닫기 — input 포커스 중 ESC 발사로 입력값 소실

### 문제

QA 시나리오 실행 중 팝업 자동 닫기(`quickDismissPopups`)가 `<input>`에 값을 입력한 직후 작동하면서 2가지 부작용 발생.

1. **자동완성 드롭다운 오탐** — 네이버 검색창 등에서 타이핑 직후 드롭다운을 "팝업"으로 오인, `Escape` 키를 눌러 입력값 소실
2. **오버레이 닫기 버튼 클릭이 포커스를 빼앗아** `onBlur` 핸들러가 입력값을 초기화하는 사이트에서 step 실패

### 원인

`quickDismissPopups`는 매 QA 스텝 사이에 호출되는데, 직전 스텝이 텍스트 입력이었을 경우 `input`/`textarea`에 포커스가 남아있는 상태에서 ESC 또는 dismiss 클릭이 실행됨.

### 해결

활성 요소(`document.activeElement`)가 텍스트 입력 계열이면 dismissal 전체를 건너뜀.

```js
// quickDismissPopups 내부 입력 보호 가드
const isEditing = await page.evaluate(() => {
  const a = document.activeElement;
  if (!a) return false;
  if (a.isContentEditable) return true;
  if (a.tagName === 'TEXTAREA') return true;
  if (a.tagName === 'INPUT') {
    const TEXTUAL = new Set(['text', 'search', 'email', 'url', 'tel',
      'password', 'number', 'date', 'datetime-local', 'month', 'time', 'week']);
    return TEXTUAL.has((a.getAttribute('type') || 'text').toLowerCase());
  }
  return false;
}).catch(() => false);

if (isEditing) return { dismissed: 0, hidden: 0 }; // 입력 중 — 건너뜀
```

`button`, `checkbox`, `radio` 등 비텍스트 입력 타입은 보호 대상에서 제외하여 실제 팝업 닫기 버튼을 오탐 방지 없이 클릭할 수 있도록 유지.
