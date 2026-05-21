# ── 네트워크 ──────────────────────────────────────────────────────────────
output "vpc_id" {
  description = "VPC ID"
  value       = aws_vpc.main.id
}

output "public_subnet_ids" {
  description = "Public 서브넷 IDs (2개, ECS Worker 위치)"
  value       = aws_subnet.public[*].id
}

output "private_subnet_ids" {
  description = "Private 서브넷 IDs (2개, 예비 격리 서브넷)"
  value       = aws_subnet.private[*].id
}

output "db_subnet_ids" {
  description = "DB 서브넷 IDs (2개, RDS 위치)"
  value       = aws_subnet.db[*].id
}

# ── 데이터베이스 ───────────────────────────────────────────────────────────────────
output "rds_endpoint" {
  description = "RDS PostgreSQL 접속 호스트 (포트: 5432)"
  value       = aws_db_instance.main.address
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

output "result_queue_url" {
  description = "Legacy 외부 Worker/AI 완료 결과 SQS Queue URL"
  value       = aws_sqs_queue.result.url
}

output "page_analysis_result_queue_url" {
  description = "페이지 분석 결과 SQS Queue URL (Playwright Worker -> Backend)"
  value       = aws_sqs_queue.page_analysis_result.url
}

output "scenario_result_queue_url" {
  description = "AI 시나리오 생성 결과 SQS Queue URL (AI Worker -> Backend)"
  value       = aws_sqs_queue.scenario_result.url
}

output "execute_result_queue_url" {
  description = "QA 실행 결과 SQS Queue URL (Playwright Worker -> Backend)"
  value       = aws_sqs_queue.execute_result.url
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
# backend/frontend는 EC2 로컬 빌드이므로 ECR 없음
output "ecr_playwright_url" {
  description = "Playwright Worker ECR 리포지토리 URL"
  value       = aws_ecr_repository.main["playwright"].repository_url
}

output "ecr_ai_url" {
  description = "AI 서버 ECR 리포지토리 URL"
  value       = aws_ecr_repository.main["ai"].repository_url
}

# ── ECS ───────────────────────────────────────────────────────────────────────
output "ecs_cluster_name" {
  description = "ECS 클러스터 이름 (Jenkins 배포 시 사용)"
  value       = aws_ecs_cluster.main.name
}

output "ecs_worker_service_name" {
  description = "Playwright Worker ECS 서비스 이름"
  value       = aws_ecs_service.worker.name
}

output "ecs_worker_pinned_service_name" {
  description = "수동 예열용 Playwright Worker pinned ECS 서비스 이름"
  value       = aws_ecs_service.worker_pinned.name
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

output "cloudwatch_dashboard_name" {
  description = "운영 디버그용 CloudWatch Dashboard 이름"
  value       = aws_cloudwatch_dashboard.server_debug.dashboard_name
}

output "cloudwatch_dashboard_url" {
  description = "운영 디버그용 CloudWatch Dashboard URL"
  value       = "https://console.aws.amazon.com/cloudwatch/home?region=${var.aws_region}#dashboards:name=${aws_cloudwatch_dashboard.server_debug.dashboard_name}"
}

output "ai_queue_url" {
  description = "AI inference SQS 큐 URL (Backend -> ECS GPU Worker)"
  value       = aws_sqs_queue.ai.url
}

output "ai_ecs_cluster_name" {
  description = "AI GPU ECS 클러스터 이름"
  value       = aws_ecs_cluster.ai_gpu.name
}

output "ai_gpu_worker_service_name" {
  description = "AI GPU Worker ECS 서비스 이름"
  value       = aws_ecs_service.ai_gpu_worker.name
}

output "ai_gpu_capacity_provider_name" {
  description = "AI GPU ECS capacity provider 이름"
  value       = aws_ecs_capacity_provider.ai_gpu.name
}

output "ai_gpu_asg_name" {
  description = "AI GPU Auto Scaling Group 이름"
  value       = aws_autoscaling_group.ai_gpu.name
}

output "ai_gpu_base_ami_id" {
  description = "AI 모델 AMI bake의 기준이 되는 ECS GPU optimized AL2023 AMI ID"
  value       = data.aws_ssm_parameter.ecs_gpu_optimized_ami.value
  sensitive   = true
}

output "ai_gpu_instance_profile_name" {
  description = "AI GPU ECS container instance profile 이름 (model AMI bake 스크립트에서 사용)"
  value       = aws_iam_instance_profile.ai_gpu_instance.name
}

output "ai_gpu_instance_security_group_id" {
  description = "AI GPU ECS container instance security group ID (model AMI bake 스크립트에서 사용)"
  value       = aws_security_group.ai_gpu_instance.id
}
