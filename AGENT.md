# AGENT.md — AutoQA 설계서

> 이 문서는 "AutoQA 시스템 개요 보고서"에 기반한 **서비스 설계 기준 문서**입니다.
> 실제 인프라 배치 절차는 [INFRA-SETUP-GUIDE.md](INFRA-SETUP-GUIDE.md)를 참조하세요.

---

## 1. 서비스 개요

- **서비스명**: AutoQA
- **한 줄 정의**: URL 하나만 입력하면, AI와 브라우저 자동화가 **웹 분석 → QA 시나리오 생성 → 액션 실행 → 리포트 생성**까지 자동 수행하는 SaaS.
- **프로젝트 기간**: 4주 데모
- **핵심 가치**: "수동 QA 작성 제로" — 사람은 URL만 던지고, 시스템이 나머지를 처리.

### 목표 사용자 흐름
1. Frontend(외부 EC2에서 호스팅)에 도메인으로 접속 → URL(+선택적 로그인 정보) 입력
2. 비동기로 분석/생성/실행/리포트가 진행
3. 실시간 진행률과 최종 리포트를 대시보드에서 확인

---

## 2. 시스템 구성 (4-tier)

| 컴포넌트 | 스택 | 배치 위치 | 상시 ON |
|---|---|---|---|
| **Frontend** | React 18 + TS + Vite + Tailwind + Zustand | **외부 EC2 (Nginx 정적 서빙)** | O |
| **Backend** | Spring Boot 3.4 (Java 17) | **외부 EC2 (Docker 컨테이너)** | O |
| **Jenkins (CI/CD)** | Jenkins LTS | **외부 EC2 (같은 호스트)** | O |
| **CloudWatch Agent** | AWS Unified Agent | **외부 EC2 (같은 호스트)** → 본 계정 CloudWatch로 로그/메트릭 전송 | O |
| **AI Server** | FastAPI (Python 3.12) + Gemma 계열 모델 | **GCP** Cloud Run GPU (또는 GKE) | X (요청 시) |
| **Playwright Worker** | Node.js + Playwright | AWS **본 계정** ECS/EC2 Auto Scaling 0~4 | X (요청 시) |

### 외부 EC2 호스트 구성 (xlarge 1대, 올인원)
한 대의 EC2에서 아래 컨테이너/에이전트가 공존합니다:
- **Nginx** (80/443) — 리버스 프록시 + Frontend 정적 서빙 + Backend API 프록시 + Jenkins 프록시
- **Frontend 정적 빌드 산출물** (`/var/www/autoqa-frontend`)
- **Backend 컨테이너** (내부 포트 8080)
- **Jenkins 컨테이너** (내부 포트 8080 → 호스트 예: 8081, 또는 Nginx 경로 `/jenkins/`)
- **CloudWatch Agent** (systemd) — 본 계정 CloudWatch로 로그 푸시 (Cross-account Role 사용)

### 공유 인프라 (AWS 본 계정, 상시)
- **PostgreSQL (RDS)**: 영구 메타데이터
- **Redis (ElastiCache)**: 실시간 상태/로그 스트리밍
- **SQS**: 비동기 작업 큐 (analyze / execute / DLQ)
- **S3**: 산출물 저장 (스크린샷, JSON, 리포트, 로그)
- **Secrets Manager**: 시크릿 저장 (특히 사용자 로그인 정보 일시 저장)
- **CloudWatch**: 로그/메트릭/알람 (**외부 EC2의 로그도 여기로 집계**)
- **ECR**: 컨테이너 이미지 저장소

---

## 3. 접근 방식 (네트워크)

### 외부(사용자) 진입점 — **도메인 기반만 허용**

| URL 예시 | 라우팅 대상 |
|---|---|
| `https://autoqa.example.com/` | Nginx → Frontend 정적 파일 |
| `https://autoqa.example.com/api/*` | Nginx → Backend (`127.0.0.1:8080`) |
| `https://autoqa.example.com/ws/*` | Nginx → Backend WebSocket 업그레이드 |
| `https://autoqa.example.com:8443/` 또는 `https://ci.autoqa.example.com/` | Nginx → Jenkins (`127.0.0.1:8081`) |

정책:
- **IP 직접 접근 차단**: Nginx `server_name`으로 도메인 미일치 시 444 응답.
- **HTTPS 강제**: Let's Encrypt(certbot) 발급. 80 → 443 리다이렉트, HSTS 헤더.
- **포트 정책**: 기본 443만 공개, Jenkins는 별도 도메인 또는 고정 포트(`:8443`)로 분리.
- **Jenkins 추가 보호**: IP 화이트리스트(사내/VPN IP) + Basic Auth.

