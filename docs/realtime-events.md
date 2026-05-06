# Playwright 실시간 이벤트 명세

이 문서는 Frontend가 분석 화면과 QA 실행 화면을 실시간으로 갱신하기 위해 받는 Redis/WebSocket 이벤트 규격이다.

핵심 원칙은 단순하다.

- Redis/WebSocket에는 화면에 바로 필요한 최소 요약만 보낸다.
- 사람이 보는 타임라인 문구는 `log` 필드에 한국어로 보낸다.
- 원본 DOM, 전체 리포트, 전체 시나리오 결과, 이미지/영상 바이너리는 보내지 않는다.
- 전체 데이터가 필요하면 이벤트에 포함된 S3 링크를 다시 조회한다.
- `message`는 기존 호환용이며 `log`와 같은 값을 넣는다.

## 전송 경로

```text
Playwright Worker
  -> Redis Pub/Sub autoqa:progress:{jobId}
  -> Backend WebSocket
  -> Frontend
```

Redis 키:

```text
autoqa:progress:{jobId}      # 실시간 Pub/Sub 채널
autoqa:progress:log:{jobId}  # 최근 이벤트 로그 리스트
autoqa:status:{jobId}        # 최신 상태 스냅샷
```

기존 `kind: "log"`, `kind: "status"` 메시지는 유지된다. 새 화면은 `kind: "realtime-event"`, `eventVersion: "2.0"` 메시지를 사용한다.

## 공통 Envelope

모든 구조화 이벤트는 아래 공통 필드를 가진다.

```json
{
  "eventVersion": "2.0",
  "producer": "playwright-worker",
  "kind": "realtime-event",
  "eventType": "ANALYSIS_PAGE_COMPLETED",
  "timestamp": "2026-05-06T05:00:00.000Z",
  "ts": "2026-05-06T05:00:00.000Z",
  "sequence": 7,
  "jobId": "42",
  "projectId": 1,
  "jobType": "PAGE_ANALYSIS",
  "testType": "crawl",
  "stage": "analysis",
  "status": "RUNNING",
  "log": "페이지 3 분석 완료: https://example.com/products. 요소 48개, 후보 18개.",
  "message": "페이지 3 분석 완료: https://example.com/products. 요소 48개, 후보 18개."
}
```

| 필드 | 설명 |
|---|---|
| `eventVersion` | 구조화 이벤트 버전. 현재 `2.0`. |
| `kind` | 구조화 이벤트는 항상 `realtime-event`. |
| `eventType` | 이벤트 종류. 아래 목록 참고. |
| `timestamp`, `ts` | 이벤트 발생 시각. 둘 다 같은 값이다. |
| `sequence` | job 내 이벤트 순서. 화면 정렬에 사용한다. |
| `jobId` | 작업 ID. |
| `stage` | `analysis` 또는 `execute`. |
| `status` | 작업/이벤트 상태. `RUNNING`, `PASSED`, `PARTIAL`, `FAILED`, `ERROR`, `SKIPPED`, `BLOCKED`. |
| `log` | 사용자에게 보여줄 한국어 문구. 타임라인 기본 텍스트로 사용한다. |

진행률은 필요한 이벤트에만 포함된다.

```json
{
  "progress": {
    "scope": "analysis",
    "unit": "page",
    "current": 3,
    "total": 10,
    "percent": 30
  }
}
```

## 분석 화면 이벤트

사용자가 URL로 분석을 시작하면 페이지 분석이 하나씩 완료될 때마다 이벤트가 온다. Frontend는 이 이벤트를 받아 URL 그래프와 페이지 요약 카드를 갱신한다.

### `ANALYSIS_STARTED`

분석 시작 이벤트다.

```json
{
  "eventType": "ANALYSIS_STARTED",
  "stage": "analysis",
  "status": "RUNNING",
  "log": "URL 분석을 시작합니다: https://example.com",
  "progress": { "scope": "analysis", "unit": "page", "current": 0, "total": 20, "percent": 0 },
  "target": { "url": "https://example.com" }
}
```

### `ANALYSIS_PAGE_COMPLETED`

