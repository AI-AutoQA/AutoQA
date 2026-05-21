#!/usr/bin/env bash
# ============================================================
# AutoQA — 외부 EC2 설치 상태 점검 스크립트
#
# 실행 위치:
#   cd ~/ec2-setup && bash check-status.sh
#
# 이 스크립트는 secret 값을 출력하지 않습니다.
# ============================================================
set -uo pipefail

DOMAIN="${DOMAIN:-k14a101.p.ssafy.io}"
AWS_REGION="${AWS_REGION:-ap-northeast-2}"
COMPOSE_FILE="${COMPOSE_FILE:-$HOME/ec2-setup/docker-compose.yml}"
ENV_FILE="${ENV_FILE:-$HOME/ec2-setup/.env}"
JENKINS_URL="${JENKINS_URL:-https://${DOMAIN}:8443}"
LOG_VIEWER_URL="${LOG_VIEWER_URL:-https://${DOMAIN}:8082}"
RESULT=0

section() { printf '\n== %s ==\n' "$1"; }
ok() { printf '  [OK] %s\n' "$1"; }
warn() { printf '  [WARN] %s\n' "$1"; }
fail() { printf '  [FAIL] %s\n' "$1"; RESULT=1; }
info() { printf '  [INFO] %s\n' "$1"; }

run_quiet() {
  "$@" >/tmp/autoqa-check.out 2>/tmp/autoqa-check.err
}

docker_cmd() {
  if docker info >/dev/null 2>&1; then
    echo docker
  elif sudo docker info >/dev/null 2>&1; then
    echo "sudo docker"
  else
    echo ""
  fi
}

load_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    warn ".env 파일이 없습니다: $ENV_FILE"
    return
  fi

  if grep -q $'\r' "$ENV_FILE"; then
    warn ".env 파일에 Windows CRLF 줄바꿈이 있어 LF로 변환합니다: $ENV_FILE"
    sed -i 's/\r$//' "$ENV_FILE"
  fi

  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "${line:0:1}" == "#" || "$line" != *=* ]] && continue
    local key="${line%%=*}"
    local value="${line#*=}"
    if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      export "$key=$value"
    fi
  done < "$ENV_FILE"
  AWS_REGION="${AWS_REGION//$'\r'/}"
  ok ".env 파일 로드: $ENV_FILE"
}

check_command() {
  local name="$1"
  if command -v "$name" >/dev/null 2>&1; then
    ok "$name 설치됨: $(command -v "$name")"
  else
    fail "$name 명령을 찾을 수 없습니다. setup.sh를 다시 확인하세요."
  fi
}

check_env_var() {
  local name="$1"
  local value="${!name-}"
  if [[ -z "$value" ]]; then
    fail ".env의 $name 값이 비어 있습니다."
  elif is_placeholder_value "$value"; then
    fail ".env의 $name 값이 placeholder 상태입니다."
  else
    ok ".env $name 설정됨"
  fi
}

check_env_var_optional() {
  local name="$1"
  local default_note="$2"
  local value="${!name-}"
  if [[ -z "$value" ]]; then
    warn ".env의 $name 값이 비어 있습니다. $default_note"
  elif is_placeholder_value "$value"; then
    fail ".env의 $name 값이 placeholder 상태입니다."
  else
    ok ".env $name 설정됨"
  fi
}

is_placeholder_value() {
  local value="$1"
  [[ "$value" =~ \<[A-Za-z0-9_./:-]+\> ]]
}

check_aws_profile() {
  local profile="$1"
  local access_key
  access_key="$(aws configure get aws_access_key_id --profile "$profile" 2>/dev/null || true)"

  if [[ -z "$access_key" ]]; then
    fail "AWS profile '$profile'의 access key가 없습니다. aws configure --profile $profile 를 실행하세요."
    return
  fi

  ok "AWS profile '$profile' access key 존재"

  local arn
  if arn="$(aws sts get-caller-identity --profile "$profile" --region "$AWS_REGION" --query 'Arn' --output text 2>/tmp/autoqa-check.err)"; then
    ok "AWS STS 인증 성공 ($profile): $arn"
  else
    local error_message
    error_message="$(tr '\n' ' ' </tmp/autoqa-check.err)"
    fail "AWS STS 인증 실패 ($profile): $error_message"
    if grep -q 'InvalidClientTokenId\|UnrecognizedClientException' /tmp/autoqa-check.err; then
      warn "  - $profile access key/secret이 AWS에서 유효하지 않습니다. Terraform output 값으로 aws configure --profile $profile 를 다시 설정하세요."
    fi
  fi
}

