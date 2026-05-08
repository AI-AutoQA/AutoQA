# --------------------------------------------------------------------------
# AI GPU Worker - ECS on EC2 with g6e capacity provider
#
# Flow:
#   Backend -> SQS ai-queue -> ECS GPU worker -> S3/Redis/result queue
#
# The model is intentionally outside the ECR image. The container mounts the
# EC2 host model cache at /models and reads BASE_MODEL_PATH/LORA_PATH there.
# --------------------------------------------------------------------------

data "aws_ssm_parameter" "ecs_gpu_optimized_ami" {
  name = "/aws/service/ecs/optimized-ami/amazon-linux-2023/gpu/recommended/image_id"
}

locals {
  ai_gpu_ami_id = coalesce(var.ai_gpu_ami_id, data.aws_ssm_parameter.ecs_gpu_optimized_ami.value)

  ai_model_source_s3_resources = flatten([
    for bucket_arn in var.ai_model_source_bucket_arns : [bucket_arn, "${bucket_arn}/*"]
  ])
}

# -- ECS cluster -----------------------------------------------------------
resource "aws_ecs_cluster" "ai_gpu" {
  name = "${var.project}-gpu-cluster"

  setting {
    name  = "containerInsights"
    value = "disabled"
  }

  tags = { Name = "${var.project}-gpu-cluster" }
}

resource "aws_cloudwatch_log_group" "ai_gpu_worker" {
  name              = "/autoqa/ecs/ai-worker"
  retention_in_days = 7
  tags              = { Name = "${var.project}-ai-gpu-worker-logs" }
}

# -- Security groups -------------------------------------------------------
resource "aws_security_group" "ai_gpu_instance" {
  name        = "${var.project}-sg-ai-gpu-instance"
  description = "AI GPU ECS container instances - outbound only"
  vpc_id      = aws_vpc.main.id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
    description = "Allow outbound to ECR/SQS/S3/CloudWatch/Redis/model sources"
  }

  tags = { Name = "${var.project}-sg-ai-gpu-instance" }
}

# -- ECS container instance IAM ------------------------------------------
resource "aws_iam_role" "ai_gpu_instance" {
  name = "${var.project}-ai-gpu-instance-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = { Name = "${var.project}-ai-gpu-instance-role" }
}

resource "aws_iam_role_policy_attachment" "ai_gpu_instance_ecs" {
  role       = aws_iam_role.ai_gpu_instance.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonEC2ContainerServiceforEC2Role"
}

resource "aws_iam_role_policy_attachment" "ai_gpu_instance_ssm" {
  role       = aws_iam_role.ai_gpu_instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# CloudWatch Agent가 nvidia GPU 메트릭을 AutoQA/AIGpu 네임스페이스에 전송할 수 있도록 허용
resource "aws_iam_role_policy_attachment" "ai_gpu_instance_cw_agent" {
  role       = aws_iam_role.ai_gpu_instance.name
  policy_arn = "arn:aws:iam::aws:policy/CloudWatchAgentServerPolicy"
}

resource "aws_iam_role_policy" "ai_gpu_instance_model_cache" {
  name = "${var.project}-ai-gpu-model-cache-policy"
  role = aws_iam_role.ai_gpu_instance.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat(
      [
        {
          Sid    = "ModelCacheFromArtifactsBucket"
          Effect = "Allow"
          Action = ["s3:GetObject", "s3:ListBucket"]
          Resource = [
            aws_s3_bucket.artifacts.arn,
            "${aws_s3_bucket.artifacts.arn}/*",
          ]
        }
      ],
      length(local.ai_model_source_s3_resources) == 0 ? [] : [
        {
          Sid      = "ModelCacheFromConfiguredBuckets"
          Effect   = "Allow"
          Action   = ["s3:GetObject", "s3:ListBucket"]
          Resource = local.ai_model_source_s3_resources
        }
      ],
      [
        {
          Sid      = "SecretsManagerHFTokenForModelBake"
          Effect   = "Allow"
          Action   = ["secretsmanager:GetSecretValue"]
          Resource = "arn:aws:secretsmanager:${var.aws_region}:${data.aws_caller_identity.current.account_id}:secret:autoqa/hf-token*"
        },
        {
          Sid      = "EC2TagModelBakeStatus"
          Effect   = "Allow"
          Action   = ["ec2:CreateTags"]
          Resource = "arn:aws:ec2:${var.aws_region}:${data.aws_caller_identity.current.account_id}:instance/*"
        }
      ]
    )
  })
}

