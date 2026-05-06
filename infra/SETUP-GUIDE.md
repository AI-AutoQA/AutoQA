# AutoQA 인프라 구축 가이드 (초보자용)

> **준비된 것**: EC2 PEM 키 ✅ | 도메인 + TLS(HTTPS) 인증 ✅
>
> **이 가이드의 목표**: AWS 클라우드 리소스를 생성하고, EC2 서버를 설정하여
> AutoQA 서비스를 실제로 실행하는 것.

---

## 전체 흐름 한 눈에 보기

```
[내 노트북]                    [AWS 본 계정]               [외부 EC2]
    │                              │                           │
    ├─① 로컬 도구 설치             │                           │
    │  (AWS CLI, Terraform)        │                           │
    │                              │                           │
    ├─② EC2 IP 확인 ─────────────────────────────────────────►│ SSH 접속
    │                              │                           │ curl ifconfig.me
    │                              │                           │
    ├─③ Terraform 실행 ───────────►│ VPC, RDS, SQS,            │
    │                              │ S3, ECR, ECS,             │
    │                              │ IAM User 생성             │
    │                              │                           │
    ├─④ 출력값 저장                │ ◄── terraform output      │
    │  (NAT EIP 포함)              │                           │
    │                              │                           │
    ├─⑤ EC2 초기화 ──────────────────────────────────────────►│ setup.sh 실행
    │                              │                           │ (Docker, Nginx,
    │                              │                           │  Redis 설치)
    │                              │                           │
    ├─⑥ AWS 자격증명 설정 ──────────────────────────────────►│ aws configure
    │                              │                           │
    ├─⑦ 인증서 배치 + Nginx ──────────────────────────────────►│ 도메인 연결
    │                              │                           │
    ├─⑧ 컨테이너 실행 ───────────────────────────────────────►│ docker compose up
    │                              │                           │
    ├─⑨ NAT EIP UFW 등록 ─────────────────────────────────────►│ UFW 6379 제한
    │                              │                           │
    └─⑩ 동작 확인                 │                           │
```

---

## 소요 시간 예상

| 단계 | 작업 | 예상 시간 |
|---|---|---|
| ① | 로컬 도구 설치 | 10~20분 |
| ② | EC2 IP 확인 | 2분 |
| ③ | Terraform 실행 | 10~15분 (RDS 생성 시간 포함) |
| ④ | 출력값 저장 | 5분 |
| ⑤ | EC2 초기화 | 10~15분 |
| ⑥ | AWS 자격증명 설정 | 5분 |
| ⑦ | 인증서 배치 + Nginx 설정 | 5분 |
| ⑧ | 컨테이너 실행 | 10분 |
| ⑨ | NAT EIP UFW 등록 | 3분 |
| ⑩ | 동작 확인 | 5분 |
| **합계** | | **약 1~1.5시간** |

---

## 사전 지식: 이 인프라가 뭔지 이해하기

**두 가지 AWS 환경이 섞여 있습니다:**

- **본 계정(내 AWS)**: RDS(DB), SQS(메시지큐), S3(파일저장소),
  ECR(Docker 이미지), ECS(Playwright 자동화 실행) → Terraform으로 한 번에 생성
- **외부 EC2(빌린 서버)**: Backend API + Frontend + **Redis(캐시)** + Jenkins + CloudWatch Agent
  → Shell 스크립트로 수동 설치

> **왜 Redis를 EC2에 두나요?**
> AWS ElastiCache(관리형 Redis)는 VPC 전용이라 외부 EC2에서 접근이 불가능합니다.
> Backend와 ECS Worker 모두 같은 Redis에 접근해야 실시간 WebSocket 통신이 되므로,
> EC2에 Docker Redis를 설치하고 ECS Worker는 NAT Gateway 고정 IP로 접속합니다.

---

## 단계 ①: 로컬 환경 준비

> 내 노트북에 필요한 도구를 설치합니다.

### 1-1. AWS CLI 설치 및 설정

**AWS CLI가 설치되어 있는지 확인:**
```bash
aws --version
# 출력 예: aws-cli/2.x.x ...
```

설치가 안 되어 있다면: https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html

**본 계정용 프로파일 설정:**
```bash
aws configure --profile autoqa-main
```
아래처럼 입력하라고 나옵니다. AWS 콘솔 → IAM → 보안 자격증명에서 발급한 값을 입력합니다:
```
AWS Access Key ID [None]: AKIA...        ← AWS 콘솔에서 발급한 Access Key
AWS Secret Access Key [None]: xxxxxxxx  ← AWS 콘솔에서 발급한 Secret Key
Default region name [None]: ap-northeast-2
Default output format [None]: json
```

