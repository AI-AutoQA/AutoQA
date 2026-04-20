# AutoQA 구현 현황 (Implementation Agent)

## 프로젝트 개요
AutoQA: AI 기반 자율 QA 에이전트 SaaS (4주 데모 목표)

## 디렉토리 구조
```
/backend        Spring Boot 3.4 (Java 17, Gradle)
/frontend       React 18 + TypeScript + Vite + TailwindCSS + Zustand
/playwright     Node.js + Express + Playwright (Worker)
/ai             FastAPI (Python 3.12)
/infra          docker-compose + LocalStack + MinIO
```

## 서비스 플로우
1. 사용자가 프로젝트 생성 (Frontend → Backend API)
2. 테스트 잡 생성 시 Backend → SQS 발행
3. Playwright Worker가 SQS long-polling으로 잡 수신
4. AI 서버에서 테스트 스크립트 생성 (custom 타입)
5. Playwright로 테스트 실행
6. 진행 로그 → Redis Pub/Sub → Backend WebSocket → Frontend 실시간 표시
7. 결과 → MinIO 업로드, Backend API에 저장
8. 완료/실패 시 SNS 알림

## API 엔드포인트 (Backend)
- GET/POST   /api/v1/projects
- GET/DELETE /api/v1/projects/{id}
- GET/POST   /api/v1/jobs?projectId=
- GET        /api/v1/jobs/{id}
- PATCH      /api/v1/jobs/{id}/status   (Worker 호출)
- GET        /api/v1/results/jobs/{jobId}
- POST       /api/v1/results             (Worker 호출)
- WS         /ws/jobs/{jobId}/logs

## AI API 엔드포인트
- POST /api/generate  → Playwright 테스트 스크립트 생성
- POST /api/analyze   → 결과 분석 및 권고사항 반환

## 실행 방법
```bash
cd infra
cp .env.example .env
docker compose up --build
```

## 구현 완료
- [x] 인프라 (docker-compose, LocalStack, MinIO, Redis, PostgreSQL)
- [x] 백엔드 도메인/API/WebSocket
- [x] Playwright Worker (SQS 폴링, 테스트 실행, MinIO 업로드)
- [x] AI FastAPI (스크립트 생성, 결과 분석)
- [x] Frontend (TypeScript, TailwindCSS, Zustand, 실시간 로그)
- [x] Dockerfile (전체 서비스)

## 미구현 / 추후
- [ ] Jenkinsfile
- [ ] 인증/인가
- [ ] 테스트 코드
- [ ] AI 모델 학습 연동