resource "aws_iam_instance_profile" "ai_gpu_instance" {
  name = "${var.project}-ai-gpu-instance-profile"
  role = aws_iam_role.ai_gpu_instance.name
}

# -- ECS task IAM ----------------------------------------------------------
resource "aws_iam_role" "ai_gpu_task" {
  name = "${var.project}-ai-gpu-task-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = { Name = "${var.project}-ai-gpu-task-role" }
}

resource "aws_iam_role_policy" "ai_gpu_task" {
  name = "${var.project}-ai-gpu-task-policy"
  role = aws_iam_role.ai_gpu_task.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "SQSConsumeInferenceJobs"
        Effect = "Allow"
        Action = [
          "sqs:ReceiveMessage",
          "sqs:DeleteMessage",
          "sqs:ChangeMessageVisibility",
          "sqs:GetQueueAttributes",
          "sqs:GetQueueUrl",
        ]
        Resource = aws_sqs_queue.ai.arn
      },
      {
        Sid    = "SQSPublishScenarioResults"
        Effect = "Allow"
        Action = ["sqs:SendMessage", "sqs:GetQueueAttributes", "sqs:GetQueueUrl"]
        Resource = [
          aws_sqs_queue.scenario_result.arn,
          aws_sqs_queue.result.arn,
        ]
      },
      {
        Sid      = "S3ArtifactsAccess"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:ListBucket"]
        Resource = [aws_s3_bucket.artifacts.arn, "${aws_s3_bucket.artifacts.arn}/*"]
      },
      {
        Sid      = "SecretsManagerHFToken"
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = "arn:aws:secretsmanager:${var.aws_region}:${data.aws_caller_identity.current.account_id}:secret:autoqa/hf-token*"
      },
    ]
  })
}

resource "aws_iam_role" "ai_gpu_execution" {
  name = "${var.project}-ai-gpu-execution-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = { Name = "${var.project}-ai-gpu-execution-role" }
}

