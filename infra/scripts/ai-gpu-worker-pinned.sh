#!/usr/bin/env bash
set -euo pipefail

AWS_PROFILE="${AWS_PROFILE:-autoqa-main}"
AWS_REGION="${AWS_REGION:-ap-northeast-2}"
PROJECT="${PROJECT:-autoqa}"
CLUSTER="${CLUSTER:-${PROJECT}-gpu-cluster}"
SERVICE="${SERVICE:-${PROJECT}-gemma-gpu-worker-pinned}"
AUTO_SERVICE="${AUTO_SERVICE:-${PROJECT}-gemma-gpu-worker}"
TASK_FAMILY="${TASK_FAMILY:-${PROJECT}-gemma-gpu-worker}"
LOG_GROUP="${LOG_GROUP:-/${PROJECT}/ecs/ai-worker}"
AUTO_SERVICE_MIN="${AUTO_SERVICE_MIN:-0}"
AUTO_SERVICE_MAX="${AUTO_SERVICE_MAX:-1}"

aws_cli() {
  AWS_PAGER="" aws --profile "$AWS_PROFILE" --region "$AWS_REGION" "$@"
}

show_usage() {
  cat <<USAGE
Usage: $0 <start|stop|status|logs|restart>

Modes:
  start   Enable pinned warm mode: $SERVICE desired=1, $AUTO_SERVICE autoscaling suspended
  stop    Enable autoscaling mode: $SERVICE desired=0, $AUTO_SERVICE autoscaling resumed

Environment overrides:
  AWS_PROFILE=$AWS_PROFILE
  AWS_REGION=$AWS_REGION
  PROJECT=$PROJECT
  CLUSTER=$CLUSTER
  SERVICE=$SERVICE
  AUTO_SERVICE=$AUTO_SERVICE
  TASK_FAMILY=$TASK_FAMILY
  LOG_GROUP=$LOG_GROUP
  AUTO_SERVICE_MIN=$AUTO_SERVICE_MIN
  AUTO_SERVICE_MAX=$AUTO_SERVICE_MAX
USAGE
}

autoscaling_resource_id() {
  echo "service/${CLUSTER}/${AUTO_SERVICE}"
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
    --services "$SERVICE" "$AUTO_SERVICE" \
    --query 'services[].{service:serviceName,status:status,desired:desiredCount,running:runningCount,pending:pendingCount,taskDefinition:taskDefinition}' \
    --output table

  aws_cli application-autoscaling describe-scalable-targets \
    --service-namespace ecs \
    --resource-ids "$(autoscaling_resource_id)" \
    --query 'ScalableTargets[].{resourceId:ResourceId,min:MinCapacity,max:MaxCapacity,dynamicInSuspended:SuspendedState.DynamicScalingInSuspended,dynamicOutSuspended:SuspendedState.DynamicScalingOutSuspended,scheduledSuspended:SuspendedState.ScheduledScalingSuspended}' \
    --output table
}

set_autoscaling_suspended() {
  local suspended="$1"
  aws_cli application-autoscaling register-scalable-target \
    --service-namespace ecs \
    --resource-id "$(autoscaling_resource_id)" \
    --scalable-dimension ecs:service:DesiredCount \
    --min-capacity "$AUTO_SERVICE_MIN" \
    --max-capacity "$AUTO_SERVICE_MAX" \
    --suspended-state "DynamicScalingInSuspended=${suspended},DynamicScalingOutSuspended=${suspended},ScheduledScalingSuspended=${suspended}" \
    >/dev/null
}

set_service_desired_count() {
  local service="$1"
  local desired_count="$2"

  aws_cli ecs update-service \
    --cluster "$CLUSTER" \
    --service "$service" \
    --desired-count "$desired_count" \
    --query 'service.{service:serviceName,status:status,desired:desiredCount,running:runningCount,pending:pendingCount,taskDefinition:taskDefinition}' \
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

  set_autoscaling_suspended true
  set_service_desired_count "$AUTO_SERVICE" 0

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
    set_service_desired_count "$SERVICE" 0
    set_autoscaling_suspended false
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