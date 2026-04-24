# ── 네트워크 ──────────────────────────────────────────────────────────────
output "vpc_id" {
  description = "VPC ID"
  value       = aws_vpc.main.id
}

output "public_subnet_ids" {
  description = "Public 서브넷 IDs (2개, NAT GW 위치)"
  value       = aws_subnet.public[*].id
}

output "private_subnet_ids" {
  description = "Private 서브넷 IDs (2개, ECS Worker 위치)"
  value       = aws_subnet.private[*].id
}

output "db_subnet_ids" {
  description = "DB 서브넷 IDs (2개, RDS/Redis 위치)"
  value       = aws_subnet.db[*].id
}

# ── 데이터베이스 ──────────────────────────────────────────────────────────
output "rds_endpoint" {
  description = "RDS PostgreSQL 접속 호스트 (포트: 5432)"
  value       = aws_db_instance.main.address
}

output "redis_endpoint" {
  description = "ElastiCache Redis 기본 엔드포인트 (포트: 6379, TLS 사용)"
  value       = aws_elasticache_replication_group.main.primary_endpoint_address
}

# ── 큐 ────────────────────────────────────────────────────────────────────
output "analyze_queue_url" {
  description = "분석 작업 SQS Queue URL"
  value       = aws_sqs_queue.analyze.url
}

output "execute_queue_url" {
  description = "실행 작업 SQS Queue URL"
  value       = aws_sqs_queue.execute.url
}

output "dlq_url" {
  description = "Dead Letter Queue URL"
  value       = aws_sqs_queue.dlq.url
}

# ── 스토리지 ──────────────────────────────────────────────────────────────
output "artifacts_bucket" {
  description = "S3 아티팩트 버킷 이름"
  value       = aws_s3_bucket.artifacts.bucket
}

# ── 컨테이너 레지스트리 ───────────────────────────────────────────────────
output "ecr_backend_url" {
  description = "Backend ECR 리포지토리 URL"
  value       = aws_ecr_repository.main["backend"].repository_url
}

output "ecr_playwright_url" {
  description = "Playwright Worker ECR 리포지토리 URL"
  value       = aws_ecr_repository.main["playwright"].repository_url
}

output "ecr_ai_url" {
  description = "AI 서버 ECR 리포지토리 URL"
  value       = aws_ecr_repository.main["ai"].repository_url
}

# ── ECS ───────────────────────────────────────────────────────────────────
output "ecs_cluster_name" {
  description = "ECS 클러스터 이름 (Jenkins 배포 시 사용)"
  value       = aws_ecs_cluster.main.name
}

output "ecs_worker_service_name" {
  description = "Playwright Worker ECS 서비스 이름"
  value       = aws_ecs_service.worker.name
}

# ── IAM User Access Keys (EC2에 aws configure 로 설정) ────────────────────
# 조회: terraform output -raw ec2_app_secret_access_key

output "ec2_app_access_key_id" {
  description = "Backend/CloudWatch Agent IAM User — Access Key ID"
  value       = aws_iam_access_key.ec2_app.id
}

output "ec2_app_secret_access_key" {
  description = "Backend/CloudWatch Agent IAM User — Secret (sensitive)"
  value       = aws_iam_access_key.ec2_app.secret
  sensitive   = true
}

output "ec2_jenkins_access_key_id" {
  description = "Jenkins CI/CD IAM User — Access Key ID"
  value       = aws_iam_access_key.ec2_jenkins.id
}

output "ec2_jenkins_secret_access_key" {
  description = "Jenkins CI/CD IAM User — Secret (sensitive)"
  value       = aws_iam_access_key.ec2_jenkins.secret
  sensitive   = true
}

# ── 알람 ──────────────────────────────────────────────────────────────────
output "sns_alerts_arn" {
  description = "CloudWatch 알람 수신 SNS Topic ARN"
  value       = aws_sns_topic.alerts.arn
}