resource "aws_iam_role_policy_attachment" "ai_gpu_execution" {
  role       = aws_iam_role.ai_gpu_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# -- EC2 capacity provider ------------------------------------------------
resource "aws_launch_template" "ai_gpu" {
  name_prefix   = "${var.project}-ai-gpu-"
  image_id      = local.ai_gpu_ami_id
  instance_type = var.ai_instance_type

  iam_instance_profile {
    name = aws_iam_instance_profile.ai_gpu_instance.name
  }

  vpc_security_group_ids = [aws_security_group.ai_gpu_instance.id]

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
  }

  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      volume_size                = var.ai_gpu_root_volume_size
      volume_type                = "gp3"
      throughput                 = var.ai_gpu_root_volume_throughput
      volume_initialization_rate = var.ai_gpu_root_volume_initialization_rate
      encrypted                  = true
      delete_on_termination      = true
    }
  }

  user_data = base64encode(templatefile("${path.module}/ai_ecs_userdata.sh.tpl", {
    cluster_name          = aws_ecs_cluster.ai_gpu.name
    model_cache_host_path = var.ai_model_cache_host_path
    model_s3_uri          = var.ai_model_s3_uri
    base_model_path       = var.ai_base_model_path
    prewarm_model_on_boot = var.ai_prewarm_model_on_boot
  }))

  tag_specifications {
    resource_type = "instance"
    tags          = { Name = "${var.project}-ai-gpu" }
  }

  tag_specifications {
    resource_type = "volume"
    tags          = { Name = "${var.project}-ai-gpu-root" }
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_autoscaling_group" "ai_gpu" {
  name                      = "${var.project}-ai-gpu-asg"
  min_size                  = var.ai_gpu_asg_min_size
  desired_capacity          = var.ai_gpu_asg_desired_capacity
  max_size                  = var.ai_gpu_asg_max_size
  vpc_zone_identifier       = aws_subnet.public[*].id
  health_check_type         = "EC2"
  protect_from_scale_in     = true
  wait_for_capacity_timeout = "0"

  launch_template {
    id      = aws_launch_template.ai_gpu.id
    version = "$Latest"
  }

  tag {
    key                 = "Name"
    value               = "${var.project}-ai-gpu"
    propagate_at_launch = true
  }

  tag {
    key                 = "AmazonECSManaged"
    value               = "true"
    propagate_at_launch = true
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_ecs_capacity_provider" "ai_gpu" {
  name = "${var.project}-g6e-capacity-provider"

  auto_scaling_group_provider {
    auto_scaling_group_arn         = aws_autoscaling_group.ai_gpu.arn
    managed_termination_protection = "ENABLED"

    managed_scaling {
      status                    = "ENABLED"
      target_capacity           = 100
      minimum_scaling_step_size = 1
      maximum_scaling_step_size = 1
    }
  }

  tags = { Name = "${var.project}-g6e-capacity-provider" }
}

resource "aws_ecs_cluster_capacity_providers" "ai_gpu" {
  cluster_name       = aws_ecs_cluster.ai_gpu.name
  capacity_providers = [aws_ecs_capacity_provider.ai_gpu.name]

  default_capacity_provider_strategy {
    base              = 0
    weight            = 1
    capacity_provider = aws_ecs_capacity_provider.ai_gpu.name
  }
}

# -- GPU worker task/service ---------------------------------------------
resource "aws_ecs_task_definition" "ai_gpu_worker" {
  family                   = "${var.project}-gemma-gpu-worker"
  network_mode             = "bridge"
  requires_compatibilities = ["EC2"]
  cpu                      = var.ai_gpu_task_cpu
  memory                   = var.ai_gpu_task_memory
  task_role_arn            = aws_iam_role.ai_gpu_task.arn
  execution_role_arn       = aws_iam_role.ai_gpu_execution.arn

  container_definitions = jsonencode([{
    name      = "gemma-worker"
    image     = "${aws_ecr_repository.main["ai"].repository_url}:${var.ai_worker_image_tag}"
    essential = true
    command   = ["python", "-m", "app.worker"]

    resourceRequirements = [{
      type  = "GPU"
      value = "1"
    }]

    environment = [
      { name = "AWS_REGION", value = var.aws_region },
      { name = "SQS_WORK_QUEUE_URL", value = aws_sqs_queue.ai.url },
      { name = "SQS_RESULT_QUEUE_URL", value = aws_sqs_queue.scenario_result.url },
      { name = "SQS_WAIT_TIME_SECONDS", value = tostring(var.ai_sqs_wait_time_seconds) },
      { name = "SQS_VISIBILITY_TIMEOUT", value = tostring(aws_sqs_queue.ai.visibility_timeout_seconds) },
      { name = "S3_RESULT_BUCKET", value = aws_s3_bucket.artifacts.bucket },
      { name = "BASE_MODEL_PATH", value = var.ai_base_model_path },
      { name = "BASE_MODEL_ID", value = var.ai_base_model_id },
      { name = "MODEL_PATH", value = var.ai_base_model_path },
      { name = "LORA_PATH", value = var.ai_lora_path },
      { name = "MAX_NEW_TOKENS", value = tostring(var.ai_max_new_tokens) },
      { name = "MAX_INPUT_CHARS", value = tostring(var.ai_max_input_chars) },
      { name = "REDIS_HOST", value = var.ext_ec2_eip },
      { name = "REDIS_PORT", value = "6379" },
      { name = "REDIS_DB", value = tostring(var.ai_redis_db) },
      { name = "REDIS_PASSWORD", value = var.redis_password },
      { name = "REDIS_TTL_SECONDS", value = "86400" },
      { name = "IDLE_TIMEOUT_SEC", value = tostring(var.ai_worker_idle_timeout_seconds) },
      { name = "LOG_LEVEL", value = var.ai_log_level },
      { name = "USE_VLLM_LORA", value = var.ai_use_vllm_lora ? "1" : "0" },
      { name = "VLLM_GPU_MEMORY_UTIL", value = "0.85" },
      { name = "VLLM_MAX_MODEL_LEN", value = tostring(var.ai_vllm_max_model_len) },
      { name = "VLLM_MAX_LORA_RANK", value = tostring(var.ai_vllm_max_lora_rank) },
    ]

    mountPoints = [{
      sourceVolume  = "model-cache"
      containerPath = "/models"
      readOnly      = true
    }]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.ai_gpu_worker.name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = "worker"
      }
    }
  }])

  volume {
    name      = "model-cache"
    host_path = var.ai_model_cache_host_path
  }

  tags = { Name = "${var.project}-gemma-gpu-worker-task" }
}

