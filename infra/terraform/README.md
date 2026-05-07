# AutoQA Terraform 인프라

> AWS 본 계정 운영 리소스를 Terraform으로 관리합니다.
> 외부 EC2는 PEM 키 SSH 접근만 가능하므로 Terraform 대신 `infra/ec2-setup/` 쉘 스크립트로 수동 설정합니다.

---

## 디렉토리 구조

```
infra/
├── terraform/
│   └── main/        ← AWS 본 계정: VPC, RDS, Redis, SQS, S3, ECR, ECS, IAM, CloudWatch
└── ec2-setup/       ← 외부 EC2 수동 설정 스크립트 (SSH로 접속 후 실행)
    ├── setup.sh              — UFW/Docker/Nginx/AWS CLI/CloudWatch Agent 설치
    ├── nginx.conf            — 리버스 프록시 설정 템플릿
    ├── docker-compose.yml    — Backend + Jenkins 컨테이너
    ├── cloudwatch-agent.json — CloudWatch Agent 설정
    └── .env.example          — 환경변수 템플릿
```

---

## 배포 순서

### Step 1: EC2 공인 IP 확인

외부 EC2에 SSH 접속 후:
```bash
curl -s ifconfig.me
```
이 IP를 `terraform.tfvars`의 `ext_ec2_eip` 값으로 사용합니다.

### Step 2: main/ Terraform 적용

```bash
cd infra/terraform/main
cp terraform.tfvars.example terraform.tfvars
# terraform.tfvars 편집:
#   ext_ec2_eip = "위에서 확인한 IP"
#   db_password = "강력한 비밀번호"

terraform init
terraform plan
terraform apply
```

### Step 3: Terraform 출력값 확인

```bash
# 일반 출력값
terraform output

# 민감한 Access Key 조회 (EC2 설정에 사용)
terraform output -raw ec2_app_access_key_id
terraform output -raw ec2_app_secret_access_key

terraform output -raw ec2_jenkins_access_key_id
terraform output -raw ec2_jenkins_secret_access_key
```

### Step 4: 외부 EC2 수동 설정

```bash
# 로컬에서 스크립트 업로드
scp -i <key.pem> -r infra/ec2-setup ubuntu@<EC2_IP>:~/ec2-setup

# EC2 SSH 접속
ssh -i <key.pem> ubuntu@<EC2_IP>

# 설치 스크립트 실행
cd ~/ec2-setup && bash setup.sh
```

설치 완료 후 AWS 자격증명 설정:
```bash
# Backend + CloudWatch Agent 용
aws configure --profile autoqa-app
# Access Key ID    : [Step 3의 ec2_app_access_key_id]
# Secret Access Key: [Step 3의 ec2_app_secret_access_key]
# Region           : ap-northeast-2

# Jenkins 용
aws configure --profile autoqa-jenkins
# Access Key ID    : [Step 3의 ec2_jenkins_access_key_id]
# Secret Access Key: [Step 3의 ec2_jenkins_secret_access_key]
```

### Step 5: DNS + HTTPS 발급

1. 도메인 DNS A 레코드 → EC2 공인 IP
2. EC2에서:
   ```bash
   sudo certbot --nginx -d autoqa.example.com
   ```

### Step 6: CloudWatch Agent + 컨테이너 시작

```bash
# CloudWatch Agent 시작 (aws configure --profile autoqa-app 설정 후)
sudo /opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl \
  -a fetch-config -m ec2 -s \
  -c file:~/ec2-setup/cloudwatch-agent.json

# 컨테이너 실행
cd /opt/autoqa
cp ~/ec2-setup/docker-compose.yml .
cp ~/ec2-setup/.env.example .env
# .env 값 편집 (Terraform output 값 참고)
docker compose up -d
```

---

## 각 파일 역할

### main/