check_jenkins_aws_permissions() {
  if aws ecr get-login-password --profile autoqa-jenkins --region "$AWS_REGION" >/dev/null 2>/tmp/autoqa-check.err; then
    ok "autoqa-jenkins ECR 로그인 토큰 발급 가능"
  else
    fail "autoqa-jenkins ECR 로그인 실패: $(tr '\n' ' ' </tmp/autoqa-check.err)"
  fi

  if aws ecr describe-repositories \
    --repository-names autoqa/playwright autoqa/ai \
    --profile autoqa-jenkins \
    --region "$AWS_REGION" \
    --query 'repositories[].repositoryName' \
    --output text >/tmp/autoqa-check.out 2>/tmp/autoqa-check.err; then
    ok "autoqa-jenkins ECR repository 조회 가능: $(cat /tmp/autoqa-check.out)"
  else
    fail "autoqa-jenkins ECR repository 조회 실패: $(tr '\n' ' ' </tmp/autoqa-check.err)"
  fi

  if aws ecs describe-task-definition \
    --task-definition autoqa-worker \
    --profile autoqa-jenkins \
    --region "$AWS_REGION" \
    --query 'taskDefinition.family' \
    --output text >/tmp/autoqa-check.out 2>/tmp/autoqa-check.err; then
    ok "autoqa-jenkins ECS task definition 조회 가능: $(cat /tmp/autoqa-check.out)"
  else
    fail "autoqa-jenkins ECS task definition 조회 실패: $(tr '\n' ' ' </tmp/autoqa-check.err)"
  fi

  if aws ecs describe-services \
    --cluster autoqa-cluster \
    --services autoqa-worker \
    --profile autoqa-jenkins \
    --region "$AWS_REGION" \
    --query 'services[0].status' \
    --output text >/tmp/autoqa-check.out 2>/tmp/autoqa-check.err; then
    ok "autoqa-jenkins ECS service 조회 가능: autoqa-worker=$(cat /tmp/autoqa-check.out)"
  else
    fail "autoqa-jenkins ECS service 조회 실패: $(tr '\n' ' ' </tmp/autoqa-check.err)"
  fi
}

check_app_aws_permissions() {
  local result_queue_url="${SQS_RESULT_QUEUE_URL:-${SQS_RESULT_URL:-}}"
  if [[ -n "$result_queue_url" ]]; then
    if aws sqs get-queue-attributes \
      --queue-url "$result_queue_url" \
      --attribute-names QueueArn \
      --profile autoqa-app \
      --region "$AWS_REGION" >/dev/null 2>/tmp/autoqa-check.err; then
      ok "autoqa-app result queue 조회 가능"
    else
      fail "autoqa-app result queue 조회 실패: $(tr '\n' ' ' </tmp/autoqa-check.err)"
    fi
  else
    warn "SQS_RESULT_QUEUE_URL/SQS_RESULT_URL이 없어 autoqa-app result queue 권한 확인을 건너뜁니다."
  fi
}

check_cloudwatch_agent() {
  local common_config="/opt/aws/amazon-cloudwatch-agent/etc/common-config.toml"
  if [[ -f "$common_config" ]] && grep -q 'shared_credential_profile = "autoqa-app"' "$common_config"; then
    ok "CloudWatch Agent common-config가 autoqa-app profile을 참조함"
  else
    warn "CloudWatch Agent common-config에서 autoqa-app profile 설정을 찾지 못했습니다. setup.sh를 다시 실행하거나 common-config.toml을 확인하세요."
  fi

  if systemctl is-active --quiet amazon-cloudwatch-agent; then
    ok "CloudWatch Agent active (running)"
  else
    warn "CloudWatch Agent가 실행 중이 아닙니다. 아래 명령으로 시작하세요."
    info "sudo /opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:$HOME/ec2-setup/cloudwatch-agent.json"
  fi
}