**설정 확인:**
```bash
aws sts get-caller-identity --profile autoqa-main
# 정상이면 계정 ID, ARN이 출력됩니다
```

### 1-2. Terraform 설치 확인

```bash
terraform version
# 출력 예: Terraform v1.7.x
```

설치가 안 되어 있다면: https://developer.hashicorp.com/terraform/install

**버전이 1.7 미만이면 업그레이드 필요합니다.**

---

## 단계 ②: EC2 공인 IP 확인

> Terraform이 AWS 방화벽(Security Group)에서 이 IP만 RDS/Redis 접근을 허용합니다.
> 이 IP가 없으면 백엔드에서 DB에 접속할 수 없습니다.

**PEM 키 권한 설정 (Mac/Linux):**
```bash
chmod 400 /path/to/your-key.pem
```

**EC2에 SSH 접속:**
```bash
ssh -i /path/to/your-key.pem ubuntu@<EC2_공인_IP>
```
> `<EC2_공인_IP>`는 서버 제공자에게 받은 IP입니다.

**서버에서 공인 IP 확인:**
```bash
curl -s ifconfig.me
# 출력 예: 1.2.3.4
```
이 IP를 메모해 두세요. 다음 단계에서 사용합니다.

```bash
exit   # EC2에서 나오기
```

---

## 단계 ③: Terraform으로 AWS 리소스 생성

> 이 단계에서 RDS, SQS, S3, ECR, ECS, IAM 사용자 등이 한꺼번에 만들어집니다.
> Redis는 AWS ElastiCache 대신 EC2 Docker Redis를 사용합니다(⑤단계에서 설치).

### 3-1. 변수 파일 준비

```bash
cd infra/terraform/main
cp terraform.tfvars.example terraform.tfvars
```

`terraform.tfvars` 파일을 열어서 아래 값들을 실제 값으로 바꿉니다:

```hcl
aws_region  = "ap-northeast-2"
aws_profile = "autoqa-main"    # ← 단계 ①에서 만든 프로파일 이름

# 단계 ②에서 확인한 EC2 공인 IP
ext_ec2_eip = "1.2.3.4"        # ← 실제 EC2 IP로 변경

# RDS 데이터베이스 비밀번호 (16자 이상, 영문+숫자+특수문자 권장)
db_password = "MyStr0ng!Pass2024"  # ← 실제 비밀번호로 변경

# CloudWatch 알람 받을 이메일 (선택)
alert_email = "your@email.com"
```

> ⚠️ **`terraform.tfvars`는 절대 git에 올리지 마세요!**
> `.gitignore`에 이미 등록되어 있으니 실수로 올라가지는 않지만,
> 이 파일에는 비밀번호가 들어있어 외부에 노출되면 안 됩니다.

### 3-2. Terraform 초기화

```bash
terraform init
```

처음 실행하면 AWS 프로바이더 플러그인을 다운로드합니다. 완료되면:
```
Terraform has been successfully initialized!
```

### 3-3. 변경될 내용 미리 보기

```bash
terraform plan
```

`+` 로 시작하는 줄은 새로 만들어질 리소스입니다.
**에러가 없고 `Plan: X to add` 로 끝나면 정상입니다.**

에러가 나는 경우:
- `Error: No valid credential sources found` → 단계 ①의 `aws configure` 프로파일 이름 확인
- `Error: Invalid value for variable` → `terraform.tfvars` 값 확인

### 3-4. 실제 생성 실행

```bash
terraform apply
```

```
Do you want to perform these actions?
  Enter a value:
```
위 질문이 나오면 `yes` 입력 후 Enter.

**⏱ 약 15~20분 소요됩니다.** (RDS 생성에 시간이 걸립니다)

완료되면 아래처럼 출력됩니다:
```
Apply complete! Resources: XX added, 0 changed, 0 destroyed.

Outputs:
rds_endpoint = "autoqa.xxxxxxxxx.ap-northeast-2.rds.amazonaws.com"
nat_eip      = "13.125.x.x"   ← NAT Gateway 고정 IP (⑨단계에서 사용)
...
```

---

## 단계 ④: Terraform 출력값 저장

> 이 값들을 EC2 환경변수 파일에 넣어야 합니다.

