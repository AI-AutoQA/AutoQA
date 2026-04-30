# AutoQA

> AI 기반 자율 QA 에이전트 SaaS — 4주 데모 프로젝트

AutoQA는 사용자가 테스트 대상 URL과 시나리오를 입력하면, AI가 Playwright 테스트 스크립트를 자동 생성하고 실행한 뒤 결과를 실시간으로 보여주는 QA 자동화 플랫폼입니다.

---

## 디렉토리 구조

```
/
├── backend/        Spring Boot 3.4 (Java 17) — REST API, WebSocket, JPA
├── frontend/       React 18 + TypeScript + Vite + TailwindCSS + Zustand
├── playwright/     Node.js + Express — SQS 소비, Playwright 테스트 실행
├── ai/             FastAPI (Python 3.12) — 스크립트 생성 및 결과 분석
├── infra/
│   ├── docker-compose.yml        ← 로컈 개발용 (PostgreSQL, Redis, LocalStack, MinIO)
│   ├── ec2-setup/                ← 프로덕션 EC2 설정 (setup.sh, nginx.conf, docker-compose)
│   ├── terraform/main/           ← AWS 리소스 (VPC, RDS, SQS, S3, ECR, ECS, IAM)
│   └── SETUP-GUIDE.md            ← 프로덕션 인프라 구축 가이드
├── docs/           로컬 실행, API, 이벤트, 데모 시나리오 문서
└── .gitlab/        MR 템플릿
```

---

## 서비스 역할

| 서비스 | 역할 |
|---|---|
| **backend** | 프로젝트·잡·결과 관리 REST API, Redis→WebSocket 실시간 로그 중계 |
| **frontend** | 대시보드, 프로젝트/잡 관리 UI, 실시간 로그 콘솔 |
| **playwright** | SQS long-polling으로 잡 수신 → Playwright 브라우저 테스트 실행 |
| **ai** | testType·scenarioPrompt 기반 Playwright 스크립트 생성, 결과 분석 |
| **infra/docker-compose** | 로컈 개발용 인프라 (PostgreSQL, Redis, LocalStack, MinIO) |
| **infra/ec2-setup** | 프로덕션 EC2: Backend/Frontend/Redis/Jenkins 컨테이너 + Nginx |
| **infra/terraform** | AWS 클라우드: VPC, RDS, SQS, S3, ECR, ECS Fargate, IAM |

---

## 로컬 실행 순서

```bash
# 1. 인프라 서비스 먼저 기동
cd infra
cp .env.example .env
docker compose up -d postgres redis localstack minio

# 2. 전체 빌드 및 기동
docker compose up --build
```

접속 주소:
- Frontend: http://localhost:3000
- Backend API: http://localhost:8080
- AI 서버: http://localhost:8000
- MinIO Console: http://localhost:9001 (계정: `minioadmin` / `minioadmin1234`)

자세한 내용은 [docs/local-run.md](docs/local-run.md)를 참조하세요.

---

## 데모 시나리오

[docs/demo-scenario.md](docs/demo-scenario.md) 참조

---

## 프로덕션 배포

[infra/SETUP-GUIDE.md](infra/SETUP-GUIDE.md) 상세 가이드 오켈

**프로덕션 구조**:
- 외부 EC2: Backend + Frontend + Redis + Jenkins (Docker 컨테이너)
- AWS: VPC, RDS PostgreSQL 15, SQS, S3, ECR, ECS Fargate (Playwright Worker)
- AWS EC2: AI 서버 (g6.xlarge On-Demand, NVIDIA L4 24GB, Docker Compose)

---

## 문서 목록

| 문서 | 내용 |
|---|---|
| [docs/local-run.md](docs/local-run.md) | 로컬 개발 환경 구성 및 실행 방법 |
| [docs/jenkins-setup.md](docs/jenkins-setup.md) | Jenkins CI/CD 파이프라인 설정 가이드 |
| [docs/api-overview.md](docs/api-overview.md) | REST API 엔드포인트 목록 |
| [docs/realtime-events.md](docs/realtime-events.md) | Redis Pub/Sub & WebSocket 이벤트 명세 |
| [docs/demo-scenario.md](docs/demo-scenario.md) | 데모 시연 시나리오 |
| [docs/qa-pipeline-sqs-contract.md](docs/qa-pipeline-sqs-contract.md) | SQS 기반 Playwright 분석/실행 계약 및 산출물 규격 |
| [docs/playwright-sqs-request-examples.md](docs/playwright-sqs-request-examples.md) | 배포 Playwright Worker SQS 요청/검증 예시 |
| [docs/cloudwatch-server-debug-dashboard.md](docs/cloudwatch-server-debug-dashboard.md) | 서버 환경 디버그용 CloudWatch 대시보드와 Logs Insights 쿼리 |
| [docs/qa-ai-scenario-generation-contract.md](docs/qa-ai-scenario-generation-contract.md) | AI 서버용 QA 시나리오 생성 계약 |