페이지 하나의 분석이 끝날 때마다 발행된다. 이 이벤트 하나로 화면에서 필요한 페이지 카드와 그래프 카운트를 갱신한다.

```json
{
  "eventType": "ANALYSIS_PAGE_COMPLETED",
  "stage": "analysis",
  "status": "RUNNING",
  "log": "페이지 3 분석 완료: https://example.com/products (Products). 요소 48개, 후보 18개.",
  "progress": { "scope": "analysis", "unit": "page", "current": 3, "total": 10, "percent": 30 },
  "analysis": {
    "graph": {
      "nodeCount": 12,
      "edgeCount": 18
    },
    "page": {
      "pageIndex": 3,
      "url": "https://example.com/products",
      "title": "Products",
      "depth": 1,
      "status": "analyzed_successfully",
      "statusLabel": "완료",
      "failureReason": null,
      "artifactSafeName": "p003_example_com_products",
      "elements": {
        "nodeCount": 132,
        "elementCount": 48,
        "triggerCandidateCount": 18,
        "triggerExecutedCount": 6,
        "queueReadyCount": 2
      }
    }
  }
}
```

페이지 분석 실패 또는 확인 필요 상태도 같은 이벤트로 온다.

```json
{
  "eventType": "ANALYSIS_PAGE_COMPLETED",
  "stage": "analysis",
  "status": "RUNNING",
  "log": "페이지 4 분석 확인 필요: https://example.com/login. 요소 0개, 후보 0개. 이유: 자동화 방지 화면이 감지되었습니다.",
  "progress": { "scope": "analysis", "unit": "page", "current": 4, "total": 10, "percent": 40 },
  "analysis": {
    "graph": { "nodeCount": 13, "edgeCount": 18 },
    "page": {
      "pageIndex": 4,
      "url": "https://example.com/login",
      "title": null,
      "depth": 1,
      "status": "manual_verification_required",
      "statusLabel": "확인 필요",
      "failureReason": "자동화 방지 화면이 감지되었습니다.",
      "artifactSafeName": "p004_example_com_login",
      "elements": {
        "nodeCount": 0,
        "elementCount": 0,
        "triggerCandidateCount": 0,
        "triggerExecutedCount": 0,
        "queueReadyCount": 0
      }
    }
  }
}
```

Frontend 처리:

- `analysis.graph`로 그래프 노드/엣지 카운트를 갱신한다.
- `analysis.page.pageIndex` 또는 `artifactSafeName` 기준으로 페이지 카드를 upsert한다.
- `analysis.page.failureReason`이 있으면 실패/확인 필요 이유로 표시한다.
- 타임라인에는 `log`를 그대로 표시한다.

### `ANALYSIS_ARTIFACTS_READY`

분석이 끝나고 S3 산출물 링크가 준비되면 발행된다. 전체 상세가 필요할 때만 S3 링크를 사용한다.

```json
{
  "eventType": "ANALYSIS_ARTIFACTS_READY",
  "stage": "analysis",
  "status": "PASSED",
  "log": "분석이 완료되었습니다. 10/10개 페이지를 처리했습니다.",
  "progress": { "scope": "analysis", "unit": "page", "current": 10, "total": 10, "percent": 100 },
  "analysis": {
    "summary": {
      "totalPages": 10,
      "completedPages": 10,
      "analyzedPages": 10,
      "failedPages": 0,
      "skippedPages": 0,
      "outOfScopePages": 0
    },
    "graph": {
      "nodeCount": 20,
      "edgeCount": 34,
      "meaningfulEdgeCount": 22,
      "graphHtmlS3Url": "s3://bucket/reports/42/analysis/graph/crawl-graph.html",
      "graphJsonS3Url": "s3://bucket/reports/42/analysis/graph/crawl-graph.json"
    },
    "failures": []
  },
  "artifacts": {
    "reportUrl": "s3://bucket/reports/42/analysis/final-report.json",
    "analysisS3Url": "s3://bucket/reports/42/analysis/final-report.json",
    "analysisSummaryS3Url": "s3://bucket/reports/42/analysis/analysis-summary.json",
    "graphHtmlS3Url": "s3://bucket/reports/42/analysis/graph/crawl-graph.html",
    "graphJsonS3Url": "s3://bucket/reports/42/analysis/graph/crawl-graph.json"
  }
}
```