### 내부 호출
- 외부 EC2(Backend) → **AWS 본 계정**의 SQS / Redis / PostgreSQL / S3 / Secrets Manager / CloudWatch
  - **Cross-account AssumeRole**로 권한 획득
  - RDS/Redis 접근은 **외부 EC2 Elastic IP 화이트리스트**(보안그룹) 또는 VPC Peering
- 외부 EC2(Backend) → **GCP AI API** (HTTPS + API Key/Identity Token)
- Playwright Worker(본 계정 VPC) → SQS / Secrets Manager / S3 / Redis / PostgreSQL
- 외부 EC2(CloudWatch Agent) → **본 계정 CloudWatch Logs/Metrics** (AssumeRole)

---

## 4. 디렉토리 구조

```
/
├── backend/        Spring Boot — REST API, WebSocket, 작업 오케스트레이션
├── frontend/       React — 대시보드, 실시간 진행률 UI
├── playwright/     Node.js — SQS 소비, 웹 분석, 액션 수행, 리포트 생성
├── ai/             FastAPI — 시나리오/액션 JSON 생성
├── infra/          docker-compose(로컬), LocalStack, Terraform(예정),
│                   외부 EC2용 nginx.conf / cloudwatch-agent.json / Jenkinsfile
├── docs/           API, 이벤트, 데모 시나리오 문서
├── AGENT.md                 ← 설계 기준 (이 문서)
├── INFRA-SETUP-GUIDE.md     ← 클라우드 배치 단계별 가이드
└── README.md
```

---

## 5. 핵심 작업 처리 흐름

```
[User] ──https──▶ autoqa.example.com
                       │
                       ▼
         ┌────────────────────────────────────┐
         │      외부 EC2 (xlarge 1대)          │
         │ ┌────────────────────────────────┐ │
         │ │ Nginx (80/443, :8443)          │ │
         │ │  ├─ /          → Frontend 정적 │ │
         │ │  ├─ /api, /ws  → Backend(8080) │ │
         │ │  └─ /jenkins   → Jenkins(8081) │ │
         │ └────────────────────────────────┘ │
         │  Backend  Jenkins  Frontend(static) │
         │  CloudWatch Agent ───────────────┐ │
         └──────────────┬───────────────────┼─┘
                        │ AssumeRole         │ AssumeRole (logs/metrics)
                        ▼                    ▼
         ┌─────────── AWS 본 계정 ─────────────┐
         │ SQS  Redis  RDS  S3  Secrets Mgr   │
         │ ECR  ECS(Playwright Worker 0~4)    │
         │ CloudWatch Logs/Metrics ◀──────────┘
         └────────────────────────────────────┘
                        │
                        ▼ (Backend/Worker가 호출)
               ┌──────── GCP ────────┐
               │ AI Server (Cloud Run GPU, 0~2) │
               └────────────────────────────────┘
```

### 요청 단계
1. Frontend(도메인) 접속 → URL 입력 → `POST /api/v1/qa-requests` (Nginx 경유 Backend)
2. Backend: DB `qa_requests` INSERT, Secrets Manager에 로그인 정보 **일시 저장**(`secretRef` 생성)
3. Backend: SQS `analyze-queue` 발행 (payload엔 `secretRef`만)
4. ECS Playwright Worker 0→1 스케일아웃, 메시지 수신
5. Worker: Secrets Manager에서 로그인 정보 조회 → 대상 URL 분석 → S3/DB/Redis 갱신
6. Backend(또는 Worker): GCP AI 호출 → 시나리오/액션 JSON → S3
7. SQS `execute-queue` 발행 → Worker 실행 → 리포트 S3/DB 갱신
8. 작업 종료 → Secrets Manager 로그인 정보 **삭제/만료**
9. Frontend가 `/ws/qa-requests/{id}/progress` WebSocket 수신

---

## 6. 데이터 저장 책임 분리

| 저장소 | 저장 대상 | 수명 |
|---|---|---|
| **PostgreSQL (RDS)** | 사용자, QA 요청, 실행 이력, 페이지 결과 메타, 리포트 메타 | 영구 |
| **Redis (ElastiCache)** | 실시간 실행 상태, 단계 로그, 단기 캐시, 진행률 | 휘발 (TTL 수 시간) |
| **S3** | 스크린샷, DOM JSON, 액션 JSON, 최종 리포트, 로그 산출물 | Lifecycle (30일→IA→Glacier→180일 삭제) |
| **SQS** | 작업 메시지(analyze/execute), DLQ | 큐 처리 시점까지 |
| **Secrets Manager** | 운영 시크릿(영구), **QA 로그인 정보(작업 단위 일시)** | 영구 / 작업 종료 시 삭제 |
| **CloudWatch Logs** | 외부 EC2(Nginx/Backend/Jenkins/System) + Worker + Lambda 로그 | Retention 30일 |