아래 명령어를 실행하고 결과를 텍스트 파일에 복사해 두세요:

```bash
# infra/terraform/main 디렉토리에서 실행

# 일반 출력값 (RDS, Redis, SQS 등 엔드포인트)
terraform output

# IAM User Access Key (EC2에서 AWS 서비스 접근에 필요)
terraform output ec2_app_access_key_id
terraform output -raw ec2_app_secret_access_key     # ← 민감! 안전한 곳에 보관

terraform output ec2_jenkins_access_key_id
terraform output -raw ec2_jenkins_secret_access_key  # ← 민감! 안전한 곳에 보관
```

**저장해야 할 값 목록:**

| 변수명 | 용도 | 확인 명령 |
|---|---|---|
| `rds_endpoint` | DB 호스트 주소 | `terraform output rds_endpoint` |
| `nat_eip` | NAT Gateway 고정 IP (ECS Worker → EC2 Redis 허용) | `terraform output nat_eip` |
| `analyze_queue_url` | SQS 큐 URL | `terraform output analyze_queue_url` |
| `execute_queue_url` | SQS 큐 URL | `terraform output execute_queue_url` |
| `ai_queue_url` | AI SQS 큐 URL | `terraform output ai_queue_url` |
| `result_queue_url` | Worker/AI 완료 결과 SQS 큐 URL | `terraform output result_queue_url` |
| `artifacts_bucket` | S3 버킷 이름 | `terraform output artifacts_bucket` |
| `ecr_playwright_url` | Playwright Worker ECR URL (Jenkins CI/CD 용) | `terraform output ecr_playwright_url` |
| `ecr_ai_url` | AI 서버 ECR URL (GCP Cloud Run 대신 ECR 사용 시) | `terraform output ecr_ai_url` |
| `ecs_cluster_name` | ECS 클러스터 이름 (Jenkins 배포 시 사용) | `terraform output ecs_cluster_name` |
| `ecs_worker_service_name` | Playwright Worker ECS 서비스 이름 | `terraform output ecs_worker_service_name` |
| `ec2_app_access_key_id` | IAM 키 ID | `terraform output ec2_app_access_key_id` |
| `ec2_app_secret_access_key` | IAM 시크릿 | `terraform output -raw ec2_app_secret_access_key` |
| `ec2_jenkins_access_key_id` | Jenkins IAM 키 ID | `terraform output ec2_jenkins_access_key_id` |
| `ec2_jenkins_secret_access_key` | Jenkins IAM 시크릿 | `terraform output -raw ec2_jenkins_secret_access_key` |

> ⚠️ `secret_access_key` 두 개는 특히 중요합니다. **이 값은 지금만 확인 가능하고
> AWS 콘솔에서 다시 볼 수 없습니다.** (재발급은 가능하지만 번거롭습니다)

---

## 단계 ⑤: EC2 초기화 스크립트 실행

> EC2 서버에 Docker, Nginx, AWS CLI, CloudWatch Agent를 설치합니다.

### 5-1. 스크립트를 EC2에 업로드

**내 노트북에서 실행:**
```bash
# 프로젝트 루트에서 실행
scp -i /path/to/your-key.pem -r infra/ec2-setup ubuntu@<EC2_공인_IP>:~/ec2-setup
```

### 5-2. EC2에 SSH 접속

```bash
ssh -i /path/to/your-key.pem ubuntu@<EC2_공인_IP>
```

### 5-3. setup.sh 확인

`setup.sh`는 도메인이 `k14a101.p.ssafy.io`로 이미 설정되어 있습니다.
수정 없이 바로 실행 가능합니다.

> TLS 인증서는 EC2 서버의 `/etc/letsencrypt/live/p.ssafy.io/`를 그대로 사용합니다.  
> 별도 인증서 파일 업로드는 필요 없습니다.

### 5-4. 스크립트 실행

```bash
cd ~/ec2-setup
bash setup.sh
```

**⏱ 약 10~15분 소요됩니다.**

중간에 오류가 나면 오류 메시지를 복사해서 팀에 공유하세요.
완료되면 아래처럼 안내가 출력됩니다:
```
========================================
 설치 완료! 다음 단계를 수행하세요:
========================================
■ AWS 자격증명 설정...
```

---

## 단계 ⑥: EC2에 AWS 자격증명 설정

> EC2 서버가 RDS, Redis, SQS, S3, CloudWatch에 접근하려면
> AWS 자격증명이 필요합니다. 단계 ④에서 저장한 IAM Key를 여기에 입력합니다.

