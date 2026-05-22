# Codegen 기반 A급 QA 후보 제작 가이드

이 문서는 `npx playwright codegen`으로 사람이 직접 QA 플로우를 기록하고, Playwright 분석 결과와 매칭해 A급 학습 후보를 만드는 절차를 정리한다. A급 후보는 자동 생성물이 아니라 사람이 의도를 확인하고 실행 성공까지 검증한 샘플이다.

## 산출물 기준

A급 후보로 저장하려면 아래 조건을 모두 만족해야 한다.

- 웹 분석 결과의 Raw JSON 또는 DSL과 Codegen action이 매칭된다.
- `suite.json`으로 변환한 뒤 `/qa/validate`를 통과한다.
- `/qa/run` 실행이 성공한다.
- unresolved selector가 없다.
- 사람이 최종 검수했고 `humanReviewed: true`로 기록한다.

권장 저장 위치는 다음과 같다.

```text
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
```

## 1. 웹 분석 실행

먼저 Playwright 웹 분석기로 대상 페이지를 분석한다. 분석 산출물은 Codegen action을 실제 DOM element와 연결하는 기준이 된다.

필수 참조 파일은 다음과 같다.

- `final-report.json`: selector, element identity, bbox 등 Raw JSON의 원천
- `analysis-raw-v2.json`: A급 후보 저장 시 보존되는 canonical Raw JSON
- `analysis-dsl.yaml`: A급 후보 제작과 AI 학습 입력에 쓰는 DSL 컨텍스트
- `analysis-summary.json`: AI와 사람이 보기 좋은 compact 분석 요약
- `site-summary.json`: 크롤 단위의 사이트 패턴 요약

분석 결과가 오래되었거나 페이지가 크게 바뀐 경우에는 Codegen 기록 전에 다시 분석한다.

## 2. Codegen 실행

Playwright 패키지에서 실행한다.

```bash
cd playwright
npx playwright codegen https://example.com
```

로그인 상태가 필요한 페이지는 Codegen에서 로그인까지 포함해 기록하되, 비밀번호나 토큰을 코드에 남기지 않는다. 반복 학습 데이터에는 계정별 비밀값 대신 `${credential.username}` 같은 템플릿을 사용한다.

## 3. 좋은 플로우 기록 규칙

기록자는 사용자의 실제 QA 의도를 알고 있어야 한다. 단순 클릭 나열은 A급 후보가 아니다.

좋은 플로우 예시는 다음과 같다.

- 검색어 입력 후 결과 영역이 보이는지 확인
- 탭을 전환한 뒤 선택된 탭의 콘텐츠가 바뀌는지 확인
- 폼을 작성하고 validation 메시지 또는 성공 상태를 확인
- 모달을 열고 닫은 뒤 화면 상태가 정상인지 확인
- 외부 링크는 현재 페이지 URL assertion 대신 popup signal로 확인

피해야 할 기록은 다음과 같다.

- 의미 없는 스크롤이나 우연한 hover/click
- 광고, 추적 배너, 예측 불가능한 팝업 클릭
- 너무 긴 플로우를 하나의 scenario에 모두 넣는 방식
- nth 기반 selector만 남는 불안정한 조작
- 현재 분석 결과에 없는 페이지로 이동한 뒤 이전 page nodeId를 재사용하는 방식

## 4. Codegen 코드 정리

Codegen이 만든 코드는 원본 그대로 `source-codegen.spec.ts`에 보관한다. 이후 보조 도구가 AST를 읽어 `action-sequence.dsl.json`으로 변환한다.

기록 후 사람이 확인할 항목은 다음과 같다.

- `page.goto`가 테스트 시작 페이지를 명확히 가리키는가
- `getByRole`, `getByLabel`, `getByPlaceholder`, `getByText`처럼 의미 있는 locator가 우선 사용되었는가
- `locator('css')`가 필요한 경우에도 id, data-testid, 짧은 semantic class처럼 안정적인 근거가 있는가
- assertion이 실제 사용자 가치와 연결되는가
- secret 값이 코드나 sample에 남아 있지 않은가

## 5. 분석 결과와 매칭

웹 콘솔의 `샘플 빌더` 탭 또는 `POST /training/codegen/parse`는 Codegen 코드에서 action sequence를 추출하고 분석 Raw JSON/DSL의 element와 매칭한다.

매칭 결과에서 사람이 확인할 항목은 다음과 같다.

