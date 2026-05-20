# ──────────────────────────────────────────────────────────────────────────
# ECS - Playwright Worker
#
# 기본 0 태스크로 시작, SQS 메시지 유무에 따라 0~4 태스크로 자동 스케일
# Fargate 사용 (서버리스 컨테이너, EC2 관리 불필요, 초 단위 과금)
# ──────────────────────────────────────────────────────────────────────────

# ECS 클러스터
resource "aws_ecs_cluster" "main" {
  name = "${var.project}-cluster"

  setting {
    name  = "containerInsights"
    value = "disabled"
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

# Worker 로그 그룹
resource "aws_cloudwatch_log_group" "worker" {
  name              = "/autoqa/ecs/worker"
  retention_in_days = 7
  tags              = { Name = "${var.project}-worker-logs" }
}

# ── Task Definition ───────────────────────────────────────────────────────
resource "aws_ecs_task_definition" "worker" {
  family                   = "${var.project}-worker"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = var.worker_cpu    # 4096 = 4 vCPU
  memory                   = var.worker_memory # 16384 = 16 GB
  task_role_arn            = aws_iam_role.ecs_worker_task.arn
  execution_role_arn       = aws_iam_role.ecs_worker_execution.arn

  container_definitions = jsonencode([{
    name      = "playwright-worker"
    image     = "${aws_ecr_repository.main["playwright"].repository_url}:${var.worker_image_tag}"
    essential = true

    environment = [
      { name = "AWS_REGION", value = var.aws_region },
      { name = "ANALYZE_QUEUE_URL", value = aws_sqs_queue.analyze.url },
      { name = "EXECUTE_QUEUE_URL", value = aws_sqs_queue.execute.url },
      { name = "RESULT_QUEUE_URL", value = aws_sqs_queue.result.url },
      { name = "PAGE_ANALYSIS_RESULT_QUEUE_URL", value = aws_sqs_queue.page_analysis_result.url },
      { name = "EXECUTE_RESULT_QUEUE_URL", value = aws_sqs_queue.execute_result.url },
      { name = "SQS_PAGE_ANALYSIS_RESULT_QUEUE_URL", value = aws_sqs_queue.page_analysis_result.url },
      { name = "SQS_EXECUTE_RESULT_QUEUE_URL", value = aws_sqs_queue.execute_result.url },
      { name = "S3_BUCKET", value = aws_s3_bucket.artifacts.bucket },
      { name = "REDIS_HOST", value = var.ext_ec2_eip },
      { name = "REDIS_PORT", value = "6379" },
      { name = "REDIS_PASSWORD", value = var.redis_password },
      { name = "SECRETS_PREFIX", value = "${var.project}/prod" },
      { name = "MAX_PAGES", value = "200" },
      { name = "MAX_PARALLEL_PAGES", value = "2" },
      { name = "MAX_PARALLEL_PREFLIGHT_CHECKS", value = "8" },
      { name = "CRAWL_MAX_PAGES_LIMIT", value = "500" },
      { name = "CRAWL_MAX_PARALLEL_PAGES_LIMIT", value = "6" },
      { name = "CRAWL_MAX_PREFLIGHT_LIMIT", value = "16" },
      { name = "CRAWL_REQUEST_DELAY_MS", value = "1000" },
      { name = "RESPECT_ROBOTS_TXT", value = "false" },
      { name = "BLOCK_ANALYSIS_RESOURCES", value = "false" },
      { name = "QA_MAX_PARALLEL_SCENARIOS", value = "2" },
      { name = "QA_PARALLEL_SMOKE", value = "3" },
      { name = "QA_PARALLEL_REGRESSION", value = "2" },
      { name = "QA_PARALLEL_FULL", value = "1" },
      { name = "QA_SCREENSHOT_RETRY_COUNT", value = "2" },
      { name = "QA_SCREENSHOT_RETRY_DELAY_MS", value = "250" },
    ]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.worker.name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = "worker"
      }
    }

    healthCheck = {
      command     = ["CMD-SHELL", "node -e 'process.exit(0)'"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 60
    }
  }])

  tags = { Name = "${var.project}-worker-task" }
}

# ── ECS Service (기본 0 태스크) ───────────────────────────────────────────
resource "aws_ecs_service" "worker" {
  name            = "${var.project}-worker"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = 0
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.worker.id]
    assign_public_ip = true
  }

  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 200

  lifecycle {
    ignore_changes = [desired_count, task_definition]
  }

  tags = { Name = "${var.project}-worker-service" }
}

# ── Pinned Worker Service (manual warm standby) ───────────────────────────
# SQS autoscaling 대상이 아니므로 운영자가 CLI로 desiredCount 1을 유지할 때 사용한다.
resource "aws_ecs_service" "worker_pinned" {
  name            = "${var.project}-worker-pinned"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = 0
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.worker.id]
    assign_public_ip = true
  }

  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 200

  lifecycle {
    ignore_changes = [desired_count, task_definition]
  }

  tags = { Name = "${var.project}-worker-pinned-service" }
}

# ── Application AutoScaling (0~max 태스크) ────────────────────────────────
resource "aws_appautoscaling_target" "worker" {
  max_capacity       = var.worker_max_count
  min_capacity       = 0
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.worker.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"

  depends_on = [aws_ecs_service.worker]
}

# Scale Out: SQS에 메시지가 있으면 태스크 +1
resource "aws_appautoscaling_policy" "worker_scale_out" {
  name               = "${var.project}-worker-scale-out"
  policy_type        = "StepScaling"
  resource_id        = aws_appautoscaling_target.worker.resource_id
  scalable_dimension = aws_appautoscaling_target.worker.scalable_dimension
  service_namespace  = aws_appautoscaling_target.worker.service_namespace

  step_scaling_policy_configuration {
    adjustment_type         = "ChangeInCapacity"
    cooldown                = 60
    metric_aggregation_type = "Maximum"

    step_adjustment {
      metric_interval_lower_bound = 0
      scaling_adjustment          = 1
    }
  }
}

# Scale In: 큐가 10분간 비어있으면 0으로 축소
resource "aws_appautoscaling_policy" "worker_scale_in" {
  name               = "${var.project}-worker-scale-in"
  policy_type        = "StepScaling"
  resource_id        = aws_appautoscaling_target.worker.resource_id
  scalable_dimension = aws_appautoscaling_target.worker.scalable_dimension
  service_namespace  = aws_appautoscaling_target.worker.service_namespace

  step_scaling_policy_configuration {
    adjustment_type         = "ExactCapacity"
    cooldown                = 600
    metric_aggregation_type = "Maximum"

    step_adjustment {
      metric_interval_upper_bound = 0
      scaling_adjustment          = 0
    }
  }
}
