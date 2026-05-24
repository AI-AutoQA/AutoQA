# Demo QA Fixture API

## Purpose

배포 시연에서 실제 Playwright/AI 작업을 다시 수행하지 않고, 미리 만든 S3 fixture를 기존 프론트 화면 흐름에 맞게 replay하기 위한 API이다.

프론트 호환 방식은 다음과 같다.

- 데모 시작은 `/api/qa/demo/{demoId}/start`로 시작한다.
- 응답은 기존 `/api/qa/start`와 같은 `report_id`, `page_url`, `status`, `created_at` 구조이다.
- 분석/시나리오 생성 화면은 기존 WebSocket topic을 그대로 사용한다.
- 기존 실행 버튼이 호출하는 `/api/qa/execute`는 demo report일 때 자동으로 demo replay로 분기한다.
- 최종 저장은 기존 execute result queue consumer를 그대로 사용한다.

## S3 Fixture Layout

`aws.s3.artifacts-bucket` 아래에 다음 경로로 파일을 올린다.

```text
demo/{demoId}/analysis/final-report.json
demo/{demoId}/analysis/analysis-pages.json
demo/{demoId}/scenario/suite.json
demo/{demoId}/scenario/scenario-descriptions.json
demo/{demoId}/execute/suite-report.json
demo/{demoId}/execute/realtime-events.json
demo/{demoId}/execute/videos/scenario-001.webm
demo/{demoId}/execute/screenshots/step-failed-001.png
```

필수 파일:

```text
analysis/final-report.json
scenario/suite.json
execute/suite-report.json
execute/videos/scenario-001.webm
execute/screenshots/step-failed-001.png
```

선택 파일:

```text
analysis/analysis-pages.json
scenario/scenario-descriptions.json
execute/realtime-events.json
```

선택 파일이 없으면 백엔드가 `final-report.json` 또는 `suite-report.json`에서 기본 replay 데이터를 만들어 사용한다.

## APIs

### Fixture Check

```http
GET /api/qa/demo/{demoId}/fixtures
```

S3에 필요한 파일이 올라가 있는지 확인한다.

### Start Demo

```http
POST /api/qa/demo/{demoId}/start
```

동작:

```text
1. reportId 생성
2. qa:pipeline:{reportId} 생성
3. suite.json을 meta/scenarios로 분리해 Redis 저장
4. scenario-descriptions.json이 있으면 Redis 저장
5. 분석 페이지 이벤트 replay
6. 시나리오 생성 완료 이벤트 replay
7. READY_TO_EXECUTE 상태로 전환
```

### Execute Demo

기존 프론트 실행 버튼은 그대로 사용한다.

```http
POST /api/qa/execute
```

요청의 `report_id`가 demo report면 실제 Playwright SQS 실행 대신 demo replay를 수행한다.

수동 실행용 API도 있다.

```http
POST /api/qa/demo/{demoId}/reports/{reportId}/execute
```

동작:

```text
1. pipeline 상태를 EXECUTING으로 변경
2. realtime-events.json 또는 suite-report.json 기반 실행 이벤트 replay
3. 영상/스크린샷 S3 object를 presigned URL로 변환
4. autoqa:progress:{reportId}로 EXECUTION_* 이벤트 publish
5. execute result queue에 QA_EXECUTE_DONE 메시지 발행
6. 기존 QaExecuteResultConsumer가 suite-report.json을 DB에 저장
```

## Realtime Event Placeholders

`execute/realtime-events.json`에는 다음 placeholder를 사용할 수 있다.

```text
{REPORT_ID}
{VIDEO_URL}
{SCREENSHOT_URL}
```

백엔드가 replay 직전에 실제 `reportId`와 presigned URL로 치환한다.