**EC2에 SSH 접속된 상태에서 실행:**

### 6-1. Backend + CloudWatch 용 자격증명

```bash
aws configure --profile autoqa-app
```
```
AWS Access Key ID [None]: <ec2_app_access_key_id 값>
AWS Secret Access Key [None]: <ec2_app_secret_access_key 값>
Default region name [None]: ap-northeast-2
Default output format [None]: json
```

### 6-2. Jenkins CI/CD 용 자격증명

```bash
aws configure --profile autoqa-jenkins
```
```
AWS Access Key ID [None]: <ec2_jenkins_access_key_id 값>
AWS Secret Access Key [None]: <ec2_jenkins_secret_access_key 값>
Default region name [None]: ap-northeast-2
Default output format [None]: json
```

### 6-3. 자격증명 동작 확인

```bash
# 자격증명이 잘 되었는지 확인 (에러 없이 계정 정보가 나오면 성공)
aws sts get-caller-identity --profile autoqa-app
aws sts get-caller-identity --profile autoqa-jenkins

# Jenkins가 Playwright 이미지를 ECR에 push하고 ECS를 갱신할 수 있는지 확인
aws ecr get-login-password --profile autoqa-jenkins --region ap-northeast-2 > /dev/null
aws ecs describe-services \
  --cluster autoqa-cluster \
  --services autoqa-worker \
  --profile autoqa-jenkins \
  --region ap-northeast-2
```

---

## 단계 ⑦: 인증서 확인 + Nginx 설정

> SSAFY 도메인은 Let's Encrypt 인증서가 `/etc/letsencrypt/live/p.ssafy.io/`에 이미 설치되어 있습니다.  
> nginx.conf가 이 경로를 그대로 참조하므로 별도 인증서 복사 작업은 필요 없습니다.

### 7-1. 인증서 경로 확인

```bash
sudo ls /etc/letsencrypt/live/p.ssafy.io/
# fullchain.pem  privkey.pem  cert.pem  chain.pem  README  이 파일들이 있으면 정상
```

인증서가 없다면 certbot으로 발급합니다:
```bash
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot certonly --standalone -d k14a101.p.ssafy.io
```

### 7-2. Nginx 설정 파일 배포

```bash
sudo cp ~/ec2-setup/nginx.conf /etc/nginx/sites-available/autoqa
sudo ln -sf /etc/nginx/sites-available/autoqa /etc/nginx/sites-enabled/autoqa
sudo rm -f /etc/nginx/sites-enabled/default
```

### 7-3. Nginx 문법 확인 및 재시작

```bash
sudo nginx -t              # 문법 오류 확인 (에러 없으면 OK)
sudo systemctl reload nginx
sudo systemctl status nginx   # active (running) 이면 정상
```

`nginx -t` 에서 `cannot load certificate` 오류가 나면 7-1의 인증서 경로를 다시 확인하세요.

---

## 단계 ⑧: 컨테이너 실행 (Backend + Jenkins)

> Docker Compose로 Backend API 서버와 Jenkins CI/CD 서버를 실행합니다.

### 8-1. .env 파일 준비

```bash
cd ~/ec2-setup
cp .env.example .env
```

### 8-2. .env 파일에 실제 값 입력

```bash
sudo nano /opt/autoqa/.env
```

> **nano 사용법**
> - 화살표 키로 커서 이동
> - 값을 수정한 뒤 **`Ctrl + O`** → Enter (저장)
> - **`Ctrl + X`** (나가기)
> - 실수했으면 **`Ctrl + Z`** (되돌리기)

단계 ④에서 저장한 Terraform 출력값으로 아래 항목들을 채웁니다:

```bash
# RDS (데이터베이스)
HOST_HOME=/home/ubuntu
DB_HOST=<terraform output rds_endpoint 값>
DB_NAME=autoqa
DB_USERNAME=autoqa
DB_PASSWORD=<terraform.tfvars에 설정한 db_password 값>

# Redis (캐시) — EC2 로컬 Docker Redis 사용
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=<terraform.tfvars에 설정한 redis_password 값>

# SQS (메시지 큐)
SQS_ANALYZE_URL=<terraform output analyze_queue_url 값>
SQS_EXECUTE_URL=<terraform output execute_queue_url 값>
SQS_AI_URL=<terraform output ai_queue_url 값>
SQS_RESULT_URL=<terraform output result_queue_url 값>

# S3 (파일 저장소)
S3_ARTIFACTS_BUCKET=<terraform output artifacts_bucket 값>

# AWS 리전
AWS_REGION=ap-northeast-2

# Jenkins 관리자 계정 (영문+숫자+특수문자 조합, 최소 12자 권장)
JENKINS_ADMIN_ID=admin
JENKINS_ADMIN_PASSWORD=<강력한 비밀번호 설정>
```