resource "aws_ecs_service" "ai_gpu_worker" {
  name            = "${var.project}-gemma-gpu-worker"
  cluster         = aws_ecs_cluster.ai_gpu.id
  task_definition = aws_ecs_task_definition.ai_gpu_worker.arn
  desired_count   = var.ai_gpu_worker_desired_count

  capacity_provider_strategy {
    capacity_provider = aws_ecs_capacity_provider.ai_gpu.name
    weight            = 1
    base              = min(1, var.ai_gpu_worker_desired_count)
  }

  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100

  lifecycle {
    ignore_changes = [desired_count]
  }

  depends_on = [aws_ecs_cluster_capacity_providers.ai_gpu]

  tags = { Name = "${var.project}-gemma-gpu-worker-service" }
}

resource "aws_ecs_task_definition" "ai_gpu_worker_pinned" {
  family                   = "${var.project}-gemma-gpu-worker-pinned"
  network_mode             = "bridge"
  requires_compatibilities = ["EC2"]
  cpu                      = var.ai_gpu_task_cpu
  memory                   = var.ai_gpu_task_memory
  task_role_arn            = aws_iam_role.ai_gpu_task.arn
  execution_role_arn       = aws_iam_role.ai_gpu_execution.arn

  container_definitions = jsonencode([{
    name      = "gemma-worker"
    image     = "${aws_ecr_repository.main["ai"].repository_url}:${var.ai_worker_image_tag}"
    essential = true
    command   = ["python", "-m", "app.worker"]

    resourceRequirements = [{
      type  = "GPU"
      value = "1"
    }]

    environment = [
      { name = "AWS_REGION", value = var.aws_region },
      { name = "SQS_WORK_QUEUE_URL", value = aws_sqs_queue.ai.url },
      { name = "SQS_RESULT_QUEUE_URL", value = aws_sqs_queue.scenario_result.url },
      { name = "SQS_WAIT_TIME_SECONDS", value = tostring(var.ai_sqs_wait_time_seconds) },
      { name = "SQS_VISIBILITY_TIMEOUT", value = tostring(aws_sqs_queue.ai.visibility_timeout_seconds) },
      { name = "S3_RESULT_BUCKET", value = aws_s3_bucket.artifacts.bucket },
      { name = "BASE_MODEL_PATH", value = var.ai_base_model_path },
      { name = "BASE_MODEL_ID", value = var.ai_base_model_id },
      { name = "MODEL_PATH", value = var.ai_base_model_path },
      { name = "LORA_PATH", value = var.ai_lora_path },
      { name = "MAX_NEW_TOKENS", value = tostring(var.ai_max_new_tokens) },
      { name = "MAX_INPUT_CHARS", value = tostring(var.ai_max_input_chars) },
      { name = "REDIS_HOST", value = var.ext_ec2_eip },
      { name = "REDIS_PORT", value = "6379" },
      { name = "REDIS_DB", value = tostring(var.ai_redis_db) },
      { name = "REDIS_PASSWORD", value = var.redis_password },
      { name = "REDIS_TTL_SECONDS", value = "86400" },
      { name = "IDLE_TIMEOUT_SEC", value = "0" },
      { name = "WORKER_MODE", value = "pinned" },
      { name = "LOG_LEVEL", value = var.ai_log_level },
      { name = "USE_VLLM_LORA", value = var.ai_use_vllm_lora ? "1" : "0" },
      { name = "VLLM_GPU_MEMORY_UTIL", value = "0.85" },
      { name = "VLLM_MAX_MODEL_LEN", value = tostring(var.ai_vllm_max_model_len) },
      { name = "VLLM_MAX_LORA_RANK", value = tostring(var.ai_vllm_max_lora_rank) },
    ]

    mountPoints = [{
      sourceVolume  = "model-cache"
      containerPath = "/models"
      readOnly      = true
    }]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.ai_gpu_worker.name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = "worker-pinned"
      }
    }
  }])

  volume {
    name      = "model-cache"
    host_path = var.ai_model_cache_host_path
  }

  tags = { Name = "${var.project}-gemma-gpu-worker-pinned-task" }
}

