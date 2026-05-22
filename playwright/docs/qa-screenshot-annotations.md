# QA 스텝 스크린샷 annotation 가이드

QA 실행 결과를 사람이 검수할 때는 `outputs/qa-runs/{runId}/{scenarioId}/result.json` 과 step screenshot을 함께 확인한다. 스크린샷 annotation은 실행이 성공한 스텝에서도 어떤 요소를 클릭했는지, 어떤 값을 검증했는지 바로 확인하기 위한 보조 정보다.

## 적용 대상

기본값은 활성화다. 아래 스텝은 성공 시에도 스크린샷 캡처 직전에 overlay를 주입하고, 캡처 직후 제거한다.

- `click`, `fill`, `select`, `check`, `uncheck`, `press`
- `capture`, `scrollToElement`
- `expect`
- `expectedSignals` 가 선언된 스텝

`goto`, `waitFor`, 일반 `scroll` 스텝은 대상 요소 확인보다 페이지 상태 확인 성격이 강하므로 성공 annotation 대상에서 제외한다. 실패한 스텝은 기존 failure overlay 경로를 유지한다.

## 스크린샷에 표시되는 정보

성공 annotation은 다음 정보를 표시한다.

- 스텝 ID와 타입
- 스텝 이름이 있으면 `스텝 설명`
- 클릭/입력/선택/검증 등 동작 요약
- `expect` 의 matcher, 기대값, 실제값 요약
- runtime `resolutionResult` 또는 선언된 fallback locator 힌트
- 대상 요소 bounding box 하이라이트와 타입별 라벨

입력 스텝의 실제 입력값은 스크린샷 배너에 노출하지 않는다. 비밀번호, 토큰, 계정값 같은 민감 값이 QA artifact에 남지 않게 하기 위한 정책이다.

## artifact metadata

`result.json` 의 screenshot artifact에는 아래 필드가 추가될 수 있다.

```json
{
  "type": "screenshot",
  "fileName": "step-02-passed-cg-002.png",
  "annotated": true,
  "highlighted": true,
  "explanation": [
    "스텝 설명: Click login button",
    "동작: 대상 요소를 클릭했습니다.",
    "대상 요소: role=\"button\" cnt=1 (폴백 로케이터)"
  ]
}
```

- `annotated:true`: 설명 overlay를 넣고 캡처했다.
- `highlighted:true`: 대상 요소 bbox를 찾아 화면에 박스를 표시했다.
- `highlighted:false`: 설명은 들어갔지만 대상 bbox를 안정적으로 찾지 못했다. 이 경우 `explanation` 과 locator metadata를 우선 확인한다.

## 배너 위치

대상 요소가 viewport 상단에 있으면 설명 배너를 하단에 배치한다. 이는 로그인 버튼, validation message처럼 화면 위쪽에 있는 요소가 배너에 가려지는 문제를 줄이기 위한 동작이다.

## 비활성화 방법

환경변수로 전체 비활성화할 수 있다.

```bash
QA_STEP_SCREENSHOT_OVERLAY=false npm run dev
```

suite 또는 scenario 정책에서도 끌 수 있다.

```json
{
  "defaults": {
    "executionPolicy": {
      "stepScreenshotOverlay": false
    }
  }
}
```

`QA_STEP_FOCUS_OVERLAY` 는 실행 중 비디오 확인용 focus overlay이고, screenshot annotation과 별도 기능이다.

## 검수 체크리스트

- 클릭/입력/검증 스텝의 screenshot artifact에 `annotated:true` 가 기록되어 있는가
- 사용자가 확인해야 하는 요소가 하이라이트되어 있는가
- `expect` 스텝은 matcher와 기대값이 과도하게 길지 않게 요약되어 있는가
- 입력값, 비밀번호, 토큰이 배너에 노출되지 않는가
- overlay가 다음 스텝 화면에 남아 있지 않는가