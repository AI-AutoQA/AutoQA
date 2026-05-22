# AI 개발자용 QA 학습 데이터 가이드

이 문서는 Playwright 분석 결과와 QA suite를 AI 학습 데이터로 사용할 때의 기준을 정리한다. 목표는 분석 DSL을 입력으로 받아 실행 가능한 QA action sequence 또는 `suite.json`을 안정적으로 생성하는 모델을 만드는 것이다.

## 핵심 원칙

- A급 데이터는 사람이 Codegen 기반으로 만들고 실행 성공까지 확인한 샘플이다.
- B/B+ 데이터는 보강용으로만 쓰며, 검증 상태를 명확히 분리한다.
- 검증되지 않은 synthetic 데이터는 A급 데이터와 섞어 평가하지 않는다.
- step type, matcher, signal, capture kind는 Playwright registry를 원천으로 한다.
- 모델이 registry에 없는 step/matcher/signal을 만들면 실패로 본다.

## 참조 계약

학습/평가 코드는 아래 파일을 기준으로 허용 목록을 읽어야 한다. schema 파일에 enum을 복제하지 않는다.

- `config/qa-step-contract.json`: 실행 가능한 step type과 필수 필드
- `config/qa-matcher-registry.json`: assertion matcher와 필수 필드
- `config/qa-signal-registry.json`: expected signal 종류와 관측 의미
- `config/qa-capture-kinds.json`: capture kind와 필수 필드
- `config/schemas/analysis-raw-v2.schema.json`: Raw JSON v2 구조
- `config/schemas/analysis-dsl-v1.schema.json`: AI 입력용 DSL 구조
- `config/schemas/codegen-action-sequence-v1.schema.json`: Codegen 추출 action sequence 구조
- `config/schemas/training-pair-v1.schema.json`: 학습 pair 구조

## 데이터 등급

### A

사람이 `npx playwright codegen` 기반으로 작성하고, selector 매칭과 실행 성공을 확인한 데이터다.

필수 조건은 다음과 같다.

- `source.type: human-codegen`
- `humanReviewed: true`
- `validation.schemaValid: true`
- `validation.suiteValid: true`
- `validation.validated: true`
- `validation.executed: true`
- `validation.executionPassed: true`
- `validation.unresolvedSelectorCount: 0`

A급은 supervised fine-tuning과 평가셋의 핵심 데이터로 사용한다.

### B+

AI 또는 synthetic 방식으로 생성했지만 validator와 executor 실행을 통과한 데이터다. 사람이 완전히 검수하지 않았으면 A급으로 승격하지 않는다.

권장 용도는 다음과 같다.

- 학습 보강
- 실패 패턴 보정
- coverage 확장

평가셋에는 제한적으로만 사용한다.

### B

schema 또는 validator는 통과했지만 실행 성공까지 확인하지 못한 데이터다. 모델이 구조를 배우는 데는 사용할 수 있으나, 실행 성공을 대표하는 positive sample로 취급하지 않는다.

### rejected

unsupported step, hallucinated matcher, 잘못된 nodeId, secret 포함, 실행 불가능한 navigation context가 있는 데이터다. positive 학습에는 사용하지 않는다. 실패 분류 학습이나 자동 수정 연구에만 별도 사용한다.

## 권장 입력 형식

기본 입력은 `analysis-dsl.yaml` 또는 그 JSON-compatible 구조다. 필요한 경우 Raw JSON ref를 함께 제공하되, Raw JSON의 모든 selector/bbox/classList를 모델 입력에 직접 넣지 않는다.

권장 input 구조는 다음과 같다.

```json
{
  "analysisDslRef": "analysis-dsl.yaml",
  "analysisRawRef": "final-report.json",
  "pageContext": {
    "url": "https://example.com",
    "title": "Example"
  },
  "taskInstruction": "검색어를 입력하고 결과 영역이 표시되는지 검증하는 QA 시나리오를 작성한다."
}
```

모델 입력에는 다음 정보를 우선 포함한다.

- 페이지 목적과 현재 URL
- action 가능한 element의 id, label, role, importance
- assertion target 후보
- functional path 후보
- readiness/risk 정보

## 권장 출력 형식

1차 출력은 `codegen-action-sequence-v1` 또는 QA scenario steps로 받을 수 있다. 최종 학습 목표가 실행이라면 `suite.json` 구조를 직접 출력하게 하는 것이 좋다.

모델 출력은 반드시 아래 조건을 만족해야 한다.

