data "aws_caller_identity" "current" {}

# ── ECS Worker Task Role ───────────────────────────────────────────────────
resource "aws_iam_role" "ecs_worker_task" {
  name = "${var.project}-ecs-worker-task-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = { Name = "${var.project}-ecs-worker-task-role" }
}

resource "aws_iam_role_policy" "ecs_worker_task" {
  name = "${var.project}-worker-policy"
  role = aws_iam_role.ecs_worker_task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "SQSConsume"
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility", "sqs:GetQueueAttributes"]
        Resource = [aws_sqs_queue.analyze.arn, aws_sqs_queue.execute.arn]
      },
      {
        Sid    = "SQSResultPublish"
        Effect = "Allow"
        Action = ["sqs:SendMessage", "sqs:GetQueueAttributes", "sqs:GetQueueUrl"]
        Resource = [
          aws_sqs_queue.page_analysis_result.arn,
          aws_sqs_queue.execute_result.arn,
          aws_sqs_queue.result.arn,
        ]
      },
      {
        Sid      = "S3Artifacts"
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:GetObject", "s3:DeleteObject", "s3:ListBucket"]
        Resource = [aws_s3_bucket.artifacts.arn, "${aws_s3_bucket.artifacts.arn}/*"]
      },
      {
        Sid      = "SecretsQaCreds"
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DeleteSecret"]
        Resource = "arn:aws:secretsmanager:${var.aws_region}:${data.aws_caller_identity.current.account_id}:secret:${var.project}/prod/qa-creds/*"
      },
      {
        Sid    = "SecretsInfra"
        Effect = "Allow"
        Action = ["secretsmanager:GetSecretValue"]
        Resource = [
          aws_secretsmanager_secret.db.arn,
          aws_secretsmanager_secret.gcp_ai.arn,
        ]
      },
    ]
  })
}

# ── ECS Worker Execution Role ──────────────────────────────────────────────
resource "aws_iam_role" "ecs_worker_execution" {
  name = "${var.project}-ecs-worker-execution-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = { Name = "${var.project}-ecs-worker-execution-role" }
}

resource "aws_iam_role_policy_attachment" "ecs_worker_execution" {
  role       = aws_iam_role.ecs_worker_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# ── IAM User: ec2-app (Backend API + CloudWatch Agent) ────────────────────
# 외부 EC2에서 aws configure 로 설정해 사용 (인스턴스 프로파일 대체)
resource "aws_iam_user" "ec2_app" {
  name = "${var.project}-ec2-app"
  tags = { Name = "${var.project}-ec2-app", Purpose = "Backend+CloudWatchAgent on external EC2" }
}

resource "aws_iam_policy" "ec2_app" {
  name = "${var.project}-ec2-app-policy"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "SQSSend"
        Effect   = "Allow"
        Action   = ["sqs:SendMessage", "sqs:GetQueueAttributes", "sqs:GetQueueUrl"]
        Resource = [aws_sqs_queue.analyze.arn, aws_sqs_queue.execute.arn, aws_sqs_queue.ai.arn]
      },
      {
        Sid    = "SQSResultConsume"
        Effect = "Allow"
        Action = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility", "sqs:GetQueueAttributes", "sqs:GetQueueUrl"]
        Resource = [
          aws_sqs_queue.page_analysis_result.arn,
          aws_sqs_queue.scenario_result.arn,
          aws_sqs_queue.execute_result.arn,
          aws_sqs_queue.result.arn,
        ]
      },
      {
        Sid      = "S3ArtifactsReadWrite"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:ListBucket"]
        Resource = [aws_s3_bucket.artifacts.arn, "${aws_s3_bucket.artifacts.arn}/*"]
      },
      {
        Sid    = "SecretsQaCreds"
        Effect = "Allow"
        Action = [
          "secretsmanager:CreateSecret",
          "secretsmanager:PutSecretValue",
          "secretsmanager:GetSecretValue",
          "secretsmanager:DeleteSecret",
          "secretsmanager:TagResource",
        ]
        Resource = "arn:aws:secretsmanager:${var.aws_region}:${data.aws_caller_identity.current.account_id}:secret:${var.project}/prod/qa-creds/*"
      },
      {
        Sid    = "SecretsUserJira"
        Effect = "Allow"
        Action = [
          "secretsmanager:CreateSecret",
          "secretsmanager:PutSecretValue",
          "secretsmanager:GetSecretValue",
          "secretsmanager:DeleteSecret",
        ]
        Resource = "arn:aws:secretsmanager:${var.aws_region}:${data.aws_caller_identity.current.account_id}:secret:${var.project}/prod/user-jira/*"
      },
      {
        Sid    = "SecretsInfraRead"
        Effect = "Allow"
        Action = ["secretsmanager:GetSecretValue"]
        Resource = [
          aws_secretsmanager_secret.db.arn,
          aws_secretsmanager_secret.gcp_ai.arn,
        ]
      },
      {
        Sid      = "CWLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
        Resource = "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:/autoqa/*:*"
      },
      {
        Sid      = "CWMetrics"
        Effect   = "Allow"
        Action   = ["cloudwatch:PutMetricData"]
        Resource = "*"
        Condition = {
          StringEquals = { "cloudwatch:namespace" = "AutoQA/EC2" }
        }
      },
    ]
  })
}