## QA 실행 화면 이벤트

QA 실행은 시나리오와 스텝 단위로 진행된다. Frontend는 시나리오 목록, 스텝 상태, 실패 이유, 실패 화면 링크를 이 이벤트들로 갱신한다.

### `EXECUTION_REQUESTED`

QA 실행 입력이 준비된 상태다.

```json
{
  "eventType": "EXECUTION_REQUESTED",
  "stage": "execute",
  "status": "RUNNING",
  "log": "QA 실행 준비가 완료되었습니다. 시나리오 묶음: 로그인 스모크.",
  "execution": {
    "suiteId": "suite_login_smoke",
    "suiteName": "로그인 스모크"
  },
  "artifacts": {
    "analysisS3Url": "s3://bucket/reports/42/analysis/final-report.json",
    "suiteS3Url": "s3://bucket/reports/42/scenario/suite.json"
  }
}
```

### `EXECUTION_SUITE_STARTED`

전체 QA 실행 시작 이벤트다.

```json
{
  "eventType": "EXECUTION_SUITE_STARTED",
  "stage": "execute",
  "status": "RUNNING",
  "log": "QA 실행을 시작합니다. 총 3개 시나리오를 실행합니다.",
  "progress": { "scope": "execute", "unit": "scenario", "current": 0, "total": 3, "percent": 0 },
  "execution": {
    "suiteId": "suite_login_smoke",
    "suiteName": "로그인 스모크",
    "scenarioCount": 3,
    "runType": "smoke",
    "maxParallelScenarios": 2
  }
}
```

### `EXECUTION_SCENARIO_STARTED`

시나리오 하나가 시작될 때 온다.

```json
{
  "eventType": "EXECUTION_SCENARIO_STARTED",
  "stage": "execute",
  "status": "RUNNING",
  "log": "1/3번째 시나리오를 시작합니다: 로그인 성공",
  "progress": { "scope": "execute", "unit": "scenario", "current": 0, "total": 3, "percent": 0 },
  "scenario": {
    "scenarioId": "scenario_001",
    "scenarioName": "로그인 성공",
    "scenarioIndex": 1,
    "scenarioTotal": 3
  }
}
```

### `EXECUTION_STEP_STARTED`

스텝이 시작될 때 온다.

```json
{
  "eventType": "EXECUTION_STEP_STARTED",
  "stage": "execute",
  "status": "RUNNING",
  "log": "로그인 성공 - 1번 스텝 시작: 로그인 페이지 열기",
  "progress": { "scope": "scenario", "unit": "step", "current": 0, "total": 5, "percent": 0 },
  "scenario": {
    "scenarioId": "scenario_001",
    "scenarioName": "로그인 성공",
    "scenarioIndex": 1,
    "scenarioTotal": 3
  },
  "step": {
    "phase": "step",
    "stepIndex": 1,
    "stepId": "open_login",
    "name": "로그인 페이지 열기",
    "type": "goto",
    "required": true,
    "status": "running",
    "statusLabel": "진행 중",
    "durationMs": null,
    "retryCount": 0,
    "maxRetries": null,
    "consoleErrorCount": 0,
    "networkErrorCount": 0,
    "failure": null
  }
}
```

### `EXECUTION_STEP_RETRY`

스텝 재시도 직전에 온다.

```json
{
  "eventType": "EXECUTION_STEP_RETRY",
  "stage": "execute",
  "status": "FAILED",
  "log": "로그인 성공 - 2번 스텝 재시도 1/2: 로그인 버튼 클릭",
  "progress": { "scope": "scenario", "unit": "step", "current": 2, "total": 5, "percent": 40 },
  "step": {
    "stepIndex": 2,
    "stepId": "click_login",
    "name": "로그인 버튼 클릭",
    "status": "failed",
    "statusLabel": "실패",
    "retryCount": 1,
    "maxRetries": 2,
    "failure": {
      "reason": "요소를 찾을 수 없습니다.",
      "errorCode": "target_not_found",
      "selector": {
        "nodeId": "p001:button-3",
        "method": "failed",
        "locatorKind": null,
        "locatorValue": null,
        "wasFallbackUsed": false
      },
      "screenshotAvailable": false,
      "consoleErrors": [],
      "networkErrors": []
    }
  }
}
```