---

## 7. API 개요

### Backend (외부 EC2, `https://autoqa.example.com/api`)
- `POST /api/v1/qa-requests` — URL + (로그인 정보) 제출, 작업 시작
- `GET  /api/v1/qa-requests/{id}` — 상태/메타 조회
- `GET  /api/v1/qa-requests/{id}/report` — 최종 리포트 조회
- `WS   /ws/qa-requests/{id}/progress` — 실시간 진행률
- `PATCH /api/v1/executions/{id}/status` — Worker 상태 보고 (내부, HMAC 토큰)
- `POST  /api/v1/executions/{id}/result` — Worker 결과 업로드 (내부)

### AI (GCP)
- `POST /api/generate/scenario` — 분석 JSON → QA 시나리오 생성
- `POST /api/generate/actions` — 시나리오 → 액션 JSON 생성

---

## 8. 보안 설계

1. **QA 로그인 정보**: Frontend 입력 → Backend 수신 → Secrets Manager **일시 저장** → SQS 메시지엔 `secretRef`만 → Worker가 실행 직전 조회 → 작업 종료 시 삭제/만료.
2. **도메인 기반 접근만 허용**: Nginx `server_name` 미일치 시 444. 공인 IP 직접 접근 차단.
3. **HTTPS 필수**: Let's Encrypt, TLS 1.2+, HSTS, 80→443 리다이렉트.
4. **Jenkins 보호**: 경로/포트 분리 + IP 화이트리스트 + Basic Auth(또는 OAuth).
5. **IAM (Cross-account)**: 외부 EC2의 인스턴스 프로파일 Role → 본 계정 Role AssumeRole. Backend/Worker/CloudWatch Agent 용도별 Role 분리, 최소 권한.
6. **Worker ↔ Backend 내부 API**: HMAC 서명 또는 SigV4, 내부 전용 경로 접두사.
7. **전송/저장 암호화**: HTTPS, S3 SSE-S3, RDS/Redis at-rest 암호화 ON.
8. **비밀값 주입**: 평문 env 금지. Docker는 `--env-file`(0600) 또는 런타임에 Secrets Manager 조회.

---

## 9. 오토스케일링 정책

| 컴포넌트 | 기본 | 최대 | 트리거 |
|---|---|---|---|
| 외부 EC2 (Frontend+Backend+Jenkins) | 1 | 1 (수직 확장 위주) | 수동 |
| Playwright Worker | **0** | 4 | SQS `ApproximateNumberOfMessagesVisible` |
| AI (GCP) | **0** | 2 | 요청 동시성 |

> 외부 EC2는 1대 상시 유지. 장애 시 AMI 기반 재기동.
> Playwright·AI는 유휴 시 0대 → 비용 최소화.

---

## 10. CI/CD 파이프라인 (외부 EC2의 Jenkins가 수행)

| 파이프라인 | 빌드 산출물 | 배포 타겟 |
|---|---|---|
| `frontend-pipeline` | Vite 정적 빌드 | **같은 EC2의 Nginx 서빙 디렉토리**에 복사 + `nginx -s reload` (백업으로 S3 업로드 병행) |
| `backend-pipeline` | Docker 이미지 | ECR push → **같은 EC2에서 `docker compose up -d` 재기동** |
| `playwright-pipeline` | Docker 이미지 | 본 계정 ECR push → ECS Task Definition 갱신 |
| `ai-pipeline` | Docker 이미지 | GCP Artifact Registry push → Cloud Run 배포 |

공통 정책:
- PR: lint + 단위 테스트
- main merge: 이미지 태그 = 커밋 SHA + `latest`
- 배포 후 헬스체크(`/actuator/health`, `/healthz`) 실패 시 이전 태그로 롤백

---

## 11. 모니터링 & 알람 (CloudWatch Agent 기반)

외부 EC2에 **AWS Unified CloudWatch Agent**를 설치하여 본 계정 CloudWatch로 통합 전송합니다.

### 외부 EC2에서 수집
- **로그**
  - `/var/log/nginx/access.log`, `error.log` → `/autoqa/ec2/nginx`
  - Backend 컨테이너 stdout → `/autoqa/ec2/backend`
  - Jenkins 로그 → `/autoqa/ec2/jenkins`
  - `/var/log/syslog`, `messages` → `/autoqa/ec2/system`