| 파일 | 역할 |
|---|---|
| `versions.tf` | Terraform 버전, AWS 프로바이더, default_tags |
| `variables.tf` | 모든 입력 변수 정의 |
| `terraform.tfvars.example` | 변수 예시값 (복사해서 사용) |
| `outputs.tf` | 적용 후 확인할 중요 값 출력 |
| `vpc.tf` | VPC, 서브넷(3종), IGW, 라우팅 테이블 |
| `security_groups.tf` | Worker/RDS 보안 그룹 (Redis는 외부 EC2 UFW + 비밀번호로 보호) |
| `rds.tf` | PostgreSQL RDS + Secrets Manager 자동 저장 |
| `elasticache.tf` | (비활성) ElastiCache 제거 사유, EC2 Docker Redis 운영 메모 |
| `sqs.tf` | analyze/execute 큐 + DLQ |
| `s3.tf` | 아티팩트 버킷 + Lifecycle(30→90→180일 삭제) |
| `ecr.tf` | backend/playwright/ai ECR 리포지토리 + Lifecycle |
| `iam.tf` | ECS Task/Execution Role + IAM User 2종 (ec2-app, ec2-jenkins) |
| `ecs.tf` | ECS 클러스터, Task Definition, Service(0대 시작), AutoScaling |
| `cloudwatch.tf` | 로그 그룹, SNS, 알람(SQS/DLQ/ECS CPU/RDS), Scale Out/In 트리거 |

---

## 주요 변수 설명

| 변수 | 위치 | 설명 |
|---|---|---|
| `ext_ec2_eip` | main/ | 외부 EC2 공인 IP (`curl ifconfig.me`로 확인). RDS SG에서 이 IP만 허용 |
| `db_password` | main/ | RDS 비밀번호 (Secrets Manager에 자동 저장됨) |
| `redis_password` | main/ | 외부 EC2 Docker Redis 비밀번호. public 6379 노출 전 강한 값 필수 |
| `alert_email` | main/ | CloudWatch 알람 수신 이메일 (빈 문자열이면 생략) |

---

## 비용 최적화 포인트

| 리소스 | 설정 | 이유 |
|---|---|---|
| Playwright Worker | `desired_count = 0` | SQS 메시지가 있을 때만 기동 |
| NAT Gateway | 제거 | ECS worker를 public subnet/public IP로 운영해 고정 NAT 비용 제거 |
| RDS | `multi_az = false` | 데모. 운영 전환 시 `true` 권장 |
| Redis | 외부 EC2 Docker Redis | VPC 내부 Redis 대신 public 6379 + 강한 비밀번호로 단기 운영 |
| S3 Lifecycle | 30→90→180일 삭제 | 오래된 산출물 자동 정리 |
| ECR Lifecycle | untagged 7일, 최신 10개 | 이미지 누적 방지 |
| CloudWatch Logs | `retention_in_days = 30` | 무제한 보관 방지 |

---

## 자주 쓰는 명령

```bash
# 현재 상태와 실제 인프라 비교
terraform plan

# 변경 적용
terraform apply

# 특정 리소스만 재생성
terraform taint aws_instance.main
terraform apply

# 출력값 확인
terraform output

# 상태 파일에서 리소스 목록 확인
terraform state list

# 인프라 전체 삭제 (주의!)
terraform destroy
```

---

## 주의사항

1. **삭제 보호**: RDS는 `deletion_protection = true`. `terraform destroy` 전 `false`로 변경 필요.
2. **S3**: `force_destroy = false`. 데이터가 있으면 수동 삭제 후 `destroy` 가능.
3. **Secrets**: `terraform.tfvars`는 `.gitignore`에 반드시 추가. (비밀번호 포함)
4. **⚠️ IAM 액세스 키 — tfstate 평문 저장** ([Terraform Registry 공식 경고](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/iam_access_key)):
   `aws_iam_access_key.secret` 은 `terraform.tfstate`에 **평문(plaintext)** 으로 저장됩니다.
   - **데모 환경**: `terraform.tfstate` 파일을 git에 절대 커밋하지 마세요 (`.gitignore`에 포함됨).
   - **운영 전환 시**: S3 Remote Backend + SSE-KMS 암호화를 반드시 설정하세요:
     ```hcl
     terraform {
       backend "s3" {
         bucket         = "my-terraform-state"
         key            = "autoqa/prod/terraform.tfstate"
         region         = "ap-northeast-2"
         encrypt        = true
         kms_key_id     = "alias/terraform-state"
         dynamodb_table = "terraform-lock"
       }
     }
     ```
5. **⚠️ Jenkins Docker 소켓 마운트** ([OWASP Docker Rule#1](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)):
   `/var/run/docker.sock` 을 Jenkins 컨테이너에 마운트하면 호스트 root 권한과 동일한 위험이 있습니다.
   Jenkins에서 Docker 빌드를 위한 불가피한 트레이드오프이며, 운영 전환 시 `kaniko` 또는 rootless Docker 도입을 검토하세요.
6. **EC2 IP 변경**: EC2 재시작 시 공인 IP가 바뀔 수 있습니다. `ext_ec2_eip` 변경 후 `terraform apply`로 SG를 업데이트하세요.