- registry에 존재하는 step type만 사용한다.
- assertion matcher는 registry에 존재해야 한다.
- `targetRef.nodeId`는 입력 DSL 또는 Raw JSON에 존재해야 한다.
- navigation 이후에는 이전 page의 nodeId를 재사용하지 않는다.
- popup은 current page URL assertion이 아니라 popup signal로 표현한다.
- secret 값은 직접 출력하지 않는다.

## Training pair 예시

```json
{
  "schemaVersion": "1.0",
  "artifactType": "training-pair",
  "sampleId": "sample-search-001",
  "gradeCandidate": "A",
  "humanReviewed": true,
  "source": {
    "type": "human-codegen",
    "codegenActionSequenceRef": "action-sequence.dsl.json",
    "analysisRawRef": "final-report.json",
    "analysisDslRef": "analysis-dsl.yaml",
    "suiteRef": "suite.json",
    "executionReportRef": "execution/suite-report.json"
  },
  "input": {
    "analysisDslRef": "analysis-dsl.yaml",
    "analysisRawRef": "final-report.json",
    "taskInstruction": "검색어 입력 후 결과 영역 노출을 검증한다."
  },
  "output": {
    "type": "qa-suite",
    "suiteRef": "suite.json"
  },
  "validation": {
    "schemaValid": true,
    "suiteValid": true,
    "validated": true,
    "executed": true,
    "executionPassed": true,
    "matchRate": 1,
    "unresolvedSelectorCount": 0
  },
  "provenance": {
    "createdAt": "2026-05-22T00:00:00.000Z",
    "reviewNotes": "검색 입력, 결과 노출, URL 변화 없음 확인."
  }
}
```

## Split 전략

train/validation/test split은 같은 도메인과 같은 페이지 패턴이 여러 split에 섞이지 않도록 잡는다.

권장 방식은 다음과 같다.

- 도메인 단위 holdout을 우선한다.
- 같은 사이트의 유사한 페이지는 같은 split에 둔다.
- A급 데이터 일부는 고정 평가셋으로 보존한다.
- B/B+ 데이터는 train 보강에는 사용할 수 있으나 test set의 주 데이터로 쓰지 않는다.
- rejected 데이터는 positive test set에 절대 포함하지 않는다.

## 학습 목표

권장 단계는 다음과 같다.

1. Structure learning: DSL에서 유효한 step sequence를 만드는 법을 학습한다.
2. Grounding learning: element label/role/rawRef를 올바른 `targetRef.nodeId`로 연결한다.
3. Assertion learning: action 이후 무엇을 검증해야 하는지 학습한다.
4. Repair learning: validator error를 보고 suite를 수정하는 작업을 별도 학습한다.

각 단계의 출력은 반드시 schema와 registry validation을 통과해야 한다.

## 평가 지표

오프라인 평가는 다음 지표를 포함한다.

- JSON/YAML parse 성공률
- schema validation 성공률
- registry compliance: unsupported step/matcher/signal 비율
- nodeId validity: 존재하지 않는 nodeId 비율
- page context validity: navigation 후 이전 nodeId 재사용 비율
- `/qa/validate` 통과율
- `/qa/run` 실행 성공률
- self-healing 의존률
- unresolved selector 비율

모델 개선의 핵심 지표는 실행 성공률이지만, self-healing 의존률이 높아지는 방식의 개선은 좋은 개선으로 보지 않는다.

## 사용 금지 데이터

아래 데이터는 positive 학습에 쓰지 않는다.

- 사람이 검수하지 않은 A급 표시 데이터
- secret, token, password, 개인 식별 정보가 포함된 데이터
- 분석 Raw JSON과 매칭되지 않는 selector가 남은 데이터
- 실행 실패 원인이 해결되지 않은 데이터
- registry에 없는 step/matcher/signal을 포함한 데이터
- 페이지 이동 후 이전 page nodeId를 재사용하는 데이터

## AI 개발자 전달 체크리스트

- schema 4종의 version을 고정한다.
- registry 4종을 학습/평가 코드에서 동적으로 읽는다.
- A, B+, B, rejected를 분리해 저장한다.
- A급 test set은 synthetic 데이터로 오염시키지 않는다.
- 검증 결과와 실행 결과를 metadata로 보존한다.
- 실패 데이터는 positive sample과 분리한다.
- 학습 결과는 `/qa/validate`와 `/qa/run` 기준으로 평가한다.