> **backend/frontend 이미지 경로(ECR URL)는 .env에 필요 없습니다.**  
> 두 서비스는 Jenkins가 EC2에서 직접 `docker build`로 생성한 로컬 이미지(`autoqa/backend:latest`, `autoqa/frontend:latest`)를 사용합니다.

### 8-3. 컨테이너 실행

`autoqa/backend:latest`와 `autoqa/frontend:latest`는 Jenkins 첫 빌드 후에야 생성되는 **로컬 이미지**입니다.  
지금은 redis와 jenkins만 먼저 실행합니다.

**① Jenkins 이미지 빌드 + redis/jenkins 실행:**

> **왜 이미지를 빌드하나요?**  
> 기본 `jenkins/jenkins:lts-jdk17` 이미지에는 **`configuration-as-code` 플러그인이 없습니다.**  
> 이 플러그인이 없으면 `casc.yaml`(계정/보안 설정)이 무시되어  
> Jenkins에 **로그인 없이 바로 접근**되는 보안 취약 상태가 됩니다.  
> `jenkins.Dockerfile`로 플러그인이 사전 설치된 커스텀 이미지를 빌드합니다.

```bash
cd ~/ec2-setup
# 커스텀 Jenkins 이미지 빌드 (플러그인 다운로드로 5~10분 소요)
sudo docker compose build jenkins
# redis + jenkins 실행
sudo docker compose up -d redis jenkins
```

> Jenkins 컨테이너 안에서 `docker build`, `docker compose`, `aws ecr`, `aws ecs`를 실행하므로
> Jenkins 이미지를 다시 빌드해야 최신 CLI 구성이 반영됩니다.

**실행 확인:**
```bash
sudo docker compose ps
# NAME        STATUS
# redis       Up
# jenkins     Up
```

> `https://k14a101.p.ssafy.io:8443` 접속 시 **로그인 화면**이 나와야 정상입니다.  
> 아이디/비밀번호는 `.env`의 `JENKINS_ADMIN_ID` / `JENKINS_ADMIN_PASSWORD` 값입니다.

**② Jenkins 설정 및 파이프라인 첫 실행** (다음 단계 참고):  
`https://k14a101.p.ssafy.io:8443` 에 접속하여 backend/frontend 파이프라인을 실행합니다.  
→ 자세한 방법은 [`docs/jenkins-setup.md`](../docs/jenkins-setup.md) 참고

**③ backend + frontend 추가 실행** (Jenkins 첫 빌드 완료 후):
```bash
cd ~/ec2-setup
sudo docker compose up -d backend frontend
```

**전체 컨테이너 상태 확인:**
```bash
sudo docker compose ps
# NAME        STATUS
# backend     Up (healthy)
# frontend    Up (healthy)
# redis       Up (healthy)
# jenkins     Up (healthy)
```

**로그 확인 (문제 발생 시):**
```bash
sudo docker compose logs -f backend    # Backend 로그 실시간 보기
sudo docker compose logs -f frontend   # Frontend 로그
sudo docker compose logs -f jenkins    # Jenkins 로그
sudo docker compose logs -f redis      # Redis 로그
```

---

## 단계 ⑨: NAT EIP UFW 등록

> ECS Worker는 NAT Gateway를 통해 EC2 Redis(6379)에 접속합니다.
> NAT Gateway의 고정 IP(EIP)만 6379 포트를 허용하도록 UFW를 좁힙니다.

**내 노트북에서 NAT EIP 확인:**
```bash
# infra/terraform/main 에서
terraform output nat_eip
# 출력 예: 13.125.x.x
```

**EC2에서 실행:**
```bash
# 기존 전체 허용 규칙 삭제
sudo ufw delete allow 6379/tcp

# NAT EIP에서만 허용
sudo ufw allow from 13.125.x.x to any port 6379 comment 'ECS Worker via NAT GW'
sudo ufw reload
sudo ufw status numbered   # 6379가 NAT EIP만 허용인지 확인
```

---

## 단계 ⑩: CloudWatch Agent 시작

