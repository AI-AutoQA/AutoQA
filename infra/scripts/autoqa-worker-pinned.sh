#!/usr/bin/env bash
set -euo pipefail

AWS_PROFILE="${AWS_PROFILE:-autoqa-main}"
AWS_REGION="${AWS_REGION:-ap-northeast-2}"
PROJECT="${PROJECT:-autoqa}"
CLUSTER="${CLUSTER:-${PROJECT}-cluster}"
SERVICE="${SERVICE:-${PROJECT}-worker-pinned}"
TASK_FAMILY="${TASK_FAMILY:-${PROJECT}-worker}"
LOG_GROUP="${LOG_GROUP:-/${PROJECT}/ecs/worker}"

aws_cli() {
  AWS_PAGER="" aws --profile "$AWS_PROFILE" --region "$AWS_REGION" "$@"
}

show_usage() {
  cat <<USAGE
Usage: $0 <start|stop|status|logs|restart>

Environment overrides:
  AWS_PROFILE=$AWS_PROFILE
  AWS_REGION=$AWS_REGION
  PROJECT=$PROJECT
  CLUSTER=$CLUSTER
  SERVICE=$SERVICE
  TASK_FAMILY=$TASK_FAMILY
  LOG_GROUP=$LOG_GROUP
USAGE
}

latest_task_definition() {
  aws_cli ecs list-task-definitions \
    --family-prefix "$TASK_FAMILY" \
    --status ACTIVE \
    --sort DESC \
    --max-results 1 \
    --query 'taskDefinitionArns[0]' \
    --output text
}

describe_service() {
  aws_cli ecs describe-services \
    --cluster "$CLUSTER" \
    --services "$SERVICE" \
    --query 'services[0].{service:serviceName,status:status,desired:desiredCount,running:runningCount,pending:pendingCount,taskDefinition:taskDefinition}' \
    --output table
}

start_service() {
  local task_definition
  task_definition="$(latest_task_definition)"
  if [[ -z "$task_definition" || "$task_definition" == "None" ]]; then
    echo "No active task definition found for family: $TASK_FAMILY" >&2
    exit 1
  fi
  task_definition="${task_definition##*/}"

  aws_cli ecs update-service \
    --cluster "$CLUSTER" \
    --service "$SERVICE" \
    --task-definition "$task_definition" \
    --desired-count 1 \
    --query 'service.{service:serviceName,status:status,desired:desiredCount,running:runningCount,pending:pendingCount,taskDefinition:taskDefinition}' \
    --output table
}

case "${1:-}" in
  start)
    start_service
    ;;
  restart)
    start_service
    aws_cli ecs update-service \
      --cluster "$CLUSTER" \
      --service "$SERVICE" \
      --force-new-deployment \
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