- **메트릭**: CPU, Memory, Disk, Network, Docker 컨테이너별 리소스
- **커스텀**: Backend `/actuator/prometheus` 또는 StatsD 경유

### 본 계정에서 수집
- Playwright Worker(ECS) 로그/메트릭, RDS, Redis, SQS, Lambda
- AI(GCP)는 Cloud Logging → 필요 시 Pub/Sub + Lambda로 CloudWatch 포워딩

### 알람
- SQS 적체(`ApproximateAgeOfOldestMessage`), DLQ 메시지
- ECS CPU/메모리, RDS FreeableMemory
- **외부 EC2**: CPU 80%↑, Disk 85%↑, Nginx 5xx 급증, Backend 컨테이너 down 감지
- SNS Topic `autoqa-alerts` → Slack Webhook

---

## 12. 비용 정책

### 상시 비용
- **외부 EC2 xlarge 1대** (Frontend+Backend+Jenkins 올인원 → 엔드포인트 3개 → 1개로 축소)
- RDS(db.t4g.small), Redis(cache.t4g.micro)
- S3 스토리지, CloudWatch Logs Retention 30일

### 요청 기반 비용
- Playwright Worker 가동 시간, AI GPU 가동 시간, 대용량 산출물 보관

### 최적화 원칙
- Worker/AI 기본 0대 (SQS/요청 기반 스케일)
- S3 Lifecycle로 오래된 산출물 자동 삭제
- ECR Lifecycle로 이미지 정리
- CloudWatch Logs Retention 설정(무제한 방지)

---

## 13. 로컬 개발 모드

운영과 동일한 아키텍처를 **로컬에서 재현**하기 위해 `infra/docker-compose.yml`:
- PostgreSQL, Redis, **LocalStack**(SQS/S3/Secrets Manager 대체), **MinIO**(옵션)
- Frontend/Backend/Playwright/AI 컨테이너 기동

```bash
cd infra
cp .env.example .env
docker compose up --build
```

접속:
- Frontend: http://localhost:3000
- Backend: http://localhost:8080
- AI: http://localhost:8000
- MinIO Console: http://localhost:9001

---

## 14. 구현 현황

### 완료
- [x] 로컬 인프라 (docker-compose, LocalStack, MinIO, Redis, Postgres)
- [x] Backend 도메인/REST/WebSocket 골격
- [x] Playwright Worker (SQS 폴링, 실행, 산출물 업로드)
- [x] AI FastAPI (시나리오/액션 생성 스텁)
- [x] Frontend 대시보드 + 실시간 로그
- [x] Dockerfile 전체 서비스

### 진행 필요
- [ ] **외부 EC2 프로비저닝** (User Data/Ansible): Docker, Nginx, Jenkins, CloudWatch Agent, certbot
- [ ] **Nginx 리버스 프록시 설정**: 도메인 라우팅(Frontend/Backend/Jenkins), HTTPS, IP 직접 접근 차단
- [ ] **CloudWatch Agent 설정**(`amazon-cloudwatch-agent.json`) + 본 계정 Cross-account Role
- [ ] **Cross-account AssumeRole**: 외부 EC2 → 본 계정 리소스(SQS/RDS/Redis/S3/Secrets/CloudWatch)
- [ ] Terraform 기반 AWS 본 계정 IaC
- [ ] Jenkins 파이프라인 4종 (frontend/backend/playwright/ai)
- [ ] GCP Cloud Run GPU 배포
- [ ] Playwright Worker ECS Auto Scaling (SQS 기반)
- [ ] CloudWatch 알람 + Slack 연동
- [ ] Secrets Manager 기반 QA 로그인 일시 저장 플로우
- [ ] S3 Lifecycle 정책 적용
- [ ] 인증/인가(로그인, JWT)
- [ ] 단위/통합 테스트 커버리지
- [ ] AI 실제 모델(Gemma) 연결 및 프롬프트 튜닝

---

## 15. 관련 문서

| 문서 | 역할 |
|---|---|
| [INFRA-SETUP-GUIDE.md](INFRA-SETUP-GUIDE.md) | 초보자용 클라우드 단계별 구축 가이드 |
| [README.md](README.md) | 프로젝트 간단 소개 및 로컬 실행 |
| [docs/api-overview.md](docs/api-overview.md) | REST API 상세 |
| [docs/realtime-events.md](docs/realtime-events.md) | Redis Pub/Sub & WebSocket 이벤트 |
| [docs/demo-scenario.md](docs/demo-scenario.md) | 데모 시연 시나리오 |
| [docs/local-run.md](docs/local-run.md) | 로컬 실행 상세 |
