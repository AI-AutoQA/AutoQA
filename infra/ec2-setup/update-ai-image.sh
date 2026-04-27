#!/bin/bash
# ──────────────────────────────────────────────────────────────────────────
# update-ai-image.sh
#
# 목적: AI팀이 ECR에 새 이미지를 push했을 때 AI EC2에 적용
# 실행: 인프라팀이 외부 EC2(Backend 서버)에서 실행
#
# 사용법:
#   bash update-ai-image.sh
#
# 사전 조건:
#   - 외부 EC2에 AWS CLI 설정 (ec2-app IAM 사용자)
#   - AI_INSTANCE_ID 환경변수 설정 (또는 스크립트 내 직접 입력)
#     export AI_INSTANCE_ID=i-xxxxxxxxxxxxxxxxx
# ──────────────────────────────────────────────────────────────────────────

set -e

AWS_REGION="ap-northeast-2"
ECR_REGISTRY="592931548131.dkr.ecr.ap-northeast-2.amazonaws.com"
ECR_REPO="autoqa/ai"

# AI EC2 인스턴스 ID (terraform output ai_instance_id)
INSTANCE_ID="${AI_INSTANCE_ID:-}"
if [ -z "$INSTANCE_ID" ]; then
  echo "오류: AI_INSTANCE_ID 환경변수를 설정하세요."
  echo "  export AI_INSTANCE_ID=i-xxxxxxxxxxxxxxxxx"
  exit 1
fi

echo "=== AI 이미지 업데이트 시작 ==="
echo "대상 인스턴스: $INSTANCE_ID"

# ── 1. ECR 최신 이미지 태그 확인 ─────────────────────────────────────────
echo ""
echo "[1/4] ECR 최신 이미지 확인..."
LATEST_TAG=$(aws ecr describe-images \
  --repository-name "$ECR_REPO" \
  --region "$AWS_REGION" \
  --query 'sort_by(imageDetails, &imagePushedAt)[-1].imageTags[0]' \
  --output text)
PUSHED_AT=$(aws ecr describe-images \
  --repository-name "$ECR_REPO" \
  --region "$AWS_REGION" \
  --query 'sort_by(imageDetails, &imagePushedAt)[-1].imagePushedAt' \
  --output text)
echo "  최신 태그: $LATEST_TAG"
echo "  Push 시각: $PUSHED_AT"

read -p "이 이미지로 업데이트하시겠습니까? [y/N] " confirm
if [[ "$confirm" != "y" && "$confirm" != "Y" ]]; then
  echo "취소됨"
  exit 0
fi

# ── 2. AI EC2 상태 확인 ──────────────────────────────────────────────────
echo ""
echo "[2/4] AI EC2 상태 확인..."
INSTANCE_STATE=$(aws ec2 describe-instances \
  --instance-ids "$INSTANCE_ID" \
  --region "$AWS_REGION" \
  --query 'Reservations[0].Instances[0].State.Name' \
  --output text)
echo "  현재 상태: $INSTANCE_STATE"

# ── 3. 상태에 따라 처리 ──────────────────────────────────────────────────
echo ""
echo "[3/4] 이미지 업데이트 적용..."

if [ "$INSTANCE_STATE" = "running" ]; then
  # Running 상태: SSH로 접속해서 docker compose pull
  AI_EC2_IP=$(aws ec2 describe-instances \
    --instance-ids "$INSTANCE_ID" \
    --region "$AWS_REGION" \
    --query 'Reservations[0].Instances[0].PublicIpAddress' \
    --output text)
  echo "  AI EC2 IP: $AI_EC2_IP"
  echo "  docker compose pull 실행 중..."

  # SSM을 통해 명령 실행 (SSH 키 없이도 가능)
  COMMAND_ID=$(aws ssm send-command \
    --instance-ids "$INSTANCE_ID" \
    --document-name "AWS-RunShellScript" \
    --region "$AWS_REGION" \
    --parameters 'commands=[
      "cd /home/ubuntu/autoqa-ai",
      "aws ecr get-login-password --region ap-northeast-2 | docker login --username AWS --password-stdin 592931548131.dkr.ecr.ap-northeast-2.amazonaws.com",
      "docker compose pull",
      "docker compose up -d",
      "echo UPDATE_DONE"
    ]' \
    --query 'Command.CommandId' \
    --output text)

  echo "  SSM 명령 전송 완료 (ID: $COMMAND_ID)"
  echo "  결과 확인: aws ssm get-command-invocation --command-id $COMMAND_ID --instance-id $INSTANCE_ID --region $AWS_REGION"

  # 완료 대기 (최대 3분)
  echo "  완료 대기 중..."
  for i in $(seq 1 18); do
    sleep 10
    STATUS=$(aws ssm get-command-invocation \
      --command-id "$COMMAND_ID" \
      --instance-id "$INSTANCE_ID" \
      --region "$AWS_REGION" \
      --query 'Status' \
      --output text 2>/dev/null || echo "Pending")
    echo "  상태: $STATUS ($((i*10))초 경과)"
    if [ "$STATUS" = "Success" ]; then
      echo "  업데이트 완료"
      break
    elif [ "$STATUS" = "Failed" ]; then
      echo "  오류: SSM 명령 실패 — 아래 명령으로 로그 확인:"
      echo "  aws ssm get-command-invocation --command-id $COMMAND_ID --instance-id $INSTANCE_ID --region $AWS_REGION"
      exit 1
    fi
  done

elif [ "$INSTANCE_STATE" = "stopped" ]; then
  # Stopped 상태: 다음 시작 시 startup.sh가 자동으로 :latest pull
  echo "  AI EC2가 Stopped 상태입니다."
  echo "  → 다음 시작 시 startup.sh가 자동으로 최신 이미지를 pull합니다."
  echo "  → 지금 바로 시작하려면:"
  echo "    aws ec2 start-instances --instance-ids $INSTANCE_ID --region $AWS_REGION"

else
  echo "  예상치 못한 상태: $INSTANCE_STATE — 수동 확인 필요"
  exit 1
fi

# ── 4. 완료 ─────────────────────────────────────────────────────────────
echo ""
echo "[4/4] === 업데이트 완료 ==="
echo "  ECR 이미지: $ECR_REGISTRY/$ECR_REPO:$LATEST_TAG"
echo "  인스턴스:   $INSTANCE_ID"
