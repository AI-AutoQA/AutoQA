# 로컬 실행 가이드

## 사전 요구사항

| 도구 | 권장 버전 |
|---|---|
| Docker Desktop | 4.x 이상 |
| Java (개별 백엔드 실행 시) | 17 |
| Node.js (개별 실행 시) | 20 LTS |
| Python (개별 실행 시) | 3.12 |

---

## 빠른 시작 (전체 docker compose)

```bash
cd infra
cp .env.example .env          # 환경변수 복사 (기본값으로 바로 사용 가능)
docker compose up --build
```

| 서비스 | URL |
|---|---|
| Frontend | http://localhost:3000 |
| Backend API | http://localhost:8080 |
| AI 서버 | http://localhost:8000 |
| MinIO Console | http://localhost:9001 |
| LocalStack | http://localhost:4566 |

---

## 서비스별 개별 실행

### 인프라만 먼저 기동

```bash
cd infra
docker compose up -d postgres redis localstack minio
```

### Backend

```bash
cd backend
./gradlew bootRun
```

### Frontend

```bash
cd frontend
npm install
npm run dev
```

### Playwright Worker

```bash
cd playwright
cp .env.example .env   # 없으면 infra/.env.example 참고
npm install
npx playwright install chromium
npm start
```

### AI 서버

```bash
cd ai
python -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

---

## 환경변수 설명

`infra/.env.example` 파일을 복사하여 `infra/.env`로 사용합니다.  
기본값은 로컬 docker compose 환경에 맞게 설정되어 있어 별도 수정 없이 실행 가능합니다.

| 변수 | 설명 | 기본값 |
|---|---|---|
| `POSTGRES_PASSWORD` | PostgreSQL 비밀번호 | `autoqa1234` |
| `REDIS_PASSWORD` | Redis 비밀번호 | `redis1234` |
| `AWS_REGION` | LocalStack 리전 | `ap-northeast-2` |
| `MINIO_ROOT_USER` | MinIO 루트 계정 | `minioadmin` |
| `MINIO_ROOT_PASSWORD` | MinIO 루트 비밀번호 | `minioadmin1234` |

---

## LocalStack SQS 확인

```bash
# 큐 목록 확인
aws --endpoint-url=http://localhost:4566 sqs list-queues --region ap-northeast-2

# 분석 요청 큐 테스트
aws --endpoint-url=http://localhost:4566 sqs receive-message \
  --queue-url http://localhost:4566/000000000000/qa-analysis-queue \
  --region ap-northeast-2

# 실행 요청 큐 테스트
aws --endpoint-url=http://localhost:4566 sqs receive-message \
  --queue-url http://localhost:4566/000000000000/qa-execute-queue \
  --region ap-northeast-2
```

---

## MinIO 버킷 확인

MinIO Console (http://localhost:9001) 에 접속하거나 mc CLI를 사용합니다.

```bash
mc alias set local http://localhost:9000 minioadmin minioadmin1234
mc ls local/autoqa-results
```

---

## 자주 겪는 문제

| 증상 | 해결 |
|---|---|
| LocalStack 헬스체크 실패 | `docker compose restart localstack` |
| PostgreSQL 연결 거부 | 포트 5432가 이미 사용 중인지 확인 |
| Playwright 브라우저 없음 | `cd playwright && npx playwright install chromium` |
| AI 서버 모듈 없음 | `pip install -r ai/requirements.txt` |