### `EXECUTION_STEP_FINISHED`

스텝이 끝날 때 온다. 실패한 경우 실패 이유와 selector, 실패 화면 생성 여부가 포함된다.

```json
{
  "eventType": "EXECUTION_STEP_FINISHED",
  "stage": "execute",
  "status": "FAILED",
  "log": "로그인 성공 - 2번 스텝 실패: 로그인 버튼 클릭. 이유: 요소를 찾을 수 없습니다. 실패 화면을 저장했습니다.",
  "progress": { "scope": "scenario", "unit": "step", "current": 2, "total": 5, "percent": 40 },
  "scenario": {
    "scenarioId": "scenario_001",
    "scenarioName": "로그인 성공",
    "scenarioIndex": 1,
    "scenarioTotal": 3
  },
  "step": {
    "phase": "step",
    "stepIndex": 2,
    "stepId": "click_login",
    "name": "로그인 버튼 클릭",
    "type": "click",
    "required": true,
    "status": "failed",
    "statusLabel": "실패",
    "durationMs": 10502,
    "retryCount": 2,
    "maxRetries": null,
    "consoleErrorCount": 1,
    "networkErrorCount": 1,
    "failure": {
      "reason": "요소를 찾을 수 없습니다.",
      "errorCode": "target_not_found",
      "selector": {
        "nodeId": "p001:button-3",
        "method": "failed",
        "locatorKind": null,
        "locatorValue": null,
        "wasFallbackUsed": false
      },
      "screenshotAvailable": true,
      "consoleErrors": [
        { "type": "error", "text": "Uncaught TypeError...", "url": null, "status": null, "method": null }
      ],
      "networkErrors": [
        { "type": "http", "text": "Internal Server Error", "url": "https://example.com/api/login", "status": 500, "method": "POST" }
      ]
    }
  }
}
```

주의: `EXECUTION_STEP_FINISHED` 시점에는 실패 스크린샷이 로컬에 생성된 상태일 수 있다. Frontend에서 열 수 있는 S3 URL은 `EXECUTION_ARTIFACTS_READY` 이벤트의 `artifacts.failureScreenshots`에서 받는다.

### `EXECUTION_SCENARIO_FINISHED`

시나리오 하나가 끝났을 때 온다.

```json
{
  "eventType": "EXECUTION_SCENARIO_FINISHED",
  "stage": "execute",
  "status": "FAILED",
  "log": "1/3번째 시나리오 실패: 로그인 성공",
  "progress": { "scope": "execute", "unit": "scenario", "current": 1, "total": 3, "percent": 33 },
  "scenario": {
    "scenarioId": "scenario_001",
    "scenarioName": "로그인 성공",
    "scenarioIndex": 1,
    "scenarioTotal": 3,
    "status": "failed",
    "statusLabel": "실패",
    "durationMs": 22112,
    "summary": { "total": 5, "passed": 3, "failed": 1, "skipped": 1, "retried": 1 },
    "consoleErrorCount": 1,
    "networkErrorCount": 1
  }
}
```

### `EXECUTION_ARTIFACTS_READY`

QA 실행이 끝나고 S3 링크가 준비되면 온다. 실패 스크린샷 S3 URL은 여기서 받는다.

