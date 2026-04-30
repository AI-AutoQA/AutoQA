# QA AI Scenario Generation Contract

이 문서는 AI 개발 서버가 `site-summary.json`과 `analysis-summary.json`을 입력으로 받아 QA scenario suite를 생성할 때 지켜야 하는 계약을 정리한다. 목적은 실행 가능한 시나리오만 생성하고, 잘못된 `nodeId`/페이지 조합이나 현재 페이지 URL과 새 탭 URL을 혼동하는 실패를 줄이는 것이다.

## 출력 파일명과 S3 URL

AI가 생성한 QA scenario JSON 파일명은 입력 분석 파일명을 기준으로 만들 수 있다. 현재 샘플 UI는 입력 파일명에서 `.json`을 제거한 뒤 `_qa_scenarios.json`을 붙이므로, `analysis-summary.json`을 입력했다면 `analysis-summary_qa_scenarios.json`이 된다. 확장자 없이 `analysis-summary_qa_scenarios`로 저장해도 S3 object body가 JSON이면 실행 계약상 문제는 없다.

파일명 자체는 Playwright 실행 계약의 필수 조건이 아니다. AI Worker는 생성한 JSON을 S3에 업로드한 뒤 result event의 `suiteS3Url`에 실제 S3 주소를 넣어야 하고, Backend는 그 값을 그대로 Redis pipeline state에 저장한 뒤 `QA_EXECUTE` 메시지의 `suiteS3Url`로 전달한다.

## 입력 해석

- `site-summary.json`은 사이트 전체 패턴 요약이다. 여기의 `functionalPatterns[]`는 바로 클릭할 `nodeId` 목록이 아니다.
- `analysis-summary.json`은 여러 페이지의 요약을 담는 집계 문서다. 최상위 문서를 단일 `scenarioBrief`처럼 처리하지 말고, `pageBriefs[]` 또는 `pageSummaries[]` 안의 페이지별 brief를 선택해서 사용해야 한다.
- 페이지별 brief의 `page.url` 또는 `page.normalizedPath`가 해당 scenario의 첫 `goto.url`과 일치해야 한다.
- scenario step의 `targetRef.nodeId`는 같은 페이지 brief의 `actionCandidates[]`에서만 선택한다.

## 생성 가능 후보

AI는 click/fill/select/check 같은 action step을 만들 때 아래 조건을 모두 만족하는 후보만 사용한다.

- `actionCandidates[].autoScenarioEligible === true`
- 후보가 포함된 page brief의 `page.normalizedPath`와 scenario의 `preconditions[0].url`이 동일
- `targetRef.nodeId`가 `final-report.json.elements[].qualifiedId` 또는 같은 page brief의 후보 `nodeId`와 일치
- click navigation 검증은 `a`, `button`, input류, 또는 role이 `link/button/tab/menuitem`인 leaf element를 우선 사용
- `div`, `section`, `nav`, `header`, `footer`, `main`, `ul`, `ol` 같은 컨테이너 노드는 action target으로 사용하지 않음

사용 금지 예시:

```json
{
  "type": "click",
  "name": "이용약관 링크 클릭",
  "targetRef": { "nodeId": "p001_www_naver_com_:node-39" }
}
```

위 예시는 `node-39`가 실제 이용약관 링크가 아니라 홈 화면의 `#shortcutArea` navigation container이므로 생성하면 안 된다.

## `site-summary` 정책 준수

`functionalPatterns[]`의 정책은 scenario 생성 여부를 결정하는 상위 게이트다.

- `directGenerationAllowed: true`: 같은 page brief에서 eligible 후보를 확인한 뒤 직접 생성 가능
- `directGenerationAllowed: false` + `nextActionForGenerator: fetch_representative_page_brief_then_generate`: `representativePaths[]`에 해당하는 page brief를 먼저 선택하고, 그 page brief의 eligible 후보로 생성
- `nextActionForGenerator: avoid_auto_generation`: 자동 생성 금지. 사람 검토 또는 추가 분석 대상으로만 남김
- `requiresPageBriefRecheck: true`: 반드시 page brief의 candidate confidence, text, targetUrl을 재확인

