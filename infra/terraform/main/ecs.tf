# ──────────────────────────────────────────────────────────────────────────
# ECS - Playwright Worker
#
# 기본 0 태스크로 시작, SQS 메시지 유무에 따라 0~4 태스크로 자동 스케일
# Fargate 사용 (서버리스 컨테이너, EC2 관리 불필요)
# ──────────────────────────────────────────────────────────────────────────

# ECS 클러스터
resource "aws_ecs_cluster" "main" {
  name = "${var.project}-cluster"

  # Container Insights: CPU/메모리/네트워크 CloudWatch 자동 수집
  setting {
    name  = "containerInsights"
    value = "enabled"
  }

  tags = { Name = "${var.project}-cluster" }
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name       = aws_ecs_cluster.main.name
  capacity_providers = ["FARGATE"]

  default_capacity_provider_strategy {
    base              = 0
    weight            = 1
    capacity_provider = "FARGATE"
  }
}

# Worker 로그 그룹 (cloudwatch.tf에도 정의되지 않도록 여기서만 정의)
resource "aws_cloudwatch_log_group" "worker" {
  name              = "/autoqa/ecs/worker"
  retention_in_days = 30
  tags              = { Name = "${var.project}-worker-logs" }
}

# ── Task Definition ───────────────────────────────────────────────────────
resource "aws_ecs_task_definition" "worker" {
  family                   = "${var.project}-worker"
  network_mode             = "awsvpc"             # Fargate 필수
  requires_compatibilities = ["FARGATE"]
  cpu                      = var.worker_cpu        # 2048 = 2 vCPU
  memory                   = var.worker_memory     # 4096 = 4 GB
  task_role_arn            = aws_iam_role.ecs_worker_task.arn
  execution_role_arn       = aws_iam_role.ecs_worker_execution.arn

  container_definitions = jsonencode([{
    name      = "playwright-worker"
    image     = "${aws_ecr_repository.main["playwright"].repository_url}:${var.worker_image_tag}"
    essential = true

    # 환경변수: Worker가 실행 시 읽는 설정값들
    environment = [
      { name = "AWS_REGION",        value = var.aws_region },
      { name = "ANALYZE_QUEUE_URL", value = aws_sqs_queue.analyze.url },
      { name = "EXECUTE_QUEUE_URL", value = aws_sqs_queue.execute.url },
      { name = "S3_BUCKET",         value = aws_s3_bucket.artifacts.bucket },
      # 시크릿 경로 접두사 (Worker가 Secrets Manager에서 조회할 때 사용)
      { name = "SECRETS_PREFIX",    value = "${var.project}/prod" },
    ]

    # CloudWatch Logs 드라이버 (로그가 CloudWatch에 자동 수집됨)
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.worker.name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = "worker"
      }
    }

    # 헬스체크: Node.js 프로세스가 정상 실행 중인지 확인
    healthCheck = {
      command     = ["CMD-SHELL", "node -e 'process.exit(0)'"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 60   # 컨테이너 시작 후 60초 유예
    }
  }])

  tags = { Name = "${var.project}-worker-task" }
}

# ── ECS Service (기본 0 태스크) ───────────────────────────────────────────
resource "aws_ecs_service" "worker" {
  name            = "${var.project}-worker"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = 0    # 평소엔 0대 (AutoScaling이 조절)
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = aws_subnet.private[*].id
    security_groups  = [aws_security_group.worker.id]
    assign_public_ip = false   # Private 서브넷 + NAT GW 사용
  }

  # 배포 설정: 0→N 스케일 허용 (minimum 0%)
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 200

  # Jenkins가 task_definition과 desired_count를 갱신하므로 ignore
  lifecycle {
    ignore_changes = [desired_count, task_definition]
  }

  tags = { Name = "${var.project}-worker-service" }
}

# ── Application AutoScaling ───────────────────────────────────────────────
# ECS 서비스 태스크 수를 0~4 범위에서 자동 조절

resource "aws_appautoscaling_target" "worker" {
  max_capacity       = var.worker_max_count   # 최대 4
  min_capacity       = 0                      # 최소 0 (유휴 시 비용 없음)
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.worker.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"

  depends_on = [aws_ecs_service.worker]
}

# Scale Out 정책: 큐에 메시지가 있으면 태스크 추가
resource "aws_appautoscaling_policy" "worker_scale_out" {
  name               = "${var.project}-worker-scale-out"
  policy_type        = "StepScaling"
  resource_id        = aws_appautoscaling_target.worker.resource_id
  scalable_dimension = aws_appautoscaling_target.worker.scalable_dimension
  service_namespace  = aws_appautoscaling_target.worker.service_namespace

  step_scaling_policy_configuration {
    adjustment_type         = "ChangeInCapacity"   # 현재 태스크 수 기준 증감
    cooldown                = 60                   # 60초 후 재평가
    metric_aggregation_type = "Maximum"

    # 큐 메시지 수가 알람 임계값(0)보다 크면 +1
    step_adjustment {
      metric_interval_lower_bound = 0
      scaling_adjustment          = 1
    }
  }
}

# Scale In 정책: 큐가 비면 0으로 축소
resource "aws_appautoscaling_policy" "worker_scale_in" {
  name               = "${var.project}-worker-scale-in"
  policy_type        = "StepScaling"
  resource_id        = aws_appautoscaling_target.worker.resource_id
  scalable_dimension = aws_appautoscaling_target.worker.scalable_dimension
  service_namespace  = aws_appautoscaling_target.worker.service_namespace

  step_scaling_policy_configuration {
    adjustment_type         = "ExactCapacity"   # 정확한 태스크 수 지정
    cooldown                = 600               # 10분 유휴 후 0으로 축소
    metric_aggregation_type = "Maximum"

    # 큐가 비어있을 때 (알람 임계값 이하) → 0으로 설정
    step_adjustment {
      metric_interval_upper_bound = 0
      scaling_adjustment          = 0
    }
  }
}