resource "aws_ecs_service" "ai_gpu_worker_pinned" {
  name            = "${var.project}-gemma-gpu-worker-pinned"
  cluster         = aws_ecs_cluster.ai_gpu.id
  task_definition = aws_ecs_task_definition.ai_gpu_worker_pinned.arn
  desired_count   = 0

  capacity_provider_strategy {
    capacity_provider = aws_ecs_capacity_provider.ai_gpu.name
    weight            = 1
    base              = 0
  }

  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100

  lifecycle {
    ignore_changes = [desired_count]
  }

  depends_on = [aws_ecs_cluster_capacity_providers.ai_gpu]

  tags = { Name = "${var.project}-gemma-gpu-worker-pinned-service" }
}

# -- SQS-driven cold-start autoscaling ------------------------------------
resource "aws_appautoscaling_target" "ai_gpu_worker" {
  max_capacity       = var.ai_gpu_worker_max_count
  min_capacity       = 0
  resource_id        = "service/${aws_ecs_cluster.ai_gpu.name}/${aws_ecs_service.ai_gpu_worker.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"

  depends_on = [aws_ecs_service.ai_gpu_worker]
}

resource "aws_appautoscaling_policy" "ai_gpu_worker_scale_out" {
  name               = "${var.project}-ai-gpu-worker-scale-out"
  policy_type        = "StepScaling"
  resource_id        = aws_appautoscaling_target.ai_gpu_worker.resource_id
  scalable_dimension = aws_appautoscaling_target.ai_gpu_worker.scalable_dimension
  service_namespace  = aws_appautoscaling_target.ai_gpu_worker.service_namespace

  step_scaling_policy_configuration {
    adjustment_type         = "ChangeInCapacity"
    cooldown                = 300
    metric_aggregation_type = "Maximum"

    step_adjustment {
      metric_interval_lower_bound = 0
      scaling_adjustment          = 1
    }
  }
}

resource "aws_appautoscaling_policy" "ai_gpu_worker_scale_in" {
  name               = "${var.project}-ai-gpu-worker-scale-in"
  policy_type        = "StepScaling"
  resource_id        = aws_appautoscaling_target.ai_gpu_worker.resource_id
  scalable_dimension = aws_appautoscaling_target.ai_gpu_worker.scalable_dimension
  service_namespace  = aws_appautoscaling_target.ai_gpu_worker.service_namespace

  step_scaling_policy_configuration {
    adjustment_type         = "ExactCapacity"
    cooldown                = 300
    metric_aggregation_type = "Maximum"

    step_adjustment {
      metric_interval_upper_bound = 0
      scaling_adjustment          = 0
    }
  }
}
