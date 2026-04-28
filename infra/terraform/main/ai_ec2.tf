# ──────────────────────────────────────────────────────────────────────────
# AI EC2 — g6.xlarge Spot Instance (NVIDIA L4 24GB VRAM)
#
# 운영 방식: 수요 기반 (Stop/Start)
#   - AI EC2 Running: Backend가 HTTP 직접 호출
#   - AI EC2 Stopped: Backend가 SQS ai-queue에 투입 → Lambda가 Start 트리거
#   - Idle 15분 후 자동 Stop (autostop.sh)
#
# 모델 구성:
#   - EBS 100GB: /app/models/base/  ← Gemma4 base (최초 1회 HF 다운로드)
#   - ECR 이미지: /app/models/lora/ ← LoRA adapter 포함
#   - ECR: autoqa/ai:latest         ← Python FastAPI 서버 이미지
# ──────────────────────────────────────────────────────────────────────────

# ── Security Group ────────────────────────────────────────────────────────
resource "aws_security_group" "ai" {
  name        = "${var.project}-sg-ai"
  description = "AI EC2 - port 8000 from external EC2 only"
  vpc_id      = aws_vpc.main.id

  # 외부 EC2(Backend)에서만 AI API 접근 허용
  ingress {
    from_port   = 8000
    to_port     = 8000
    protocol    = "tcp"
    cidr_blocks = ["${var.ext_ec2_eip}/32"]
    description = "AI API from external EC2"
  }

  # SSH (운영 관리용 — 필요 시 IP 제한 권장)
  ingress {
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = ["${var.ext_ec2_eip}/32"]
    description = "SSH from external EC2"
  }

  # 아웃바운드: 전체 허용 (HuggingFace, S3, ECR, SQS, Redis 접근)
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
    description = "Allow all outbound"
  }

  tags = { Name = "${var.project}-sg-ai" }
}

# ── IAM Role (EC2 Instance Profile) ──────────────────────────────────────
resource "aws_iam_role" "ai_ec2" {
  name = "${var.project}-ai-ec2-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = { Name = "${var.project}-ai-ec2-role" }
}

resource "aws_iam_role_policy" "ai_ec2" {
  name = "${var.project}-ai-ec2-policy"
  role = aws_iam_role.ai_ec2.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # SQS ai-queue 폴링 + 메시지 삭제
        Sid    = "SQSConsume"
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
        # AI 추론 완료·실패 결과를 Backend EC2가 consume하는 result-queue로 전달
        Sid      = "SQSResultPublish"
        Effect   = "Allow"
        Action   = ["sqs:SendMessage", "sqs:GetQueueAttributes", "sqs:GetQueueUrl"]
        Resource = aws_sqs_queue.result.arn
      },
      {
        # S3 아티팩트 버킷 읽기 (job 입력 데이터) + 설정 스크립트 읽기
        Sid      = "S3ArtifactsRead"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:ListBucket"]
        Resource = [aws_s3_bucket.artifacts.arn, "${aws_s3_bucket.artifacts.arn}/*"]
      },
      {
        # Redis에 결과 저장을 위해 EC2 외부 통신 (IAM 불필요 — 네트워크 레벨)
        # ECR에서 AI 이미지 pull
        Sid    = "ECRPull"
        Effect = "Allow"
        Action = [
          "ecr:GetAuthorizationToken",
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
        ]
        Resource = "*"
      },
      {
        # idle 감지 후 자기 자신 Stop
        Sid      = "EC2SelfStop"
        Effect   = "Allow"
        Action   = ["ec2:StopInstances"]
        Resource = "arn:aws:ec2:${var.aws_region}:${data.aws_caller_identity.current.account_id}:instance/*"
        Condition = {
          StringEquals = {
            "ec2:ResourceTag/Name" = "${var.project}-ai"
          }
        }
      },
      {
        # CloudWatch 로그
        Sid      = "CWLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:/autoqa/ai*:*"
      },
      {
        # SSM Session Manager — 인프라팀이 SSH 키 없이 명령 실행 (update-ai-image.sh)
        Sid    = "SSMAgent"
        Effect = "Allow"
        Action = [
          "ssm:UpdateInstanceInformation",
          "ssmmessages:CreateControlChannel",
          "ssmmessages:CreateDataChannel",
          "ssmmessages:OpenControlChannel",
          "ssmmessages:OpenDataChannel",
          "ec2messages:AcknowledgeMessage",
          "ec2messages:DeleteMessage",
          "ec2messages:FailMessage",
          "ec2messages:GetEndpoint",
          "ec2messages:GetMessages",
          "ec2messages:SendReply",
        ]
        Resource = "*"
      },
      {
        # HuggingFace 토큰 — Secrets Manager에서 읽기
        Sid      = "SecretsManagerHFToken"
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = "arn:aws:secretsmanager:${var.aws_region}:${data.aws_caller_identity.current.account_id}:secret:autoqa/hf-token*"
      },
    ]
  })
}