> EC2 서버의 로그(Nginx, Backend, 시스템)를 AWS CloudWatch로 전송합니다.
> `setup.sh`는 CloudWatch Agent가 `/home/ubuntu/.aws/credentials`의 `autoqa-app` profile을 사용하도록
> `/opt/aws/amazon-cloudwatch-agent/etc/common-config.toml`을 생성합니다.

```bash
sudo /opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl \
  -a fetch-config \
  -m ec2 \
  -s \
  -c file:/home/ubuntu/ec2-setup/cloudwatch-agent.json
```

**동작 확인:**
```bash
sudo systemctl status amazon-cloudwatch-agent
# active (running) 이면 정상
```

### 10-1. EC2 설치 상태 일괄 점검

AWS profile, SQS/ECR/ECS 권한, Jenkins 컨테이너 내부 CLI, CloudWatch Agent,
Jenkins job/webhook 설정 흔적을 한 번에 확인합니다.

```bash
cd ~/ec2-setup
bash check-status.sh
```

`FAIL` 항목은 배포 전에 반드시 조치하고, `WARN` 항목은 현재 단계에서 의도된 상태인지 확인합니다.

---

## 단계 ⑪: 최종 동작 확인

### 10-1. 서비스 접속 확인

브라우저에서:
- `https://실제도메인.com` → Frontend 화면이 나오면 ✅
- `https://실제도메인.com/api/health` → `{"status":"UP"}` 이면 ✅
- `https://실제도메인.com:8443` → Jenkins 로그인 화면이 나오면 ✅

### 10-2. EC2에서 서비스 상태 확인

```bash
# Nginx 상태
sudo systemctl status nginx

# 컨테이너 상태 (backend + redis + jenkins 모두 Up 이어야 함)
sudo docker compose -f ~/ec2-setup/docker-compose.yml ps

# CloudWatch Agent 상태
sudo systemctl status amazon-cloudwatch-agent
```

### 10-3. AWS CloudWatch에서 로그 확인

AWS 콘솔 → CloudWatch → 로그 그룹에서 아래가 보이면 성공:
- `/autoqa/ec2/nginx`
- `/autoqa/ec2/backend`
- `/autoqa/ec2/system`

---

## 자주 발생하는 문제 해결

### ❌ `terraform apply` 실행 시 "AccessDenied" 오류

```
Error: AccessDeniedException: User: arn:aws:iam::...
```

**원인**: `autoqa-main` 프로파일의 IAM 사용자 권한 부족  
**해결**: AWS 콘솔 → IAM → 해당 사용자에게 필요한 권한 추가

---

### ❌ EC2 SSH 접속이 안 됨

```
ssh: connect to host ... port 22: Connection refused
```

**원인**: 서버의 22번 포트가 막혀있거나 PEM 키 경로/권한 문제  
**해결**:
```bash
chmod 400 /path/to/your-key.pem   # 권한 설정
```

---

### ❌ Nginx 설정 오류 (`nginx -t` 에서 에러)

```
nginx: [emerg] cannot load certificate
```

**원인**: certbot 인증서가 아직 없거나 경로가 다름  
**해결**: certbot을 먼저 실행한 후 nginx reload

---

### ❌ Backend 컨테이너가 계속 재시작됨

```bash
sudo docker compose logs backend   # 로그 확인
```

**주요 원인**:
1. `.env` 파일에 비어있는 값이 있음 → `.env` 파일 다시 확인
2. RDS/Redis에 연결 안 됨 → Terraform의 `ext_ec2_eip`가 현재 EC2 IP와 다름
3. 이미지가 아직 없음 → Jenkins CI/CD로 파이프라인을 먼저 실행하여 `autoqa/backend:latest` 이미지 빌드

---

### ❌ CloudWatch 로그가 AWS에 안 보임

```bash
# 자격증명 확인
aws sts get-caller-identity --profile autoqa-app

# Agent 재시작
sudo systemctl restart amazon-cloudwatch-agent
sudo systemctl status amazon-cloudwatch-agent
```

---

## AI GPU Worker 설정 (ECS EC2 콜드스타트)

> AI 추론은 `autoqa-ai-queue`에 메시지가 들어올 때만 ECS service desiredCount가 0 → 1로 올라가고, capacity provider가 g6e EC2를 시작하는 구조입니다. 큐가 5분간 비어 있으면 service desiredCount가 0으로 내려가며 컨테이너도 종료됩니다.

### AI GPU Worker 배포 순서

