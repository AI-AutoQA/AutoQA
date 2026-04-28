#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────────────
# AutoQA LocalStack 초기화 스크립트
#
# LocalStack 컨테이너가 ready 상태가 되면 자동으로 실행된다.
# 생성 리소스:
#   SQS  qa-analysis-queue  — 페이지/요소 분석 요청 큐 (백엔드 → Playwright)
#   SQS  qa-execute-queue   — QA 실행 큐 (백엔드 → Playwright)
#   SQS  qa-ai-queue        — 시나리오 생성 큐 (백엔드 → AI)
#   SQS  qa-result-queue    — 완료/실패 결과 큐 (Worker/AI → 백엔드)
#   SNS  qa-complete-topic  — 완료 이벤트 토픽 (워커 → 알림)
#   SNS 구독: qa-execute-queue 가 qa-complete-topic 을 구독
# ──────────────────────────────────────────────────────────────────────────────

set -e

REGION="${DEFAULT_REGION:-ap-northeast-2}"
ENDPOINT="http://localhost:4566"
ACCOUNT_ID="000000000000"

echo ">>> [AutoQA] LocalStack 초기화 시작 (region: $REGION)"

# ── SQS 큐 생성 ──────────────────────────────────────────────────────────────

echo ">>> SQS 큐 생성: qa-analysis-queue"
awslocal sqs create-queue \
  --queue-name qa-analysis-queue \
  --region "$REGION"

echo ">>> SQS 큐 생성: qa-execute-queue"
awslocal sqs create-queue \
  --queue-name qa-execute-queue \
  --region "$REGION"

echo ">>> SQS 큐 생성: qa-ai-queue"
awslocal sqs create-queue \
  --queue-name qa-ai-queue \
  --region "$REGION"

echo ">>> SQS 큐 생성: qa-result-queue"
awslocal sqs create-queue \
  --queue-name qa-result-queue \
  --region "$REGION"

# ── SNS 토픽 생성 ─────────────────────────────────────────────────────────────

echo ">>> SNS 토픽 생성: qa-complete-topic"
TOPIC_ARN=$(awslocal sns create-topic \
  --name qa-complete-topic \
  --region "$REGION" \
  --query TopicArn \
  --output text)

echo ">>> qa-complete-topic ARN: $TOPIC_ARN"

# ── SNS → SQS 구독 ────────────────────────────────────────────────────────────
# 완료 이벤트를 qa-execute-queue 로 전달한다.

EXECUTE_QUEUE_ARN="arn:aws:sqs:${REGION}:${ACCOUNT_ID}:qa-execute-queue"

echo ">>> SNS 구독: qa-complete-topic → qa-execute-queue"
awslocal sns subscribe \
  --topic-arn "$TOPIC_ARN" \
  --protocol sqs \
  --notification-endpoint "$EXECUTE_QUEUE_ARN" \
  --region "$REGION"

# ── 생성 결과 확인 ─────────────────────────────────────────────────────────────

echo ""
echo ">>> [AutoQA] 생성된 SQS 큐 목록:"
awslocal sqs list-queues --region "$REGION"

echo ""
echo ">>> [AutoQA] 생성된 SNS 토픽 목록:"
awslocal sns list-topics --region "$REGION"

echo ""
echo ">>> [AutoQA] LocalStack 초기화 완료."