resource "aws_iam_instance_profile" "ai_ec2" {
  name = "${var.project}-ai-ec2-profile"
  role = aws_iam_role.ai_ec2.name
}

# ── EBS 볼륨 (base 모델 영구 저장 — 1회만 다운로드) ──────────────────────────
# LoRA는 Docker 이미지에 포함됨. EBS는 Gemma4 base 모델 전용.
resource "aws_ebs_volume" "ai_models" {
  availability_zone = "${var.aws_region}a"
  size              = 100 # GB — Gemma4 base ~16GB + 여유
  type              = "gp3"
  encrypted         = true

  tags = { Name = "${var.project}-ai-models" }
}

# ── Launch Template (Spot 설정 포함) ─────────────────────────────────────
resource "aws_launch_template" "ai" {
  name_prefix   = "${var.project}-ai-"
  image_id      = var.ai_ec2_ami # Deep Learning AMI (CUDA 사전 설치)
  instance_type = "g6.xlarge"    # NVIDIA L4 24GB VRAM

  iam_instance_profile {
    name = aws_iam_instance_profile.ai_ec2.name
  }

  # Public IP + SG + Subnet을 네트워크 인터페이스에서 함께 설정
  network_interfaces {
    associate_public_ip_address = true
    security_groups             = [aws_security_group.ai.id]
    subnet_id                   = aws_subnet.public[0].id
    delete_on_termination       = true
  }

  metadata_options {
    http_endpoint = "enabled"
    http_tokens   = "required"
  }

  # Spot 요청
  instance_market_options {
    market_type = "spot"
    spot_options {
      max_price                      = var.ai_spot_max_price
      spot_instance_type             = "persistent"
      instance_interruption_behavior = "stop"
    }
  }

  # 루트 볼륨 (Deep Learning AMI 스냅샷 최소 75GB 요구)
  block_device_mappings {
    device_name = "/dev/sda1"
    ebs {
      volume_size           = 80
      volume_type           = "gp3"
      delete_on_termination = true
    }
  }

  # 부팅 시 startup.sh 자동 실행
  user_data = base64encode(templatefile("${path.module}/ai_userdata.sh.tpl", {
    aws_region                  = var.aws_region
    ecr_registry                = "${data.aws_caller_identity.current.account_id}.dkr.ecr.${var.aws_region}.amazonaws.com"
    redis_host                  = var.ext_ec2_eip
    sqs_ai_url                  = aws_sqs_queue.ai.url
    sqs_result_url              = aws_sqs_queue.result.url
    ai_image_url                = "${aws_ecr_repository.main["ai"].repository_url}:latest"
    ai_models_volume_id         = aws_ebs_volume.ai_models.id
    ai_models_volume_id_no_dash = replace(aws_ebs_volume.ai_models.id, "-", "")
  }))

  tag_specifications {
    resource_type = "instance"
    tags          = { Name = "${var.project}-ai" }
  }

  tag_specifications {
    resource_type = "volume"
    tags          = { Name = "${var.project}-ai-root" }
  }

  tag_specifications {
    resource_type = "spot-instances-request"
    tags          = { Name = "${var.project}-ai-spot-request" }
  }

  lifecycle {
    create_before_destroy = true
  }
}