check_docker_compose() {
  local docker_bin="$1"
  if [[ -z "$docker_bin" ]]; then
    fail "Docker daemon에 접근할 수 없습니다. docker 그룹 반영 또는 sudo 권한을 확인하세요."
    return
  fi

  ok "Docker daemon 접근 가능 ($docker_bin)"

  if [[ -f "$COMPOSE_FILE" ]]; then
    if $docker_bin compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" config >/tmp/autoqa-check.out 2>/tmp/autoqa-check.err; then
      ok "docker compose config 검증 성공"
    else
      fail "docker compose config 검증 실패: $(tr '\n' ' ' </tmp/autoqa-check.err)"
      return
    fi

    $docker_bin compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" ps
  else
    fail "docker-compose 파일이 없습니다: $COMPOSE_FILE"
    return
  fi

  if $docker_bin compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" ps jenkins 2>/dev/null | grep -q jenkins; then
    ok "Jenkins compose service 확인됨"
  else
    warn "Jenkins compose service가 실행 중이 아닐 수 있습니다."
  fi

  if $docker_bin compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" ps log-viewer 2>/dev/null | grep -q log-viewer; then
    ok "Container Logs(log-viewer) compose service 확인됨"
  else
    warn "Container Logs(log-viewer) compose service가 실행 중이 아닐 수 있습니다."
    info "실행: cd ~/ec2-setup && bash init-log-viewer-users.sh && docker compose up -d log-viewer"
  fi
}

check_log_viewer() {
  local data_dir="$HOME/ec2-setup/dozzle"
  local users_file="$data_dir/users.yml"
  local username="${LOG_VIEWER_USERNAME:-${JENKINS_ADMIN_ID:-}}"
  local password="${LOG_VIEWER_PASSWORD:-${JENKINS_ADMIN_PASSWORD:-}}"

  if [[ -z "$username" ]]; then
    fail "LOG_VIEWER_USERNAME 또는 JENKINS_ADMIN_ID가 필요합니다."
  else
    ok "로그 뷰어 로그인 ID 설정됨"
  fi

  if [[ -z "$password" ]]; then
    fail "LOG_VIEWER_PASSWORD 또는 JENKINS_ADMIN_PASSWORD가 필요합니다."
  elif is_placeholder_value "$password"; then
    fail "로그 뷰어 비밀번호가 placeholder 상태입니다."
  else
    ok "로그 뷰어 비밀번호 설정됨"
  fi

  if [[ -s "$users_file" ]]; then
    ok "Dozzle users.yml 확인됨: $users_file"
  else
    warn "Dozzle users.yml이 없습니다."
    info "생성: cd ~/ec2-setup && bash init-log-viewer-users.sh"
  fi

  local code
  code="$(curl -k -sS -o /dev/null -w '%{http_code}' "$LOG_VIEWER_URL" 2>/dev/null || true)"
  if [[ "$code" == "200" || "$code" == "302" || "$code" == "307" || "$code" == "308" || "$code" == "401" ]]; then
    ok "Container Logs HTTPS 접근 가능: $LOG_VIEWER_URL ($code)"
  else
    warn "Container Logs HTTPS 접근 확인 실패: $LOG_VIEWER_URL (HTTP $code)"
    info "확인: sudo ufw status, sudo nginx -t, docker compose ps log-viewer"
  fi
}