resource "aws_iam_user_policy_attachment" "ec2_app" {
  user       = aws_iam_user.ec2_app.name
  policy_arn = aws_iam_policy.ec2_app.arn
}

resource "aws_iam_access_key" "ec2_app" {
  user = aws_iam_user.ec2_app.name
  # ⚠️ Secret Access Key가 terraform.tfstate 에 평문 저장됩니다.
  # 운영 환경에서는 반드시 S3 Remote Backend + SSE-KMS 암호화를 설정하세요:
  # https://developer.hashicorp.com/terraform/language/backend/s3
}

# ── IAM User: ec2-jenkins (CI/CD — Playwright ECR push + ECS deploy) ──────
resource "aws_iam_user" "ec2_jenkins" {
  name = "${var.project}-ec2-jenkins"
  tags = { Name = "${var.project}-ec2-jenkins", Purpose = "Jenkins CI/CD on external EC2" }
}

resource "aws_iam_user_policy" "ec2_jenkins" {
  name = "${var.project}-ec2-jenkins-policy"
  user = aws_iam_user.ec2_jenkins.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # Playwright 이미지를 ECR에 push (backend/frontend는 로컬 빌드이므로 불필요)
        Sid    = "ECRPush"
        Effect = "Allow"
        Action = [
          "ecr:GetAuthorizationToken",
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
          "ecr:PutImage",
          "ecr:InitiateLayerUpload",
          "ecr:UploadLayerPart",
          "ecr:CompleteLayerUpload",
          "ecr:DescribeRepositories",
          "ecr:ListImages",
        ]
        Resource = "*"
      },
      {
        # Playwright 이미지 push 후 ECS 서비스 롤링 업데이트
        Sid    = "ECSdeploy"
        Effect = "Allow"
        Action = [
          "ecs:UpdateService",
          "ecs:DescribeServices",
          "ecs:RegisterTaskDefinition",
          "ecs:DescribeTaskDefinition",
          "ecs:ListTaskDefinitions",
        ]
        Resource = "*"
      },
      {
        Sid    = "IAMPassRole"
        Effect = "Allow"
        Action = ["iam:PassRole"]
        Resource = [
          aws_iam_role.ecs_worker_task.arn,
          aws_iam_role.ecs_worker_execution.arn,
          aws_iam_role.ai_gpu_task.arn,
          aws_iam_role.ai_gpu_execution.arn,
        ]
      },
    ]
  })
}

resource "aws_iam_access_key" "ec2_jenkins" {
  user = aws_iam_user.ec2_jenkins.name
  # ⚠️ 위 ec2_app과 동일: tfstate 평문 저장 위험. Remote Backend 필수.
}
