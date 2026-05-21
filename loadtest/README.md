# AutoQA k6 부하 테스트

로컬 백엔드 (`http://localhost:8080`) 에 대한 k6 시나리오 모음.

## 사전 준비

1. k6 설치
   ```bash
   # Windows (Chocolatey)
   choco install k6
   # 또는 Docker 로 실행 (설치 없이): docker run --rm -i grafana/k6 run - < 01-smoke.js
   ```

2. 백엔드 + 인프라 띄우기
   ```bash
   cd infra && docker compose up -d postgres redis localstack
   cd ../backend && ./gradlew bootRun --args='--spring.profiles.active=local'
   ```

3. 테스트 계정 1개 — `testuser` / `Testpass1234`
   - DB 에 미리 INSERT 해두기 (이전에 사용했던 BCrypt hash + INSERT 명령 그대로)

4. (선택, `03-scenarios-read.js` 용) Redis 에 시나리오 데이터 시딩
   ```bash
   bash setup-test-data.sh
   ```

## 실행

### 1) Smoke — 기본 동작 확인 (5 VU × 30s)

```bash
k6 run 01-smoke.js
```

목적: 모든 의존성 (DB / Redis / 백엔드) 이 정상 응답하는지. 실패율 1% 미만 / p95 500ms 미만 통과해야 다음 단계로.

### 2) /start 부하 (10 → 30 VU, 약 3분)

```bash
k6 run 02-start-flow.js
```

목적: Secrets Manager 저장 + Redis state SET + SQS publish + WS 발행이 모두 일어나는 가장 무거운 경로의 p95 측정. 2초 넘으면 어디가 병목인지 백엔드 로그 + 메트릭 확인.

### 3) 조회 부하 (20 → 50 VU, 약 4분)

```bash
bash setup-test-data.sh                    # 먼저 데이터 준비
REPORT_ID=test-scenarios-001 k6 run 03-scenarios-read.js
```

목적:
- `GET /api/qa/reports` — DB 인덱스 / N+1 / reportJson eager fetch 검증
- `GET /api/qa/reports/{id}/scenarios-preview` — Redis read 성능 검증

## 환경변수 override

| 변수 | 기본값 | 설명 |
|---|---|---|
| `BASE_URL` | `http://localhost:8080` | 백엔드 주소 |
| `USERNAME` | `testuser` | 로그인 계정 |
| `PASSWORD` | `Testpass1234` | |
| `REPORT_ID` | `test-scenarios-001` | (03 전용) 시드 데이터 ID |

예:
```bash
BASE_URL=http://localhost:8080 USERNAME=foo PASSWORD=bar k6 run 02-start-flow.js
```

## 결과 읽는 법

k6 종료 시 다음 요약 출력:

```
http_req_duration..........: avg=312ms  p(95)=1.2s        ← 1.2초 넘으면 병목
http_req_failed............: 0.50%                         ← 실패율
http_reqs..................: 5234       349.6/s            ← 총 요청, RPS
iteration_duration.........: avg=...
vus.......................: 30          min=0  max=30
```

thresholds 통과 실패 시 빨간색 + exit code != 0.

## 알려진 약점 (k6 가 증명할 것)

| 영역 | 이슈 | k6 결과 |
|---|---|---|
| DB | 인덱스 0개, N+1, reportJson eager | `/api/qa/reports` p95 폭증 |
| JPA INSERT | IDENTITY PK 라 배치 insert 비활성 | persistTree (시나리오 100개) 저장 느림 |
| SQS Consumer | maxNumberOfMessages=1, single-thread | 결과 큐 적체 시 처리율 ↓ |

## 정리 (테스트 후)

```bash
# 시드한 Redis 키 정리
docker exec -i redis redis-cli -a redis1234 DEL \
  "qa:pipeline:test-scenarios-001" \
  "qa:scenarios:test-scenarios-001:meta" \
  "qa:scenarios:test-scenarios-001:scenarios"

# /start 부하로 만들어진 가짜 reportId 들도 24h TTL 로 자동 만료됨
```