check_backend_runtime_env() {
  local docker_bin="$1"
  if [[ -z "$docker_bin" ]]; then
    return
  fi

  if ! $docker_bin inspect autoqa-backend-1 >/dev/null 2>/tmp/autoqa-check.err; then
    warn "autoqa-backend-1 컨테이너가 없어 backend 런타임 환경변수 확인을 건너뜁니다."
    info "backend 배포 후 확인: cd ~/ec2-setup && docker compose up -d --force-recreate --no-deps backend"
    return
  fi

  local env_dump
  env_dump="$($docker_bin inspect autoqa-backend-1 --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/tmp/autoqa-check.err || true)"
  if [[ -z "$env_dump" ]]; then
    fail "autoqa-backend-1 환경변수를 읽지 못했습니다: $(tr '\n' ' ' </tmp/autoqa-check.err)"
    return
  fi

  local required=(
    SPRING_PROFILES_ACTIVE
    SPRING_DATASOURCE_URL
    SPRING_DATA_REDIS_HOST
    AWS_REGION
    AWS_ACCESS_KEY_ID
    AWS_SECRET_ACCESS_KEY
    SQS_PAGE_ANALYSIS_QUEUE_URL
    SQS_PAGE_ANALYSIS_RESULT_QUEUE_URL
    SQS_SCENARIO_QUEUE_URL
    SQS_SCENARIO_RESULT_QUEUE_URL
    SQS_EXECUTE_QUEUE_URL
    SQS_EXECUTE_RESULT_QUEUE_URL
    SNS_TOPIC_ARN
    S3_ARTIFACTS_BUCKET
    GMS_KEY
    GMS_BASE_URL
    GMS_MODEL
    GMS_TIMEOUT_MS
  )

  local name value
  for name in "${required[@]}"; do
    value="$(awk -F= -v key="$name" '$1 == key {print substr($0, length(key) + 2); found=1} END { if (!found) exit 1 }' <<<"$env_dump" 2>/dev/null || true)"
    if [[ -z "$value" ]]; then
      fail "실행 중인 backend 컨테이너에 $name 환경변수가 없습니다."
      info "반영 명령: cd ~/ec2-setup && docker compose up -d --force-recreate --no-deps backend"
    elif is_placeholder_value "$value"; then
      fail "실행 중인 backend 컨테이너의 $name 값이 placeholder 상태입니다."
    else
      ok "backend 컨테이너 $name 주입됨"
    fi
  done

  local health
  health="$($docker_bin inspect autoqa-backend-1 --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' 2>/dev/null || true)"
  if [[ "$health" == "healthy" ]]; then
    ok "backend 컨테이너 health=healthy"
  else
    warn "backend 컨테이너 health=$health"
    info "로그 확인: docker logs --tail=200 autoqa-backend-1"
  fi
}

check_jenkins_container_tools() {
  local docker_bin="$1"
  if [[ -z "$docker_bin" ]]; then
    return
  fi

  if ! $docker_bin compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" ps jenkins 2>/dev/null | grep -q jenkins; then
    warn "Jenkins 컨테이너가 없어 내부 CLI 확인을 건너뜁니다."
    return
  fi

  local tools=(git docker aws python3)
  for tool in "${tools[@]}"; do
    if $docker_bin compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T jenkins "$tool" --version >/tmp/autoqa-check.out 2>/tmp/autoqa-check.err; then
      ok "Jenkins 컨테이너 내부 $tool 사용 가능: $(head -n 1 /tmp/autoqa-check.out)"
    else
      fail "Jenkins 컨테이너 내부 $tool 사용 불가. jenkins 이미지를 다시 빌드하세요."
    fi
  done

  if $docker_bin compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T jenkins docker compose version >/tmp/autoqa-check.out 2>/tmp/autoqa-check.err; then
    ok "Jenkins 컨테이너 내부 docker compose 사용 가능: $(cat /tmp/autoqa-check.out)"
  else
    fail "Jenkins 컨테이너 내부 docker compose 사용 불가. jenkins 이미지를 다시 빌드하세요."
  fi
}

check_nginx() {
  if systemctl is-active --quiet nginx; then
    ok "Nginx active (running)"
  else
    warn "Nginx가 실행 중이 아닙니다. 인증서와 nginx -t 결과를 확인하세요."
  fi

  if sudo -n test -f /etc/letsencrypt/live/p.ssafy.io/fullchain.pem \
    && sudo -n test -f /etc/letsencrypt/live/p.ssafy.io/privkey.pem; then
    ok "Let's Encrypt 인증서 파일 확인됨"
  else
    warn "Let's Encrypt 인증서 파일을 확인하지 못했습니다: /etc/letsencrypt/live/p.ssafy.io"
    info "권한 문제인지 보려면 실행: sudo ls -l /etc/letsencrypt/live/p.ssafy.io/"
  fi
}

check_jenkins_http() {
  local code
  code="$(curl -k -sS -o /dev/null -w '%{http_code}' "$JENKINS_URL/login" 2>/dev/null || true)"
  if [[ "$code" == "200" || "$code" == "403" ]]; then
    ok "Jenkins HTTPS 접근 가능: $JENKINS_URL/login ($code)"
  else
    warn "Jenkins HTTPS 접근 확인 실패: $JENKINS_URL/login (HTTP $code)"
  fi
}

