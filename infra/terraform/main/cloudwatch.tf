# ──────────────────────────────────────────────────────────────────────────
# CloudWatch: 로그 그룹, 알람, SNS
#
# 로그 그룹:
#   /autoqa/ec2/nginx    ← 외부 EC2 Nginx (CloudWatch Agent가 전송)
#   /autoqa/ec2/backend  ← 외부 EC2 Backend 컨테이너
#   /autoqa/ec2/jenkins  ← 외부 EC2 Jenkins
#   /autoqa/ec2/system   ← 외부 EC2 시스템 로그
#   /autoqa/ecs/worker   ← Playwright Worker (ecs.tf에서 정의)
#
# 알람:
#   - SQS 적체, DLQ 메시지, ECS CPU, RDS 메모리
#   - Worker Scale Out/In 트리거 (→ AppAutoScaling)
# ──────────────────────────────────────────────────────────────────────────

# ── 로그 그룹 (외부 EC2 CloudWatch Agent가 전송하는 대상) ─────────────────
resource "aws_cloudwatch_log_group" "ec2_nginx" {
  name              = "/autoqa/ec2/nginx"
  retention_in_days = 30
  tags              = { Name = "${var.project}-ec2-nginx-logs" }
}

resource "aws_cloudwatch_log_group" "ec2_backend" {
  name              = "/autoqa/ec2/backend"
  retention_in_days = 30
  tags              = { Name = "${var.project}-ec2-backend-logs" }
}

resource "aws_cloudwatch_log_group" "ec2_jenkins" {
  name              = "/autoqa/ec2/jenkins"
  retention_in_days = 30
  tags              = { Name = "${var.project}-ec2-jenkins-logs" }
}

resource "aws_cloudwatch_log_group" "ec2_system" {
  name              = "/autoqa/ec2/system"
  retention_in_days = 14
  tags              = { Name = "${var.project}-ec2-system-logs" }
}

# ── SNS Topic: 알람 수신 ──────────────────────────────────────────────────
resource "aws_sns_topic" "alerts" {
  name = "${var.project}-alerts"
  tags = { Name = "${var.project}-alerts" }
}

# 이메일 구독 (alert_email 변수가 비어있으면 생성하지 않음)
resource "aws_sns_topic_subscription" "email" {
  count     = var.alert_email != "" ? 1 : 0
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# ── CloudWatch Alarms ─────────────────────────────────────────────────────

# 1. SQS 분석 큐: 오래된 메시지 (15분 초과 = Worker가 안 돌고 있을 가능성)
resource "aws_cloudwatch_metric_alarm" "sqs_analyze_age" {
  alarm_name          = "${var.project}-sqs-analyze-old-message"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ApproximateAgeOfOldestMessage"
  namespace           = "AWS/SQS"
  period              = 300
  statistic           = "Maximum"
  threshold           = 900  # 15분 (초 단위)
  alarm_description   = "[AutoQA] 분석 큐에 15분 이상 처리 안된 메시지 존재"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  dimensions          = { QueueName = aws_sqs_queue.analyze.name }
  treat_missing_data  = "notBreaching"
}

# 2. DLQ: 메시지 1개 이상 = 처리 실패 발생
resource "aws_cloudwatch_metric_alarm" "dlq_messages" {
  alarm_name          = "${var.project}-dlq-messages"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ApproximateNumberOfMessagesVisible"
  namespace           = "AWS/SQS"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  alarm_description   = "[AutoQA] DLQ에 실패 메시지 발생 - 수동 확인 필요"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  dimensions          = { QueueName = aws_sqs_queue.dlq.name }
  treat_missing_data  = "notBreaching"
}

# 3. ECS Worker CPU 과부하
resource "aws_cloudwatch_metric_alarm" "worker_cpu_high" {
  alarm_name          = "${var.project}-worker-cpu-high"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "CPUUtilization"
  namespace           = "AWS/ECS"
  period              = 300
  statistic           = "Average"
  threshold           = 80
  alarm_description   = "[AutoQA] Worker ECS CPU 80% 초과 (5분 지속)"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  dimensions = {
    ClusterName = aws_ecs_cluster.main.name
    ServiceName = aws_ecs_service.worker.name
  }
  treat_missing_data = "notBreaching"
}

# 4. RDS 메모리 부족
resource "aws_cloudwatch_metric_alarm" "rds_low_memory" {
  alarm_name          = "${var.project}-rds-low-memory"
  comparison_operator = "LessThanThreshold"
  evaluation_periods  = 2
  metric_name         = "FreeableMemory"
  namespace           = "AWS/RDS"
  period              = 300
  statistic           = "Average"
  threshold           = 134217728  # 128MB (bytes)
  alarm_description   = "[AutoQA] RDS FreeableMemory 128MB 이하"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  dimensions          = { DBInstanceIdentifier = aws_db_instance.main.identifier }
  treat_missing_data  = "notBreaching"
}

# ── Scale Out 알람 (SQS → Worker 확장 트리거) ─────────────────────────────
# analyze + execute 큐 합산 메시지 수를 모니터링 (Metric Math 사용)
resource "aws_cloudwatch_metric_alarm" "worker_scale_out" {
  alarm_name          = "${var.project}-worker-scale-out"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  threshold           = 0
  alarm_description   = "SQS 큐에 메시지가 있으면 Worker 스케일아웃"
  alarm_actions       = [aws_appautoscaling_policy.worker_scale_out.arn]
  treat_missing_data  = "notBreaching"

  # Metric Math: analyze + execute 큐 합산
  metric_query {
    id          = "total"
    expression  = "m1 + m2"
    label       = "TotalQueueMessages"
    return_data = true
  }
  metric_query {
    id = "m1"
    metric {
      metric_name = "ApproximateNumberOfMessagesVisible"
      namespace   = "AWS/SQS"
      period      = 60
      stat        = "Sum"
      dimensions  = { QueueName = aws_sqs_queue.analyze.name }
    }
  }
  metric_query {
    id = "m2"
    metric {
      metric_name = "ApproximateNumberOfMessagesVisible"
      namespace   = "AWS/SQS"
      period      = 60
      stat        = "Sum"
      dimensions  = { QueueName = aws_sqs_queue.execute.name }
    }
  }
}

# ── Scale In 알람 (큐가 10분 비어있으면 Worker 0으로 축소) ───────────────
resource "aws_cloudwatch_metric_alarm" "worker_scale_in" {
  alarm_name          = "${var.project}-worker-scale-in"
  comparison_operator = "LessThanOrEqualToThreshold"
  evaluation_periods  = 10   # 1분 × 10 = 10분간 0인 상태
  threshold           = 0
  alarm_description   = "SQS 큐가 10분간 비어있으면 Worker 0으로 축소"
  alarm_actions       = [aws_appautoscaling_policy.worker_scale_in.arn]
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "total"
    expression  = "m1 + m2"
    label       = "TotalQueueMessages"
    return_data = true
  }
  metric_query {
    id = "m1"
    metric {
      metric_name = "ApproximateNumberOfMessagesVisible"
      namespace   = "AWS/SQS"
      period      = 60
      stat        = "Sum"
      dimensions  = { QueueName = aws_sqs_queue.analyze.name }
    }
  }
  metric_query {
    id = "m2"
    metric {
      metric_name = "ApproximateNumberOfMessagesVisible"
      namespace   = "AWS/SQS"
      period      = 60
      stat        = "Sum"
      dimensions  = { QueueName = aws_sqs_queue.execute.name }
    }
  }
}