- 각 action의 selector가 정확한 `nodeId`에 연결되었는가
- confidence가 낮은 action은 사람이 직접 보정했는가
- unresolved selector가 남아 있지 않은가
- navigation이 발생한 뒤에는 새 page context의 element만 사용하는가
- popup 또는 새 탭은 `popupOpened`, `popupUrlContains`로 표현했는가

`selector-match-report.json`에는 match rate, unresolved selector count, 후보 nodeId, 매칭 이유를 남긴다.

## 6. suite.json 변환

샘플 빌더는 action sequence를 현재 QA 실행기가 이해하는 `suite.json` preview로 변환하고 validator 결과를 함께 보여준다. step type, matcher, signal, capture kind는 아래 registry를 따른다.

- `config/qa-step-contract.json`
- `config/qa-matcher-registry.json`
- `config/qa-signal-registry.json`
- `config/qa-capture-kinds.json`

변환 시 지켜야 할 원칙은 다음과 같다.

- click/fill/select/check 같은 step은 가능한 `targetRef.nodeId`를 포함한다.
- goto 이후 active page context가 바뀌면 해당 페이지의 element를 다시 선택한다.
- assertion은 가능한 한 실행 결과를 증명해야 한다.
- timeout은 필요한 경우에만 둔다.
- waitFor timeout만으로 성공을 판단하지 않는다.

저장은 `POST /training/codegen/save-candidate`가 담당한다. 이 route는 서버에서 Codegen 코드를 다시 parse하고, analysis 매칭과 suite validation을 재실행한 뒤 조건을 만족할 때만 `outputs/training/{datasetId}/a-grade-candidates/{sampleId}/` 아래에 저장한다.

## 7. 검증과 실행

웹 콘솔 또는 Playwright HTTP API로 suite를 검증한다.

```bash
curl -X POST http://localhost:3000/qa/validate \
  -H "Content-Type: application/json" \
  -d @suite.json
```

검증 오류가 있으면 A급 후보로 저장하지 않는다. warning은 사람이 판단하되, nodeId context 오류, unsupported step, unsupported matcher, navigation 후 이전 nodeId 재사용은 반드시 수정한다.

검증 통과 후 실행한다.

```bash
curl -X POST http://localhost:3000/qa/run \
  -H "Content-Type: application/json" \
  -d @suite.json
```

실행 결과는 `execution/suite-report.json` 또는 해당 report reference로 남긴다.

실행 성공 후에는 step screenshot도 함께 확인한다. QA 실행기는 성공한 click/fill/expect 스텝에 설명 배너와 대상 하이라이트를 넣어 저장한다. 사람이 A급 후보를 검수할 때는 `result.json` 의 screenshot artifact에서 `annotated:true`, `highlighted:true`, `explanation` 을 확인하고, 실제 스크린샷에서 의도한 요소가 강조되었는지 본다. 입력 스텝의 실제 입력값은 보안상 배너에 표시하지 않는다.

스크린샷 annotation 기준은 `docs/qa-screenshot-annotations.md` 를 따른다.

## 8. manifest 작성

최종 후보에는 `manifest.json`을 둔다.

필수 필드는 다음과 같다.

- `schemaVersion`
- `gradeCandidate`
- `source`
- `humanReviewed`
- `analysisJobId`
- `rawJsonRef`
- `dslRef`
- `parserVersion`
- `matchRate`
- `unresolvedSelectorCount`
- `validated`
- `executed`
- `executionReportRef`
- `reviewNotes`

A급 후보의 최소값은 다음과 같다.

```json
{
  "gradeCandidate": "A",
  "source": "human-codegen",
  "humanReviewed": true,
  "unresolvedSelectorCount": 0,
  "validated": true,
  "executed": true
}
```

## 9. A급 저장 전 체크리스트

- Codegen 원본이 보관되어 있다.
- action sequence 추출 결과가 사람이 검토한 의도와 일치한다.
- 모든 selector가 분석 element와 매칭된다.
- `suite.json`이 validator를 통과한다.
- 실행 결과가 성공이다.
- self-healing에 의존해 겨우 성공한 sample은 review note에 명시한다.
- secret, 개인정보, 일회성 토큰이 sample에 없다.
- 사람이 `reviewNotes`를 작성했다.

이 체크리스트를 통과하지 못한 데이터는 A급 후보가 아니라 보정 대기 또는 폐기 대상으로 분류한다.