check_jenkins_jobs() {
  if [[ -z "${JENKINS_ADMIN_ID-}" || -z "${JENKINS_ADMIN_PASSWORD-}" ]]; then
    warn "JENKINS_ADMIN_ID/PASSWORD가 없어 Jenkins job 설정 확인을 건너뜁니다."
    return
  fi

  local jobs=(autoqa-backend autoqa-frontend autoqa-playwright)
  for job in "${jobs[@]}"; do
    local config
    config="$(curl -k -sS -u "${JENKINS_ADMIN_ID}:${JENKINS_ADMIN_PASSWORD}" "$JENKINS_URL/job/${job}/config.xml" 2>/tmp/autoqa-check.err || true)"

    if [[ -z "$config" || "$config" == *"<html"* ]]; then
      warn "Jenkins job '$job' config를 가져오지 못했습니다. job 생성 또는 계정 정보를 확인하세요."
      continue
    fi

    ok "Jenkins job '$job' 존재"
    if grep -q 'gitlab-autoqa-creds' <<<"$config"; then
      ok "  - GitLab credential ID 연결됨"
    else
      warn "  - GitLab credential ID(gitlab-autoqa-creds)가 job config에 보이지 않습니다."
    fi

    if grep -q 'GitLabPushTrigger\|gitlabBuilds' <<<"$config"; then
      ok "  - GitLab trigger 설정 흔적 확인"
    else
      warn "  - GitLab trigger 설정이 보이지 않습니다. Jenkins Build Triggers 탭을 확인하세요."
    fi
  done
}

section "기본 도구"
check_command aws
check_command curl
check_command docker
load_env

section ".env 필수 값"
for name in \
  HOST_HOME \
  DB_HOST \
  DB_USERNAME \
  DB_PASSWORD \
  SPRING_JPA_HIBERNATE_DDL_AUTO \
  REDIS_PASSWORD \
  MAIL_USERNAME \
  MAIL_PASSWORD \
  JWT_SECRET \
  JWT_ACCESS_TOKEN_VALIDITY \
  JWT_REFRESH_TOKEN_VALIDITY \
  CORS_VALID_URL \
  AWS_ACCESS_KEY_ID \
  AWS_SECRET_ACCESS_KEY \
  SQS_PAGE_ANALYSIS_QUEUE_URL \
  SQS_SCENARIO_QUEUE_URL \
  SQS_EXECUTE_QUEUE_URL \
  SQS_RESULT_QUEUE_URL \
  SQS_PAGE_ANALYSIS_RESULT_QUEUE_URL \
  SQS_SCENARIO_RESULT_QUEUE_URL \
  SQS_EXECUTE_RESULT_QUEUE_URL \
  SNS_TOPIC_ARN \
  S3_ARTIFACTS_BUCKET \
  GMS_KEY \
  GMS_BASE_URL \
  GMS_MODEL \
  GMS_TIMEOUT_MS \
  JENKINS_ADMIN_ID \
  JENKINS_ADMIN_PASSWORD; do
  check_env_var "$name"
done
check_env_var_optional SPRING_DATA_REDIS_HOST "docker-compose.yml 기본값(redis)을 사용할 수 있습니다."

section "AWS 자격증명"
check_aws_profile autoqa-app
check_aws_profile autoqa-jenkins
check_app_aws_permissions
check_jenkins_aws_permissions

section "Nginx / Jenkins HTTPS"
check_nginx
check_jenkins_http
check_log_viewer

section "Docker / Jenkins 컨테이너"
DOCKER_BIN="$(docker_cmd)"
check_docker_compose "$DOCKER_BIN"
check_backend_runtime_env "$DOCKER_BIN"
check_jenkins_container_tools "$DOCKER_BIN"

section "CloudWatch Agent"
check_cloudwatch_agent

section "Jenkins CI/CD 연결"
check_jenkins_jobs

rm -f /tmp/autoqa-check.out /tmp/autoqa-check.err

if [[ "$RESULT" -eq 0 ]]; then
  printf '\n전체 점검 완료: 치명적인 실패는 없습니다. WARN 항목은 운영 전에 확인하세요.\n'
else
  printf '\n점검 완료: FAIL 항목이 있습니다. 위 메시지의 조치 후 다시 실행하세요.\n'
fi

exit "$RESULT"