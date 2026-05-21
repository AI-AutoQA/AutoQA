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
    RDS 보안그룹에서 이 IP에서만 접근을 허용합니다.
    Redis는 외부 EC2 Docker로 운영하며 UFW 6379 허용 + 비밀번호로 보호합니다.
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
  description = "EC2 Docker Redis 비밀번호 (Backend/ECS Worker 환경변수로 전달됩니다. 강한 값 필수)"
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

# ── AI GPU Worker (ECS on EC2, g7e capacity provider) ──────────────────────
variable "ai_instance_type" {
  description = "AI GPU ECS capacity provider EC2 인스턴스 타입. g7e.2xlarge는 1x NVIDIA RTX PRO 6000 Blackwell GPU를 제공합니다."
  type        = string
  default     = "g7e.2xlarge"
}

variable "ai_gpu_ami_id" {
  description = <<-EOT
    AI GPU ECS container instance AMI ID.
    null이면 ECS GPU-optimized AL2023 SSM parameter를 사용합니다.
  EOT
  type        = string
  default     = null
}

variable "ai_worker_image_tag" {
  description = "AI GPU worker ECR 이미지 태그"
  type        = string
  default     = "latest"
}

variable "ai_gpu_root_volume_size" {
  description = "AI GPU ECS container instance root EBS size in GB"
  type        = number
  default     = 120
}

variable "ai_gpu_root_volume_throughput" {
  description = "AI GPU root gp3 throughput in MiB/s. Higher throughput reduces model read time after the volume is ready."
  type        = number
  default     = 300

  validation {
    condition     = var.ai_gpu_root_volume_throughput >= 125 && var.ai_gpu_root_volume_throughput <= 1000
    error_message = "ai_gpu_root_volume_throughput must be between 125 and 1000 MiB/s for gp3 volumes."
  }
}

variable "ai_gpu_root_volume_initialization_rate" {
  description = "Optional EBS Provisioned Rate for Volume Initialization in MiB/s for the AI GPU AMI root snapshot. Set null to disable and avoid per-launch initialization charges."
  type        = number
  default     = 300

  validation {
    condition     = var.ai_gpu_root_volume_initialization_rate == null || (var.ai_gpu_root_volume_initialization_rate >= 100 && var.ai_gpu_root_volume_initialization_rate <= 300)
    error_message = "ai_gpu_root_volume_initialization_rate must be null or between 100 and 300 MiB/s."
  }
}

variable "ai_gpu_asg_min_size" {
  description = "AI GPU Auto Scaling Group 최소 EC2 수. 콜드스타트 비용 절감을 위해 기본 0입니다."
  type        = number
  default     = 0
}

variable "ai_gpu_asg_desired_capacity" {
  description = "AI GPU Auto Scaling Group desired EC2 수"
  type        = number
  default     = 0
}

variable "ai_gpu_asg_max_size" {
  description = "AI GPU Auto Scaling Group 최대 EC2 수"
  type        = number
  default     = 1
}

variable "ai_gpu_worker_desired_count" {
  description = "AI GPU ECS worker desired task count. SQS 기반 콜드스타트를 위해 기본 0입니다."
  type        = number
  default     = 0
}

variable "ai_gpu_worker_max_count" {
  description = "AI GPU ECS worker 최대 task 수. 1 GPU당 task 1개를 권장합니다."
  type        = number
  default     = 1
}

variable "ai_worker_idle_timeout_seconds" {
  description = "일반 SQS 콜드스타트 AI worker의 idle 종료 fallback timeout. SQS scale-in 알람보다 충분히 길게 둡니다."
  type        = number
  default     = 900
}

variable "ai_gpu_task_cpu" {
  description = "AI GPU ECS task CPU units"
  type        = number
  default     = 4096
}

variable "ai_gpu_task_memory" {
  description = "AI GPU ECS task memory in MB"
  type        = number
  default     = 24576
}

variable "ai_model_cache_host_path" {
  description = "EC2 host model cache path mounted into the AI worker task as /models"
  type        = string
  default     = "/mnt/nvme/models"
}

variable "ai_model_s3_uri" {
  description = "Optional s3:// URI synced into ai_model_cache_host_path during EC2 boot. Empty string skips warmup."
  type        = string
  default     = ""
}

variable "ai_prewarm_model_on_boot" {
  description = "Whether AI GPU EC2 user-data should read model weight files before starting ECS. Usually false when ai_gpu_root_volume_initialization_rate is enabled; useful as a no-extra-charge fallback when volume initialization is disabled."
  type        = bool
  default     = false
}

variable "ai_model_source_bucket_arns" {
  description = "Additional S3 bucket ARNs allowed for model cache warmup when ai_model_s3_uri is outside the artifacts bucket"
  type        = list(string)
  default     = []
}

variable "ai_base_model_path" {
  description = "Container path for Gemma base model"
  type        = string
  default     = "/models/gemma-base"
}

variable "ai_base_model_id" {
  description = "HuggingFace model ID used only as a fallback label/download source when ai_base_model_path is missing"
  type        = string
  default     = "google/gemma-4-E4B-it"
}

variable "ai_lora_path" {
  description = "Container path for the default LoRA adapter"
  type        = string
  default     = "/models/lora"
}

variable "ai_use_vllm_lora" {
  description = "Whether the AI worker should enable dynamic vLLM LoRA loading"
  type        = bool
  default     = true
}

variable "ai_max_new_tokens" {
  description = "Maximum number of tokens generated by the AI model"
  type        = number
  default     = 6144
}

variable "ai_max_input_chars" {
  description = "Maximum serialized input characters before AI-side input slimming"
  type        = number
  default     = 20000
}

variable "ai_vllm_max_model_len" {
  description = "vLLM maximum total token length for input plus output"
  type        = number
  default     = 16384
}

variable "ai_vllm_max_lora_rank" {
  description = "vLLM maximum LoRA rank. Ignored when ai_use_vllm_lora is false."
  type        = number
  default     = 32
}

variable "ai_redis_db" {
  description = "Redis database index used by the AI worker"
  type        = number
  default     = 0
}

variable "ai_log_level" {
  description = "AI worker log level"
  type        = string
  default     = "INFO"
}

variable "ai_sqs_wait_time_seconds" {
  description = "AI worker SQS long-poll wait time"
  type        = number
  default     = 20
}
