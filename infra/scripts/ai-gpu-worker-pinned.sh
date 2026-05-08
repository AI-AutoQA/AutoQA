#!/usr/bin/env bash
set -euo pipefail

AWS_PROFILE="${AWS_PROFILE:-autoqa-main}"
AWS_REGION="${AWS_REGION:-ap-northeast-2}"
PROJECT="${PROJECT:-autoqa}"
CLUSTER="${CLUSTER:-${PROJECT}-gpu-cluster}"
SERVICE="${SERVICE:-${PROJECT}-gemma-gpu-worker-pinned}"
LOG_GROUP="${LOG_GROUP:-/${PROJECT}/ecs/ai-worker}"

aws_cli() {
  AWS_PAGER="" aws --profile "$AWS_PROFILE" --region "$AWS_REGION" "$@"
}

show_usage() {
  cat <<USAGE
Usage: $0 <start|stop|status|logs>

Environment overrides:
  AWS_PROFILE=$AWS_PROFILE
  AWS_REGION=$AWS_REGION
  PROJECT=$PROJECT
  CLUSTER=$CLUSTER
  SERVICE=$SERVICE
USAGE
}

describe_service() {
  aws_cli ecs describe-services \
    --cluster "$CLUSTER" \
    --services "$SERVICE" \
    --query 'services[0].{service:serviceName,status:status,desired:desiredCount,running:runningCount,pending:pendingCount,taskDefinition:taskDefinition}' \
    --output table
}

case "${1:-}" in
  start)
    aws_cli ecs update-service \
      --cluster "$CLUSTER" \
      --service "$SERVICE" \
      --desired-count 1 \
      --query 'service.{service:serviceName,status:status,desired:desiredCount,running:runningCount,pending:pendingCount,taskDefinition:taskDefinition}' \
      --output table
    ;;
  stop)
    aws_cli ecs update-service \
      --cluster "$CLUSTER" \
      --service "$SERVICE" \
      --desired-count 0 \
      --query 'service.{service:serviceName,status:status,desired:desiredCount,running:runningCount,pending:pendingCount,taskDefinition:taskDefinition}' \
      --output table
    ;;
  status)
    describe_service
    ;;
  logs)
    aws_cli logs tail "$LOG_GROUP" --follow
    ;;
  *)
    show_usage
    exit 2
    ;;
esac