# ── EC2 Instance (Spot) ───────────────────────────────────────────────────
# 최초 Terraform apply 시 생성 후 수동으로 Stop → 이후 Lambda가 Start/Stop 관리
resource "aws_instance" "ai" {
  launch_template {
    id      = aws_launch_template.ai.id
    version = "$Latest"
  }

  # subnet은 Launch Template network_interfaces에서 지정

  # 모델 EBS 볼륨 attach
  # availability_zone 일치 필요 (public[0] = ap-northeast-2a)

  tags = { Name = "${var.project}-ai" }

  lifecycle {
    # Terraform이 인스턴스 상태를 강제 변경하지 않도록
    # persistent Spot 인스턴스는 terminate 시 Spot Request가 open 상태로 돌아가
    # 새 인스턴스를 재생성하므로, 일반 apply/destroy에서 보호한다.
    ignore_changes  = [user_data, launch_template, ami]
    prevent_destroy = true
  }
}

# EBS 볼륨 attach
resource "aws_volume_attachment" "ai_models" {
  device_name = "/dev/sdf"
  volume_id   = aws_ebs_volume.ai_models.id
  instance_id = aws_instance.ai.id

  # Stop 상태에서도 attach 유지
  stop_instance_before_detaching = true
}

# ── Lambda: AI EC2 자동 Start (SQS 메시지 감지 시) ───────────────────────
data "archive_file" "lambda_ai_starter" {
  type        = "zip"
  output_path = "${path.module}/.terraform/lambda_ai_starter.zip"
  source {
    content  = <<-PYTHON
import boto3, os

def handler(event, context):
    region = os.environ['AWS_REGION']
    ec2 = boto3.client('ec2', region_name=region)
    sqs = boto3.client('sqs', region_name=region)
    instance_id = os.environ['AI_INSTANCE_ID']
    queue_url = os.environ['AI_QUEUE_URL']
    retry_visibility = int(os.environ.get('AI_QUEUE_RETRY_VISIBILITY_SECONDS', '180'))

    resp = ec2.describe_instances(InstanceIds=[instance_id])
    state = resp['Reservations'][0]['Instances'][0]['State']['Name']

    if state == 'stopped':
        ec2.start_instances(InstanceIds=[instance_id])
        print(f"AI EC2 {instance_id} Start 요청 완료")
    elif state in ('terminated', 'shutting-down'):
        print(f"[WARN] AI EC2 {instance_id} 상태={state}. Spot 중단으로 인스턴스가 소실된 것으로 보입니다. terraform apply로 재생성 필요.")
    else:
        print(f"AI EC2 {instance_id} 현재 상태: {state} — Start 불필요")

    failures = []
    for record in event.get('Records', []):
        failures.append({'itemIdentifier': record['messageId']})
        receipt_handle = record.get('receiptHandle')
        if receipt_handle:
            sqs.change_message_visibility(
                QueueUrl=queue_url,
                ReceiptHandle=receipt_handle,
                VisibilityTimeout=retry_visibility,
            )

    if failures:
        print(f"AI Worker가 처리할 SQS 메시지 {len(failures)}개를 큐에 유지")

    return {'batchItemFailures': failures}
PYTHON
    filename = "lambda_function.py"
  }
}

resource "aws_iam_role" "lambda_ai_starter" {
  name = "${var.project}-lambda-ai-starter-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "lambda_ai_starter" {
  name = "${var.project}-lambda-ai-starter-policy"
  role = aws_iam_role.lambda_ai_starter.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "EC2Start"
        Effect   = "Allow"
        Action   = ["ec2:StartInstances", "ec2:DescribeInstances"]
        Resource = "*"
      },
      {
        Sid    = "SQSRead"
        Effect = "Allow"
        Action = [
          "sqs:ReceiveMessage",
          "sqs:DeleteMessage",
          "sqs:ChangeMessageVisibility",
          "sqs:GetQueueAttributes",
        ]
        Resource = aws_sqs_queue.ai.arn
      },
      {
        Sid      = "CWLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "*"
      },
    ]
  })
}

resource "aws_lambda_function" "ai_starter" {
  function_name    = "${var.project}-ai-starter"
  role             = aws_iam_role.lambda_ai_starter.arn
  filename         = data.archive_file.lambda_ai_starter.output_path
  source_code_hash = data.archive_file.lambda_ai_starter.output_base64sha256
  handler          = "lambda_function.handler"
  runtime          = "python3.12"
  timeout          = 30

  environment {
    variables = {
      AI_INSTANCE_ID                    = aws_instance.ai.id
      AI_QUEUE_URL                      = aws_sqs_queue.ai.url
      AI_QUEUE_RETRY_VISIBILITY_SECONDS = "180"
    }
  }

  tags = { Name = "${var.project}-ai-starter" }
}