이번 NAVER 케이스에서 `external-links`와 `detail-entry`는 `directGenerationAllowed:false`이고 대표 경로가 `/NOTICE`였다. 따라서 `/`에서 바로 해당 nodeId를 클릭하는 scenario를 만들면 안 된다.

## 페이지 정합성 규칙

scenario의 현재 페이지는 `goto` step으로 결정된다.

올바른 예시:

```json
{
  "preconditions": [
    { "stepId": "pre-1", "type": "goto", "url": "/NOTICE" }
  ],
  "steps": [
    {
      "stepId": "s1",
      "type": "click",
      "name": "회사소개 링크 클릭",
      "targetRef": { "nodeId": "p002_www_naver_com_NOTICE:node-33" }
    }
  ]
}
```

잘못된 예시:

```json
{
  "preconditions": [
    { "stepId": "pre-1", "type": "goto", "url": "/" }
  ],
  "steps": [
    {
      "stepId": "s1",
      "type": "click",
      "targetRef": { "nodeId": "p002_www_naver_com_NOTICE:node-33" }
    }
  ]
}
```

`p002_www_naver_com_NOTICE:node-33`은 `/NOTICE` 페이지에서 수집된 노드이므로 `/`에서 실행하면 안 된다.

## URL 변경과 새 탭 신호

`urlChanged`는 현재 Playwright page의 URL 변경만 의미한다. `target=_blank` 또는 `window.open()`으로 열리는 새 탭은 현재 page URL이 바뀌지 않는다.

- 현재 탭 이동: `expectedSignals: [{ "type": "urlChanged", "required": true }]` 사용 후 `expect.toContainURL` 가능
- 새 탭/팝업 이동: `expectedSignals: [{ "type": "popupUrlContains", "urlContains": "...", "required": true }]` 사용
- 새 탭 검증 뒤에는 현재 page에 대한 `toContainURL` expect를 추가하지 않음

새 탭 검증 예시:

```json
{
  "stepId": "s1",
  "type": "click",
  "name": "외부 링크 새 탭 이동 검증",
  "targetRef": { "nodeId": "p002_www_naver_com_NOTICE:node-33" },
  "expectedSignals": [
    { "type": "popupUrlContains", "urlContains": "navercorp.com", "required": true }
  ],
  "resolution": { "preferred": "analysisRef", "strict": true },
  "timeoutMs": 5000
}
```

## 출력 검증 체크리스트

AI 서버는 scenario JSON을 반환하기 전에 아래를 자체 검증해야 한다.

- 모든 `targetRef.nodeId`가 같은 page brief의 eligible `actionCandidates[]`에 존재하는가?
- scenario 첫 `goto.url`과 target node의 원본 page path가 일치하는가?
- `autoScenarioEligible:false` 후보를 action step으로 사용하지 않았는가?
- 컨테이너 노드가 click target으로 사용되지 않았는가?
- 새 탭 이동을 현재 page의 `urlChanged`/`toContainURL`로 검증하지 않았는가?
- `site-summary.functionalPatterns[].nextActionForGenerator`가 `avoid_auto_generation`인 패턴에서 scenario를 생성하지 않았는가?
- `timeoutMs`가 과도하게 크지 않은가? Playwright 실행기는 step/default timeout을 최대 `120000ms`로 제한한다.
- 순수 시간 대기(`waitFor.kind=timeout`)가 꼭 필요한가? 필요한 경우에도 `waitFor.ms`는 최대 `60000ms`를 넘기지 않는다.
- CAPTCHA, Turnstile, Cloudflare browser verification 같은 자동화 챌린지를 우회하거나 자동 풀이하는 step을 생성하지 않았는가?

이 체크리스트 중 하나라도 실패하면 해당 scenario는 생성하지 말고, `reviewNeeded` 또는 `skippedReason` 형태로 반환하는 것을 권장한다.