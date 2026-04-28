# ── 공통 ──────────────────────────────────────────────────────────────────
variable "aws_region" {
  description = "AWS 리전"
  type        = string
  default     = "ap-northeast-2"
}

variable "aws_profile" {
  description = "로컬 AWS CLI 프로파일 이름 (~/.aws/credentials)"
  type        = string
  default     = "autoqa-main"
}

variable "env" {
  description = "배포 환경 (prod / staging)"
  type        = string
  default     = "prod"
}

variable "project" {
  description = "프로젝트 이름 - 모든 리소스 이름 앞에 붙는 접두사"
  type        = string
  default     = "autoqa"
}

# ── 네트워크 ──────────────────────────────────────────────────────────────
variable "vpc_cidr" {
  description = "VPC 전체 IP 대역"
  type        = string
  default     = "10.0.0.0/16"
}

# ── 외부 EC2 접근 제어 ─────────────────────────────────────────────────────
variable "ext_ec2_eip" {
  description = <<-EOT
    외부 EC2의 공인 IP (예: 1.2.3.4). EC2에서 `curl -s ifconfig.me` 로 확인.
    RDS/Redis 보안그룹에서 이 IP에서만 접근을 허용합니다.
  EOT
  type        = string
}

# ── RDS PostgreSQL ─────────────────────────────────────────────────────────
variable "db_name" {
  description = "PostgreSQL 데이터베이스 이름"
  type        = string
  default     = "autoqa"
}

variable "db_username" {
  description = "PostgreSQL 마스터 사용자 이름"
  type        = string
  default     = "autoqa"
}

variable "db_password" {
  description = "PostgreSQL 마스터 비밀번호 (Secrets Manager에 자동 저장됩니다)"
  type        = string
  sensitive   = true
}

variable "redis_password" {
  description = "EC2 Docker Redis 비밀번호 (ECS Worker 환경변수로 전달됩니다)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "db_instance_class" {
  description = "RDS 인스턴스 타입 (데모: db.t4g.micro)"
  type        = string
  default     = "db.t4g.micro"
}


# ── ECS Playwright Worker ──────────────────────────────────────────────────
variable "worker_image_tag" {
  description = "ECR 이미지 태그. 첫 배포 시 'latest' 사용 가능. 이후는 Jenkins가 갱신합니다."
  type        = string
  default     = "latest"
}

variable "worker_cpu" {
  description = "ECS Task CPU 단위 (1024 = 1 vCPU)"
  type        = number
  default     = 4096
}

variable "worker_memory" {
  description = "ECS Task 메모리 (MB)"
  type        = number
  default     = 16384
}

variable "worker_max_count" {
  description = "Playwright Worker 최대 동시 실행 수"
  type        = number
  default     = 4
}

# ── 모니터링 ──────────────────────────────────────────────────────────────
variable "alert_email" {
  description = "CloudWatch 알람 수신 이메일. 빈 문자열이면 이메일 구독을 생략합니다."
  type        = string
  default     = ""
}

# ── AI EC2 (g6.xlarge Spot, NVIDIA L4 24GB) ──────────────────────────────────
variable "ai_ec2_ami" {
  description = <<-EOT
    AI EC2에 사용할 Deep Learning AMI ID (CUDA 사전 설치).
    ap-northeast-2 최신 AMI 확인:
      aws ec2 describe-images \
        --owners amazon \
        --filters "Name=name,Values=Deep Learning Base OSS Nvidia Driver GPU AMI (Ubuntu 22.04)*" \
        --query 'sort_by(Images, &CreationDate)[-1].ImageId' \
        --output text \
        --region ap-northeast-2
  EOT
  type        = string
  # 기본값 없음 — terraform.tfvars 에 반드시 설정 필요
}

variable "ai_spot_max_price" {
  description = <<-EOT
    g6.xlarge Spot 최대 입찰 가격 ($/hr).
    On-demand: ~$0.8048, Spot 평균: ~$0.35
    On-demand 가격으로 설정 시 거의 강제 종료되지 않음.
  EOT
  type        = string
  default     = "0.8048"
}