# SQS → Lambda 트리거 (ai-queue에 메시지 도착 시 Lambda 실행)
resource "aws_lambda_event_source_mapping" "ai_starter" {
  event_source_arn = aws_sqs_queue.ai.arn
  function_name    = aws_lambda_function.ai_starter.arn

  # 메시지 1개만 읽어도 즉시 Lambda 트리거
  batch_size                         = 1
  maximum_batching_window_in_seconds = 0

  # Lambda는 EC2 Start만 하고 batchItemFailures를 반환해 메시지를 큐에 유지
  # AI EC2 SQS Worker가 실제 처리 후 메시지 삭제
  function_response_types = ["ReportBatchItemFailures"]
}

# ── AI 설정 스크립트 자동 배포 (null_resource + SSM) ──────────────────────
# ai_userdata.sh.tpl이 변경될 때마다 terraform apply 시 EC2에 자동 재실행
# 동작: 렌더링된 스크립트를 S3에 업로드 → SSM send-command로 EC2에서 실행

locals {
  ai_setup_script = replace(
    templatefile("${path.module}/ai_userdata.sh.tpl", {
      aws_region                  = var.aws_region
      ecr_registry                = "${data.aws_caller_identity.current.account_id}.dkr.ecr.${var.aws_region}.amazonaws.com"
      redis_host                  = var.ext_ec2_eip
      sqs_ai_url                  = aws_sqs_queue.ai.url
      sqs_result_url              = aws_sqs_queue.result.url
      ai_image_url                = "${aws_ecr_repository.main["ai"].repository_url}:latest"
      ai_models_volume_id         = aws_ebs_volume.ai_models.id
      ai_models_volume_id_no_dash = replace(aws_ebs_volume.ai_models.id, "-", "")
    }),
    "\r\n", "\n"
  )
}

resource "aws_s3_object" "ai_setup_script" {
  bucket  = aws_s3_bucket.artifacts.id
  key     = "scripts/ai-setup.sh"
  content = local.ai_setup_script
  etag    = md5(local.ai_setup_script)
}

resource "null_resource" "ai_setup" {
  triggers = {
    script_etag = aws_s3_object.ai_setup_script.etag
    instance_id = aws_instance.ai.id
  }

  provisioner "local-exec" {
    command = <<-EOT
      set -e
      INSTANCE_ID="${aws_instance.ai.id}"
      REGION="${var.aws_region}"
      PROFILE="${var.aws_profile}"
      S3_URI="s3://${aws_s3_bucket.artifacts.id}/${aws_s3_object.ai_setup_script.key}"

      echo "[ai_setup] SSM Agent 준비 대기 중 (최대 5분)..."
      for i in $(seq 1 30); do
        STATUS=$(aws ssm describe-instance-information \
          --filters "Key=InstanceIds,Values=$INSTANCE_ID" \
          --region "$REGION" --profile "$PROFILE" \
          --query "InstanceInformationList[0].PingStatus" \
          --output text 2>/dev/null || echo "None")
        [ "$STATUS" = "Online" ] && echo "[ai_setup] SSM Online" && break
        echo "[ai_setup] [$i/30] 대기 중 (status=$STATUS)..."
        sleep 10
      done

      COMMAND_ID=$(aws ssm send-command \
        --instance-ids "$INSTANCE_ID" \
        --document-name "AWS-RunShellScript" \
        --parameters "commands=[\"aws s3 cp $S3_URI /tmp/ai-setup.sh --region $REGION && chmod +x /tmp/ai-setup.sh && bash /tmp/ai-setup.sh; EXIT=\\$?; echo '=== ai-startup.log ==='; tail -200 /var/log/ai-startup.log 2>/dev/null || true; exit \\$EXIT\"]" \
        --timeout-seconds 3600 \
        --region "$REGION" --profile "$PROFILE" \
        --query "Command.CommandId" --output text)

      echo "[ai_setup] SSM Command 실행됨: $COMMAND_ID"
      echo "[ai_setup] 로그 확인: aws ssm get-command-invocation --command-id $COMMAND_ID --instance-id $INSTANCE_ID --region $REGION --profile $PROFILE"
    EOT

    interpreter = ["bash", "-c"]
  }

  depends_on = [
    aws_s3_object.ai_setup_script,
    aws_volume_attachment.ai_models,
  ]
}
