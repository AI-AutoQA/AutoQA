# 실시간 이벤트 명세

AutoQA의 실시간 로그는 **Redis Pub/Sub → Backend WebSocket → Frontend** 경로로 전달됩니다.  
SQS는 잡 큐잉에만, SNS는 완료 알림에만 사용합니다.

---

## 흐름 개요

```
Playwright Worker
  └─ Redis PUBLISH  autoqa:progress:{jobId}  "{...}"
        │
Backend (RedisProgressSubscriber)
  └─ Redis SUBSCRIBE  autoqa:progress:*
        │
        └─ WebSocket  /ws/jobs/{jobId}/logs
              │
            Frontend (LogConsole.tsx)
```

---

## Redis Pub/Sub

### 채널 이름

```
autoqa:progress:{jobId}
```

- `{jobId}`: `test_jobs.id` (Long 정수)

### 메시지 형식

Worker가 발행하는 메시지는 JSON 문자열입니다.

```json
{
  "timestamp": "2026-04-20T09:00:00.000Z",
  "message": "[START] Job #42 | type=smoke | url=https://example.com"
}
```

| 필드 | 타입 | 설명 |
|---|---|---|
| `timestamp` | ISO 8601 string | 이벤트 발생 시각 (UTC) |
| `message` | string | 로그 본문 |

### Worker 발행 예시

```js
const channel = `autoqa:progress:${jobId}`;
const entry = JSON.stringify({ timestamp: new Date().toISOString(), message });
await redis.publish(channel, entry);
```

---

## WebSocket

### 연결 URL

```
ws://{host}/ws/jobs/{jobId}/logs
```

- 경로 파라미터 `{jobId}`: Long 정수
- 인증: 없음 (데모 환경)

### 메시지

Backend가 Redis 수신 메시지를 그대로 클라이언트로 전달합니다.

```json
{
  "timestamp": "2026-04-20T09:00:05.123Z",
  "message": "[PLAYWRIGHT] Running tests..."
}
```

### Frontend 연결 예시

```ts
const ws = new WebSocket(`ws://${location.host}/ws/jobs/${jobId}/logs`);

ws.onmessage = (event) => {
  const entry = JSON.parse(event.data); // { timestamp, message }
};
```

---

## SQS 메시지

AutoQA는 작업 유형에 따라 두 개의 큐를 사용합니다.

| 큐 | 로컈 (LocalStack) | 프로덕션 (AWS) | 역할 |
|---|---|---|---|
| 분석 큐 | `qa-analysis-queue` | `autoqa-analyze-queue` | Backend → AI 서버 테스트 분석 요청 |
| 실행 큐 | `qa-execute-queue` | `autoqa-execute-queue` | AI 서버 → Playwright Worker 실행 요청 |

### 분석 큐 메시지 형식

Backend가 테스트 잡 생성 시 분석 큐에 발행합니다.

```json
{
  "jobId": 42,
  "projectId": 7,
  "baseUrl": "https://example.com",
  "testType": "smoke",
  "scenarioPrompt": ""
}
```

| 필드 | 타입 | 설명 |
|---|---|---|
| `jobId` | number | `test_jobs.id` |
| `projectId` | number | `projects.id` |
| `baseUrl` | string | 테스트 대상 URL |
| `testType` | string | `smoke` \| `regression` \| `custom` |
| `scenarioPrompt` | string | custom 타입일 때 AI 프롬프트 |

---

## SNS 완료 알림

잡이 `PASSED` 또는 `FAILED` 상태로 전환될 때 Backend가 발행합니다.

- **Topic ARN**: `arn:aws:sns:{region}:000000000000:autoqa-notifications`
- **Subject**: `AutoQA Job PASSED` 또는 `AutoQA Job FAILED`
- **Message**: `Job #42 for project [MyApp] completed with status: PASSED`

---

## 로그 메시지 접두어 규칙

Worker가 Redis에 발행하는 `message` 필드는 아래 접두어를 가집니다.

| 접두어 | 의미 |
|---|---|
| `[START]` | 잡 시작 |
| `[AI]` | AI 스크립트 생성 단계 |
| `[PLAYWRIGHT]` | 브라우저 실행/테스트 단계 |
| `[S3]` | 결과 업로드 단계 |
| `[DONE]` | 잡 완료 |
| `[ERROR]` | 오류 발생 |
