# ──────────────────────────────────────────────────────────────────────────
# CloudWatch: 로그 그룹, 알람, SNS
#
# 로그 그룹:
#   /autoqa/ec2/nginx    ← 외부 EC2 Nginx (CloudWatch Agent가 전송)
#   /autoqa/ec2/backend  ← 외부 EC2 Backend 컨테이너
#   /autoqa/ec2/jenkins  ← 외부 EC2 Jenkins
#   /autoqa/ec2/system   ← 외부 EC2 시스템 로그
#   /autoqa/ecs/worker   ← Playwright Worker (ecs.tf에서 정의)
#   /autoqa/ecs/ai-worker ← AI GPU Worker (ECS EC2 capacity provider)
#
# 알람:
#   - SQS 적체, DLQ 메시지, ECS CPU, RDS 메모리
#   - Worker Scale Out/In 트리거 (→ AppAutoScaling)
# ──────────────────────────────────────────────────────────────────────────

# ── 로그 그룹 (외부 EC2 CloudWatch Agent가 전송하는 대상) ─────────────────
resource "aws_cloudwatch_log_group" "ec2_nginx" {
  name              = "/autoqa/ec2/nginx"
  retention_in_days = 7
  tags              = { Name = "${var.project}-ec2-nginx-logs" }
}

resource "aws_cloudwatch_log_group" "ec2_backend" {
  name              = "/autoqa/ec2/backend"
  retention_in_days = 7
  tags              = { Name = "${var.project}-ec2-backend-logs" }
}

resource "aws_cloudwatch_log_group" "ec2_jenkins" {
  name              = "/autoqa/ec2/jenkins"
  retention_in_days = 7
  tags              = { Name = "${var.project}-ec2-jenkins-logs" }
}

resource "aws_cloudwatch_log_group" "ec2_system" {
  name              = "/autoqa/ec2/system"
  retention_in_days = 7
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
  threshold           = 900 # 15분 (초 단위)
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
  threshold           = 134217728 # 128MB (bytes)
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
  evaluation_periods  = 10 # 1분 × 10 = 10분간 0인 상태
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

# ── AI GPU Worker 콜드스타트 알람 (SQS → ECS Service 0/1) ───────────────
resource "aws_cloudwatch_metric_alarm" "ai_gpu_worker_scale_out" {
  alarm_name          = "${var.project}-ai-gpu-worker-scale-out"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ApproximateNumberOfMessagesVisible"
  namespace           = "AWS/SQS"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  alarm_description   = "AI SQS 큐에 메시지가 있으면 GPU Worker service desiredCount를 1로 올림"
  alarm_actions       = [aws_appautoscaling_policy.ai_gpu_worker_scale_out.arn]
  dimensions          = { QueueName = aws_sqs_queue.ai.name }
  treat_missing_data  = "notBreaching"
}

resource "aws_cloudwatch_metric_alarm" "ai_gpu_worker_scale_in" {
  alarm_name          = "${var.project}-ai-gpu-worker-scale-in"
  comparison_operator = "LessThanOrEqualToThreshold"
  evaluation_periods  = 5
  threshold           = 0
  alarm_description   = "AI SQS 큐가 5분간 비어 있고 in-flight도 없으면 GPU Worker service desiredCount를 0으로 내림"
  alarm_actions       = [aws_appautoscaling_policy.ai_gpu_worker_scale_in.arn]
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "total"
    expression  = "FILL(m1, 0) + FILL(m2, 0)"
    label       = "AIQueueVisiblePlusInFlight"
    return_data = true
  }
  metric_query {
    id = "m1"
    metric {
      metric_name = "ApproximateNumberOfMessagesVisible"
      namespace   = "AWS/SQS"
      period      = 60
      stat        = "Sum"
      dimensions  = { QueueName = aws_sqs_queue.ai.name }
    }
  }
  metric_query {
    id = "m2"
    metric {
      metric_name = "ApproximateNumberOfMessagesNotVisible"
      namespace   = "AWS/SQS"
      period      = 60
      stat        = "Sum"
      dimensions  = { QueueName = aws_sqs_queue.ai.name }
    }
  }
}