**1. HuggingFace 토큰 Secrets Manager 등록 (1회)**

```bash
aws secretsmanager create-secret \
  --name "autoqa/hf-token" \
  --secret-string "hf_xxxxxxxxxxxx" \
  --region ap-northeast-2 \
  --profile autoqa-main
```

**2. 기본 인프라 apply**

> 모델 AMI bake 스크립트는 VPC, private subnet, AI GPU instance profile, security group을 Terraform output에서 읽습니다. 첫 실행 전에는 `ai_gpu_ami_id` 없이 한 번 apply해서 기반 리소스를 만들어 둡니다.

```bash
cd infra/terraform/main
terraform apply
```

**3. Gemma4/Qwen3 모델이 들어간 AI GPU AMI 생성**

> 이 단계에서 임시 `g6e.xlarge` 인스턴스가 1대 켜집니다. 모델 다운로드와 AMI 생성이 끝나면 스크립트가 임시 인스턴스를 종료합니다. `/mnt/nvme/models`는 AMI에 포함되는 root EBS 경로로 사용하며, instance store를 따로 마운트하지 않습니다.

```bash
cd /c/iforcu/S14P31A101
bash infra/scripts/bake-ai-model-ami.sh
```

기본값은 Gemma4 + LoRA를 사용할 수 있도록 `terraform.tfvars`를 자동 갱신합니다. Qwen3-8B-BF16을 기본 모델로 쓰려면 아래처럼 실행합니다.

```bash
MODEL_PROFILE=qwen bash infra/scripts/bake-ai-model-ami.sh
```

자동으로 `terraform.tfvars`를 수정하지 않고 AMI만 만들려면 `UPDATE_TFVARS=0`을 붙입니다.

실제 g6e 인스턴스를 띄우기 전에 변수 해상도만 확인하려면 아래처럼 dry run을 먼저 실행합니다.

```bash
DRY_RUN=1 MODEL_PROFILE=qwen bash infra/scripts/bake-ai-model-ami.sh
```

기본으로 아래 모델 캐시가 AMI에 들어갑니다.

```text
/mnt/nvme/models/
  gemma-base/       # google/gemma-4-E4B-it
  qwen3-8b-fp8/     # Qwen/Qwen3-8B-FP8
  qwen3-8b-bf16/    # Qwen/Qwen3-8B
  lora/             # ai/gemma4-stage3-v1-adapter 를 S3 경유로 sync
  no-lora/          # Qwen 단독 실행용 빈 디렉터리
```

스크립트 완료 후 출력되는 AMI ID가 `terraform.tfvars`에 자동 반영됩니다. 수동으로 반영할 때는 아래 값을 사용합니다.

Gemma4 + LoRA 사용:

```hcl
ai_gpu_ami_id      = "ami-xxxxxxxxxxxxxxxxx"
ai_model_s3_uri    = ""
ai_base_model_id   = "google/gemma-4-E4B-it"
ai_base_model_path = "/models/gemma-base"
ai_lora_path       = "/models/lora"
ai_use_vllm_lora   = true
```

Qwen3-8B-BF16 단독 사용:

```hcl
ai_gpu_ami_id      = "ami-xxxxxxxxxxxxxxxxx"
ai_model_s3_uri    = ""
ai_base_model_id   = "Qwen/Qwen3-8B"
ai_base_model_path = "/models/qwen3-8b-bf16"
ai_lora_path       = "/models/no-lora"
ai_use_vllm_lora   = false
```

**4. AI Worker에 prebaked AMI 반영**

```bash
cd infra/terraform/main
terraform apply
```

> 기본값은 비용 절감을 위해 `ai_gpu_worker_desired_count=0`, `ai_gpu_asg_min_size=0`, `ai_gpu_asg_desired_capacity=0`입니다. SQS 요청이 없으면 GPU EC2와 컨테이너가 켜지지 않습니다. 모델은 ECR 이미지가 아니라 AMI의 EC2 host cache(`/mnt/nvme/models`)에 두고 ECS task가 `/models`로 마운트해서 읽습니다.

