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

# ── DLQ 먼저 생성 ─────────────────────────────────────────────────────────────
DLQ_NAMES=(
  "qa-page-analysis-dlq"
  "qa-page-analysis-result-dlq"
  "qa-scenario-generate-dlq"
  "qa-scenario-generate-result-dlq"
  "qa-execute-dlq"
  "qa-execute-result-dlq"
)

for DLQ in "${DLQ_NAMES[@]}"; do
  echo ">>> DLQ 생성: $DLQ"
  awslocal sqs create-queue --queue-name "$DLQ" --region "$REGION" >/dev/null
done

# ── work / result 큐 생성 (DLQ redrive 정책 포함) ─────────────────────────────
create_queue_with_dlq() {
  local QUEUE_NAME="$1"
  local DLQ_NAME="$2"
  local VISIBILITY="$3"

echo ">>> SQS 큐 생성: qa-ai-queue"
awslocal sqs create-queue \
  --queue-name qa-ai-queue \
  --region "$REGION"

echo ">>> SQS 큐 생성: qa-result-queue"
awslocal sqs create-queue \
  --queue-name qa-result-queue \
  --region "$REGION"

# ── SNS 토픽 생성 ─────────────────────────────────────────────────────────────

  local REDRIVE="{\"deadLetterTargetArn\":\"${DLQ_ARN}\",\"maxReceiveCount\":\"3\"}"

  echo ">>> 큐 생성: $QUEUE_NAME (DLQ=$DLQ_NAME, visibility=${VISIBILITY}s)"
  awslocal sqs create-queue \
    --queue-name "$QUEUE_NAME" \
    --attributes "{\"VisibilityTimeout\":\"${VISIBILITY}\",\"RedrivePolicy\":\"$(echo "$REDRIVE" | sed 's/"/\\"/g')\"}" \
    --region "$REGION" >/dev/null
}

# Work queues
create_queue_with_dlq qa-page-analysis-queue       qa-page-analysis-dlq       600
create_queue_with_dlq qa-scenario-generate-queue   qa-scenario-generate-dlq   600
create_queue_with_dlq qa-execute-queue             qa-execute-dlq             600

# Result queues
create_queue_with_dlq qa-page-analysis-result-queue       qa-page-analysis-result-dlq       60
create_queue_with_dlq qa-scenario-generate-result-queue   qa-scenario-generate-result-dlq   60
create_queue_with_dlq qa-execute-result-queue             qa-execute-result-dlq             60

# ── SNS 토픽 (완료 알림용) ─────────────────────────────────────────────────
echo ">>> SNS 토픽 생성: qa-complete-topic"
TOPIC_ARN=$(awslocal sns create-topic \
  --name qa-complete-topic \
  --region "$REGION" \
  --query TopicArn \
  --output text)
echo ">>> qa-complete-topic ARN: $TOPIC_ARN"

# ── SNS → SQS 구독 (필요 시 주석 해제) ──────────────────────────────────────
# 옛 구조에서는 qa-execute-queue 가 작업 + 완료 알림을 함께 받았으나,
# 새 3단계 구조에서는 작업 큐 / 결과 큐가 분리되어 SNS 메시지를 작업 큐에
# 흘려보내면 Worker 가 작업 메시지로 오인할 수 있어 기본 비활성화한다.
#
# 운영에서 이메일/Slack 알림용으로 사용하려면 Terraform 에서 별도 구독 설정.
# LocalStack 에서 SNS 발행 검증이 필요하면 아래 주석을 풀고 디버그용 큐를 생성한다.
#
# echo ">>> SNS 구독 (디버그): qa-complete-topic → qa-notification-debug-queue"
# awslocal sqs create-queue --queue-name qa-notification-debug-queue --region "$REGION" >/dev/null
# DEBUG_QUEUE_ARN="arn:aws:sqs:${REGION}:${ACCOUNT_ID}:qa-notification-debug-queue"
# awslocal sns subscribe \
#   --topic-arn "$TOPIC_ARN" \
#   --protocol sqs \
#   --notification-endpoint "$DEBUG_QUEUE_ARN" \
#   --region "$REGION" >/dev/null

# ── 결과 확인 ─────────────────────────────────────────────────────────────────
echo ""
echo ">>> [AutoQA] 생성된 SQS 큐 목록:"
awslocal sqs list-queues --region "$REGION"

echo ""
echo ">>> [AutoQA] 생성된 SNS 토픽 목록:"
awslocal sns list-topics --region "$REGION"

echo ""
echo ">>> [AutoQA] LocalStack 초기화 완료."