# ── 운영 디버그 대시보드 ─────────────────────────────────────────────────
# 서버 환경에서 장애 원인 추적 시 한 화면에서 서비스 상태와 로그를 확인한다.
resource "aws_cloudwatch_dashboard" "server_debug" {
  dashboard_name = "${var.project}-server-debug"

  dashboard_body = jsonencode({
    widgets = [
      {
        type   = "text"
        x      = 0
        y      = 0
        width  = 18
        height = 3
        properties = {
          markdown = <<-MD
          # AutoQA Server Debug Dashboard

          운영 디버그 순서: SQS 적체 확인 → ECS Worker 상태 확인 → Worker/Backend/AI 로그 확인 → RDS/NAT/EC2 호스트 지표 확인.
          SQS 수동 검증 시 `jobId`, `reportId`, `traceId`로 `/autoqa/ecs/worker`, `/autoqa/ecs/ai-worker`, `/autoqa/ec2/backend` 로그를 먼저 검색한다.
          MD
        }
      },
      {
        type   = "alarm"
        x      = 18
        y      = 0
        width  = 6
        height = 3
        properties = {
          title = "Operational Alarms"
          alarms = [
            aws_cloudwatch_metric_alarm.sqs_analyze_age.arn,
            aws_cloudwatch_metric_alarm.dlq_messages.arn,
            aws_cloudwatch_metric_alarm.worker_cpu_high.arn,
            aws_cloudwatch_metric_alarm.rds_low_memory.arn,
            aws_cloudwatch_metric_alarm.worker_scale_out.arn,
            aws_cloudwatch_metric_alarm.worker_scale_in.arn,
            aws_cloudwatch_metric_alarm.ai_gpu_worker_scale_out.arn,
            aws_cloudwatch_metric_alarm.ai_gpu_worker_scale_in.arn,
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 3
        width  = 12
        height = 6
        properties = {
          title   = "SQS Backlog by Queue"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Sum"
          metrics = [
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.analyze.name, { label = "analyze visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesNotVisible", "QueueName", aws_sqs_queue.analyze.name, { label = "analyze in-flight" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.execute.name, { label = "execute visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesNotVisible", "QueueName", aws_sqs_queue.execute.name, { label = "execute in-flight" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.ai.name, { label = "ai visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.page_analysis_result.name, { label = "page result visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.scenario_result.name, { label = "scenario result visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.execute_result.name, { label = "execute result visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.dlq.name, { label = "dlq visible" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 3
        width  = 12
        height = 6
        properties = {
          title   = "SQS Oldest Message Age"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Maximum"
          metrics = [
            ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", aws_sqs_queue.analyze.name, { label = "analyze age sec" }],
            ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", aws_sqs_queue.execute.name, { label = "execute age sec" }],
            ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", aws_sqs_queue.ai.name, { label = "ai age sec" }],
            ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", aws_sqs_queue.page_analysis_result.name, { label = "page result age sec" }],
            ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", aws_sqs_queue.scenario_result.name, { label = "scenario result age sec" }],
            ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", aws_sqs_queue.execute_result.name, { label = "execute result age sec" }],
            ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", aws_sqs_queue.dlq.name, { label = "dlq age sec" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 9
        width  = 8
        height = 6
        properties = {
          title   = "ECS Worker Scale Trigger (SQS)"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Sum"
          metrics = [
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.analyze.name, { label = "analyze visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.execute.name, { label = "execute visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesNotVisible", "QueueName", aws_sqs_queue.analyze.name, { label = "analyze in-flight" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesNotVisible", "QueueName", aws_sqs_queue.execute.name, { label = "execute in-flight" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 8
        y      = 9
        width  = 8
        height = 6
        properties = {
          title   = "ECS Worker CPU / Memory"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Average"
          metrics = [
            ["AWS/ECS", "CPUUtilization", "ClusterName", aws_ecs_cluster.main.name, "ServiceName", aws_ecs_service.worker.name, { label = "cpu %" }],
            ["AWS/ECS", "MemoryUtilization", "ClusterName", aws_ecs_cluster.main.name, "ServiceName", aws_ecs_service.worker.name, { label = "memory %" }],
          ]
          yAxis = { left = { min = 0, max = 100 } }
        }
      },
      {
        type   = "metric"
        x      = 16
        y      = 9
        width  = 8
        height = 6
        properties = {
          title   = "RDS PostgreSQL"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Average"
          metrics = [
            ["AWS/RDS", "CPUUtilization", "DBInstanceIdentifier", aws_db_instance.main.identifier, { label = "cpu %" }],
            ["AWS/RDS", "DatabaseConnections", "DBInstanceIdentifier", aws_db_instance.main.identifier, { label = "connections", yAxis = "right" }],
            ["AWS/RDS", "FreeableMemory", "DBInstanceIdentifier", aws_db_instance.main.identifier, { label = "free memory bytes", yAxis = "right" }],
            ["AWS/RDS", "FreeStorageSpace", "DBInstanceIdentifier", aws_db_instance.main.identifier, { label = "free storage bytes", yAxis = "right" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 15
        width  = 8
        height = 6
        properties = {
          title   = "AI GPU ASG Instance Count"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Average"
          metrics = [
            ["AWS/AutoScaling", "GroupDesiredCapacity", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { label = "desired instances" }],
            ["AWS/AutoScaling", "GroupInServiceInstances", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { label = "in-service instances" }],
            ["AWS/AutoScaling", "GroupPendingInstances", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { label = "pending instances" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 8
        y      = 15
        width  = 8
        height = 6
        properties = {
          title   = "AI Queue Cold Start"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Sum"
          metrics = [
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.ai.name, { label = "ai queue visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesNotVisible", "QueueName", aws_sqs_queue.ai.name, { label = "ai queue in-flight" }],
            ["AWS/ECS", "CPUUtilization", "ClusterName", aws_ecs_cluster.ai_gpu.name, "ServiceName", aws_ecs_service.ai_gpu_worker.name, { label = "ai cpu %", yAxis = "right" }],
            ["AWS/ECS", "MemoryUtilization", "ClusterName", aws_ecs_cluster.ai_gpu.name, "ServiceName", aws_ecs_service.ai_gpu_worker.name, { label = "ai memory %", yAxis = "right" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 16
        y      = 15
        width  = 8
        height = 6
        properties = {
          title   = "NAT Gateway Traffic / Errors"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Sum"
          metrics = [
            ["AWS/NATGateway", "BytesInFromSource", "NatGatewayId", aws_nat_gateway.main.id, { label = "bytes in from source" }],
            ["AWS/NATGateway", "BytesOutToDestination", "NatGatewayId", aws_nat_gateway.main.id, { label = "bytes out to internet" }],
            ["AWS/NATGateway", "PacketsDropCount", "NatGatewayId", aws_nat_gateway.main.id, { label = "dropped packets", yAxis = "right" }],
            ["AWS/NATGateway", "ErrorPortAllocation", "NatGatewayId", aws_nat_gateway.main.id, { label = "port allocation errors", yAxis = "right" }],
          ]
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 21
        width  = 12
        height = 6
        properties = {
          title   = "External EC2 Host Metrics from CloudWatch Agent"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Average"
          metrics = [
            [{ expression = "SEARCH('{AutoQA/EC2,InstanceId} MetricName=\"mem_used_percent\"', 'Average', 60)", id = "ec2mem", label = "mem_used_percent" }],
            [{ expression = "SEARCH('{AutoQA/EC2,InstanceId} MetricName=\"cpu_usage_user\"', 'Average', 60)", id = "ec2cpu", label = "cpu_usage_user" }],
            [{ expression = "SEARCH('{AutoQA/EC2,InstanceId} MetricName=\"used_percent\"', 'Average', 60)", id = "ec2disk", label = "disk_used_percent" }],
          ]
          yAxis = { left = { min = 0, max = 100 } }
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 21
        width  = 12
        height = 6
        properties = {
          title   = "Result Queues and DLQ"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Sum"
          metrics = [
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.page_analysis_result.name, { label = "page result visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesNotVisible", "QueueName", aws_sqs_queue.page_analysis_result.name, { label = "page result in-flight" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.scenario_result.name, { label = "scenario result visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesNotVisible", "QueueName", aws_sqs_queue.scenario_result.name, { label = "scenario result in-flight" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.execute_result.name, { label = "execute result visible" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesNotVisible", "QueueName", aws_sqs_queue.execute_result.name, { label = "execute result in-flight" }],
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.dlq.name, { label = "dlq visible", yAxis = "right" }],
          ]
        }
      },
      {
        type   = "log"
        x      = 0
        y      = 27
        width  = 12
        height = 6
        properties = {
          title  = "Playwright Worker Errors / Job Events"
          region = var.aws_region
          view   = "table"
          query  = "SOURCE '${aws_cloudwatch_log_group.worker.name}' | fields @timestamp, @message\n| filter @message like /ERROR|Error|error|FAILED|failed|Exception|PAGE_ANALYSIS|QA_EXECUTE|jobId|traceId/\n| sort @timestamp desc\n| limit 80"
        }
      },
      {
        type   = "log"
        x      = 12
        y      = 27
        width  = 12
        height = 6
        properties = {
          title  = "Backend Container Errors / Pipeline Events"
          region = var.aws_region
          view   = "table"
          query  = "SOURCE '${aws_cloudwatch_log_group.ec2_backend.name}' | fields @timestamp, @logStream, @message\n| filter @logStream like /backend/\n| filter @message like /ERROR|Error|error|WARN|Exception|PAGE_ANALYSIS|SCENARIO_GENERATE|QA_EXECUTE|SQS|Redis|reportId|jobId/\n| sort @timestamp desc\n| limit 80"
        }
      },
      {
        type   = "log"
        x      = 0
        y      = 33
        width  = 12
        height = 6
        properties = {
          title  = "Nginx 4xx / 5xx"
          region = var.aws_region
          view   = "table"
          query  = "SOURCE '${aws_cloudwatch_log_group.ec2_nginx.name}' | fields @timestamp, @message\n| filter @message like / 4\\d\\d / or @message like / 5\\d\\d /\n| sort @timestamp desc\n| limit 80"
        }
      },
      {
        type   = "log"
        x      = 12
        y      = 33
        width  = 12
        height = 6
        properties = {
          title  = "External EC2 System Errors"
          region = var.aws_region
          view   = "table"
          query  = "SOURCE '${aws_cloudwatch_log_group.ec2_system.name}' | fields @timestamp, @message\n| filter @message like /error|ERROR|failed|FAILED|oom|Out of memory|docker|nginx|redis/\n| sort @timestamp desc\n| limit 80"
        }
      },
      {
        type   = "log"
        x      = 0
        y      = 39
        width  = 12
        height = 6
        properties = {
          title  = "AI Worker Logs"
          region = var.aws_region
          view   = "table"
          query  = "SOURCE '${aws_cloudwatch_log_group.ai_gpu_worker.name}' | fields @timestamp, @logStream, @message\n| filter @message like /AutoQA AI Worker|모델|SQS|job_id|Redis|S3|ERROR|Error|error|WARNING|RuntimeError|JSON|SCENARIO/\n| sort @timestamp desc\n| limit 120"
        }
      },
      {
        type   = "log"
        x      = 12
        y      = 39
        width  = 12
        height = 6
        properties = {
          title  = "AI GPU Worker Errors"
          region = var.aws_region
          view   = "table"
          query  = "SOURCE '${aws_cloudwatch_log_group.ai_gpu_worker.name}' | fields @timestamp, @logStream, @message\n| filter @message like /ERROR|Error|error|FAILED|failed|Exception|OOM|MODEL_LOAD_FAILED|S3_FETCH_FAILED|S3_UPLOAD_FAILED/\n| sort @timestamp desc\n| limit 80"
        }
      },
      # ── AI ECS 컨테이너 로그 + GPU 사용량 ───────────────────────────────
      {
        type   = "log"
        x      = 0
        y      = 45
        width  = 12
        height = 6
        properties = {
          title  = "AI Cold Start Timeline"
          region = var.aws_region
          view   = "table"
          query  = "SOURCE '${aws_cloudwatch_log_group.ai_gpu_worker.name}' | fields @timestamp, @logStream, @message\n| filter @message like /configuring ECS|model cache|AutoQA AI Worker|모델 로드|vLLM 모델 로드 완료|Loading safetensors|SQS receive|job_id|S3 GET|S3 업로드|Redis publish|ERROR|WARNING/\n| sort @timestamp desc\n| limit 120"
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 45
        width  = 12
        height = 6
        properties = {
          title   = "AI GPU Utilization %"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Maximum"
          metrics = [
            ["AutoQA/AIGpu", "nvidia_smi_utilization_gpu", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { label = "GPU core max %", yAxis = "left" }],
            ["AutoQA/AIGpu", "nvidia_smi_utilization_memory", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { label = "GPU memory controller max %", yAxis = "left" }],
          ]
          yAxis = {
            left = { min = 0, max = 100, label = "%" }
          }
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 51
        width  = 12
        height = 6
        properties = {
          title   = "AI GPU Memory"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Average"
          metrics = [
            ["AutoQA/AIGpu", "nvidia_smi_memory_used", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { id = "mem_used", label = "memory used MiB", visible = false }],
            ["AutoQA/AIGpu", "nvidia_smi_memory_total", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { id = "mem_total", label = "memory total MiB", visible = false }],
            [{ expression = "mem_used/1024", id = "mem_used_gib", label = "memory used GiB", yAxis = "left" }],
            [{ expression = "mem_total/1024", id = "mem_total_gib", label = "memory total GiB", yAxis = "left" }],
            [{ expression = "100*mem_used/mem_total", id = "mem_used_pct", label = "memory used %", yAxis = "right" }],
          ]
          yAxis = {
            left  = { min = 0, label = "GiB" }
            right = { min = 0, max = 100, label = "%" }
          }
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 51
        width  = 12
        height = 6
        properties = {
          title     = "AI GPU Current Snapshot"
          region    = var.aws_region
          view      = "singleValue"
          sparkline = true
          period    = 60
          stat      = "Maximum"
          metrics = [
            ["AutoQA/AIGpu", "nvidia_smi_utilization_gpu", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { id = "gpu_util", label = "GPU core %" }],
            ["AutoQA/AIGpu", "nvidia_smi_temperature_gpu", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { id = "gpu_temp", label = "temperature C" }],
            ["AutoQA/AIGpu", "nvidia_smi_memory_used", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { id = "mem_used_now", visible = false }],
            ["AutoQA/AIGpu", "nvidia_smi_memory_total", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { id = "mem_total_now", visible = false }],
            [{ expression = "mem_used_now/1024", id = "mem_used_now_gib", label = "memory used GiB" }],
            [{ expression = "100*mem_used_now/mem_total_now", id = "mem_used_now_pct", label = "memory used %" }],
          ]
        }
      },
      {
        type   = "log"
        x      = 0
        y      = 57
        width  = 24
        height = 6
        properties = {
          title  = "AI ECS Container Logs (All)"
          region = var.aws_region
          view   = "table"
          query  = "SOURCE '${aws_cloudwatch_log_group.ai_gpu_worker.name}' | fields @timestamp, @logStream, @message\n| sort @timestamp desc\n| limit 120"
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 63
        width  = 24
        height = 6
        properties = {
          title   = "AI GPU Temperature"
          region  = var.aws_region
          view    = "timeSeries"
          stacked = false
          period  = 60
          stat    = "Maximum"
          metrics = [
            ["AutoQA/AIGpu", "nvidia_smi_temperature_gpu", "AutoScalingGroupName", aws_autoscaling_group.ai_gpu.name, { label = "temperature C" }],
          ]
          yAxis = {
            left = { min = 0, label = "C" }
          }
        }
      },
    ]
  })
}
