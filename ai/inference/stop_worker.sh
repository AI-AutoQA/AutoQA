#!/usr/bin/env bash
# 가장 최근 워커 Job 강제 종료.
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$(cd "$SCRIPT_DIR/.." && pwd)/.env"
[ -f "$ENV_FILE" ] && { set -a; source "$ENV_FILE"; set +a; }
: "${GCP_REGION:?GCP_REGION 미설정 (.env 확인)}"

JOB=$(gcloud ai custom-jobs list --region="$GCP_REGION" \
  --filter='displayName~qa-inference-worker AND (state=JOB_STATE_RUNNING OR state=JOB_STATE_PENDING OR state=JOB_STATE_QUEUED)' \
  --sort-by=~createTime --limit=1 --format='value(name)')
if [ -z "$JOB" ]; then
  echo "실행 중인 worker 없음."
  exit 0
fi
echo "Cancelling: $JOB"
gcloud ai custom-jobs cancel "$JOB" --region="$GCP_REGION"
echo "Cancelled."
