# ──────────────────────────────────────────────────────────────────────────
# SQS 큐 3개
#
# analyze-queue : 웹 분석 작업 (Playwright가 소비)
# execute-queue : QA 실행 작업 (Playwright가 소비)
# dlq           : 5회 이상 실패한 메시지 보관 (수동 재처리용)
# ──────────────────────────────────────────────────────────────────────────

# DLQ (Dead Letter Queue): 재처리 실패 메시지 보관
resource "aws_sqs_queue" "dlq" {
  name = "${var.project}-dlq"

  # 14일 보관 (충분한 시간 확보)
  message_retention_seconds = 1209600

  tags = { Name = "${var.project}-dlq" }
}

# 분석 작업 큐
resource "aws_sqs_queue" "analyze" {
  name = "${var.project}-analyze-queue"

  # Visibility Timeout: Worker가 메시지를 받아 처리하는 동안 다른 Worker가
  # 같은 메시지를 못 가져가는 시간 (최장 작업 시간 + 여유)
  # 분석 작업 최대 10분으로 가정
  visibility_timeout_seconds = 600

  # 메시지 보관 기간 24시간
  message_retention_seconds = 86400

  # 5회 이상 실패 시 DLQ로 이동
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = 5
  })

  tags = { Name = "${var.project}-analyze-queue" }
}

# 실행 작업 큐 (분석보다 오래 걸릴 수 있음)
resource "aws_sqs_queue" "execute" {
  name = "${var.project}-execute-queue"

  # 실행 최대 20분으로 가정
  visibility_timeout_seconds = 1200
  message_retention_seconds  = 86400

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = 5
  })

  tags = { Name = "${var.project}-execute-queue" }
}

# DLQ가 analyze/execute 큐로부터만 메시지를 받도록 제한
resource "aws_sqs_queue_redrive_allow_policy" "dlq" {
  queue_url = aws_sqs_queue.dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns = [
      aws_sqs_queue.analyze.arn,
      aws_sqs_queue.execute.arn,
    ]
  })
}