> Qwen3-8B-BF16처럼 모델 weight가 큰 경우 새 ASG/EC2가 AMI snapshot에서 root EBS를 만들 때 lazy read 때문에 vLLM load가 오래 걸릴 수 있습니다. 상시 과금되는 Fast Snapshot Restore 대신 기본값은 `ai_gpu_root_volume_initialization_rate=300`으로 새 volume 생성 시점에만 EBS Provisioned Rate for Volume Initialization을 사용합니다. 서울 리전 기준 120GB snapshot 전체를 잡아도 새 EC2 1대당 약 `$0.49` 수준이며, `ai_gpu_root_volume_throughput=300`으로 모델 read 구간도 줄입니다. 이 비용을 완전히 끄려면 `ai_gpu_root_volume_initialization_rate = null`로 두고 `ai_prewarm_model_on_boot = true`를 fallback으로 사용합니다.

**5. AI 팀이 ECR에 worker 이미지 push**

> ECS task 시작 시 ECR에서 `autoqa/ai:latest` 이미지를 pull하므로, 이미지가 없으면 task 시작이 실패합니다.

```bash
AWS_ACCOUNT=592931548131
AWS_REGION=ap-northeast-2
aws ecr get-login-password --region $AWS_REGION | \
  docker login --username AWS --password-stdin $AWS_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com
docker build -t $AWS_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com/autoqa/ai:latest .
docker push $AWS_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com/autoqa/ai:latest
```

**6. 동작 확인**

```bash
terraform output ai_ecs_cluster_name
terraform output ai_gpu_worker_service_name
terraform output ai_gpu_asg_name

aws ecs describe-services \
  --cluster $(terraform output -raw ai_ecs_cluster_name) \
  --services $(terraform output -raw ai_gpu_worker_service_name) \
  --region ap-northeast-2 \
  --profile autoqa-main

aws autoscaling describe-auto-scaling-groups \
  --auto-scaling-group-names $(terraform output -raw ai_gpu_asg_name) \
  --region ap-northeast-2 \
  --profile autoqa-main
```

이미지 업데이트는 AI팀이 ECR에 새 태그를 push한 뒤 ECS task definition/service를 갱신하는 방식으로 처리합니다. 단일 AI EC2에 SSM으로 접속해 Docker Compose를 재시작하는 절차는 더 이상 사용하지 않습니다.

모델 업데이트는 `infra/scripts/bake-ai-model-ami.sh`를 다시 실행해 새 AMI를 만들고, `ai_gpu_ami_id`를 새 AMI로 바꾼 뒤 `terraform apply`합니다. 이전 AMI와 snapshot은 비용이 계속 발생하므로 새 AMI 검증 후 수동으로 정리합니다.

---

## 참고: 파일 구조

```
infra/
├── SETUP-GUIDE.md          ← 지금 보고 있는 이 파일
├── scripts/
│   └── bake-ai-model-ami.sh ← Gemma4/Qwen3/LoRA prebaked AMI 생성
├── terraform/
│   └── main/
│       ├── terraform.tfvars.example  ← 변수 템플릿 (복사해서 사용)
│       ├── versions.tf     ← Terraform 버전 설정
│       ├── variables.tf    ← 모든 입력 변수 정의
│       ├── outputs.tf      ← 적용 후 출력값 정의
│       ├── vpc.tf          ← 네트워크 구성
│       ├── rds.tf          ← PostgreSQL DB
│       ├── elasticache.tf  ← (비활성) ElastiCache 제거됨, EC2 Docker Redis 사용
│       ├── sqs.tf          ← 메시지 큐
│       ├── s3.tf           ← 파일 저장소
        ├── ecr.tf          ← Docker 이미지 저장소 (playwright, ai 리포지토리)
        ├── ecs.tf          ← Playwright Worker ECS Fargate 자동화
        ├── ai_ecs_gpu.tf   ← AI GPU Worker ECS EC2 capacity provider
│       ├── iam.tf          ← IAM 사용자 및 권한
│       └── cloudwatch.tf   ← 모니터링 및 알람
└── ec2-setup/
    ├── setup.sh            ← EC2 초기화 스크립트 (단계 ⑤에서 실행)
    ├── nginx.conf          ← Nginx 리버스 프록시 설정 (도메인: k14a101.p.ssafy.io)
    ├── docker-compose.yml  ← Backend + Frontend + Redis + Jenkins 컨테이너 (단계 ⑨에서 사용)
    ├── cloudwatch-agent.json ← CloudWatch Agent 설정 (단계 ⑩에서 사용)
    ├── ssl/                ← SSAFY 발급 인증서 파일 배치 위치
    │   ├── fullchain.pem   ← 사전에 수동 복사 필요
    │   └── privkey.pem     ← 사전에 수동 복사 필요
    └── .env.example        ← 환경변수 템플릿 (단계 ⑧에서 복사)
```
