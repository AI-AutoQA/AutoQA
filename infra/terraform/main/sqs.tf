# ──────────────────────────────────────────────────────────────────────────
# SQS 큐 5개
#
# analyze-queue : 웹 분석 작업 (Playwright Worker가 소비)
# execute-queue : QA 실행 작업 (Playwright Worker가 소비)
# ai-queue      : AI 추론 작업 (AI EC2 SQS Worker가 소비)
#                 AI EC2 Stopped 상태일 때 Backend가 여기에 투입
# result-queue  : 외부 Worker/AI가 완료·실패 결과를 Backend EC2에 전달
# dlq           : 3~5회 이상 실패한 메시지 보관 (수동 재처리용)
# ──────────────────────────────────────────────────────────────────────────

# DLQ (Dead Letter Queue): 재처리 실패 메시지 보관
resource "aws_sqs_queue" "dlq" {
  name = "${var.project}-dlq"

  # 14일 보관 (충분한 시간 확보)
  message_retention_seconds = 1209600

  tags = { Name = "${var.project}-dlq" }
}

# 분석 작업 큐 (Playwright Worker)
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

# 실행 작업 큐 (Playwright Worker)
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

# AI 추론 작업 큐
# Backend가 AI EC2 Stopped 상태일 때 job을 여기에 투입
# AI EC2가 Start되면 이 큐를 폴링하여 처리
# Lambda가 이 큐에 메시지가 쌓이면 AI EC2를 자동 Start
resource "aws_sqs_queue" "ai" {
  name = "${var.project}-ai-queue"

  # AI 추론 최대 10분 + 여유
  visibility_timeout_seconds = 720
  message_retention_seconds  = 86400

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    # ai-starter Lambda도 같은 메시지를 받아 EC2를 깨우므로, 실제 Worker가
    # 처리하기 전에 DLQ로 이동하지 않도록 여유를 둔다.
    maxReceiveCount = 20
  })

  # DLQ RedriveAllowPolicy가 먼저 업데이트된 후 생성되어야 함
  depends_on = [aws_sqs_queue_redrive_allow_policy.dlq]

  tags = { Name = "${var.project}-ai-queue" }
}

# 결과 이벤트 큐
# Playwright Worker / AI EC2가 각 단계 완료·실패 이벤트를 발행하고,
# 외부 EC2 Backend가 consume하여 Redis/STOMP 및 오케스트레이션으로 반영한다.
resource "aws_sqs_queue" "result" {
  name = "${var.project}-result-queue"

  visibility_timeout_seconds = 300
  message_retention_seconds  = 86400

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = 5
  })

  depends_on = [aws_sqs_queue_redrive_allow_policy.dlq]

  tags = { Name = "${var.project}-result-queue" }
}

# DLQ가 모든 큐로부터 메시지를 받을 수 있도록 허용
resource "aws_sqs_queue_redrive_allow_policy" "dlq" {
  queue_url = aws_sqs_queue.dlq.id

  redrive_allow_policy = jsonencode({
    redrivePermission = "allowAll"
  })
}