```json
{
  "eventType": "EXECUTION_ARTIFACTS_READY",
  "stage": "execute",
  "status": "PARTIAL",
  "log": "QA 실행이 완료되었습니다. 통과 2개, 부분 성공 1개, 실패 0개입니다.",
  "progress": { "scope": "execute", "unit": "scenario", "current": 3, "total": 3, "percent": 100 },
  "execution": {
    "runId": "2026-05-06T05-00-00_abcd1234",
    "suiteId": "suite_login_smoke",
    "suiteName": "로그인 스모크",
    "summary": {
      "totalScenarios": 3,
      "passed": 2,
      "partial": 1,
      "failed": 0,
      "assertionPassedCount": 12,
      "assertionFailedCount": 1
    },
    "failedScenarios": [
      {
        "scenarioId": "scenario_001",
        "scenarioName": "로그인 성공",
        "status": "failed",
        "statusLabel": "실패",
        "durationMs": 22112,
        "resultS3Url": "s3://bucket/reports/42/execute/scenarios/scenario_001/result.json",
        "failedSteps": [
          {
            "stepIndex": 2,
            "stepId": "click_login",
            "name": "로그인 버튼 클릭",
            "status": "failed",
            "statusLabel": "실패",
            "retryCount": 2,
            "failureReason": "요소를 찾을 수 없습니다.",
            "screenshotAvailable": true
          }
        ],
        "consoleErrorCount": 1,
        "networkErrorCount": 1
      }
    ]
  },
  "artifacts": {
    "resultS3Url": "s3://bucket/reports/42/execute/suite-report.json",
    "artifactPrefix": "s3://bucket/reports/42/execute/",
    "failureScreenshots": [
      {
        "scenarioId": "scenario_001",
        "fileName": "fail-01-click_login.png",
        "label": "failure: click_login",
        "s3Url": "s3://bucket/reports/42/execute/scenarios/scenario_001/screenshots/fail-01-click_login.png"
      }
    ]
  }
}
```

Frontend 처리:

- 시나리오 목록은 `EXECUTION_SCENARIO_STARTED`, `EXECUTION_SCENARIO_FINISHED`로 갱신한다.
- 스텝 상태는 `EXECUTION_STEP_STARTED`, `EXECUTION_STEP_RETRY`, `EXECUTION_STEP_FINISHED`로 갱신한다.
- 실패 이유는 `step.failure.reason` 또는 최종 이벤트의 `failedSteps[].failureReason`을 표시한다.
- 실패 selector는 `step.failure.selector`를 표시한다.
- 실패 스크린샷 링크는 `EXECUTION_ARTIFACTS_READY.artifacts.failureScreenshots`를 사용한다.
- 타임라인에는 모든 이벤트의 `log`를 그대로 표시한다.

## 이벤트 종류 요약

| 이벤트 | 화면에서의 용도 |
|---|---|
| `PLAYWRIGHT_JOB_STARTED` | 전체 작업 시작 로그 |
| `PLAYWRIGHT_JOB_COMPLETED` | 전체 작업 완료 로그 |
| `PLAYWRIGHT_JOB_FAILED` | 전체 작업 실패 로그 |
| `ANALYSIS_STARTED` | URL 분석 시작 표시 |
| `ANALYSIS_PAGE_COMPLETED` | 페이지 카드와 URL 그래프 갱신 |
| `ANALYSIS_ARTIFACTS_READY` | 분석 최종 S3 링크 표시 |
| `EXECUTION_REQUESTED` | QA 실행 준비 표시 |
| `EXECUTION_SUITE_STARTED` | 시나리오 전체 진행률 초기화 |
| `EXECUTION_SCENARIO_STARTED` | 시나리오 시작 표시 |
| `EXECUTION_STEP_STARTED` | 스텝 진행 중 표시 |
| `EXECUTION_STEP_RETRY` | 스텝 재시도 표시 |
| `EXECUTION_STEP_FINISHED` | 스텝 결과/실패 이유 표시 |
| `EXECUTION_SCENARIO_FINISHED` | 시나리오 결과 표시 |
| `EXECUTION_ARTIFACTS_READY` | 실행 결과와 실패 스크린샷 S3 링크 표시 |

## 보내지 않는 데이터

아래 데이터는 Redis/WebSocket으로 보내지 않는다.

- 원본 DOM
- 전체 `final-report.json`
- 전체 `suite-report.json`
- 전체 step 배열
- screenshot/video/trace 바이너리
- trace.zip 링크
- raw network body

`trace.zip`은 현재 보존하지 않는다. Frontend는 trace 링크 UI를 숨긴다.
