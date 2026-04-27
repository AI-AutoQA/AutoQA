#!/usr/bin/env bash
# Vertex Custom Job 워커 시작.
# 한 번만 실행하면 됨. IDLE_TIMEOUT_SEC idle 시 자동 종료, 다시 필요하면 또 실행.
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$(cd "$SCRIPT_DIR/.." && pwd)/.env"

# ── ai/.env 로드 ─────────────────────────────────────────────────────────
if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: $ENV_FILE 가 없습니다. ai/.env.example 참고해서 만드세요." >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

: "${GCP_REGION:?GCP_REGION 미설정 (.env 확인)}"
: "${GCS_BUCKET:?GCS_BUCKET 미설정 (.env 확인)}"
: "${VERTEX_IMAGE_URI:?VERTEX_IMAGE_URI 미설정 (.env 확인)}"

echo "[1/3] worker.py 를 GCS에 업로드..."
gcloud storage cp "$SCRIPT_DIR/worker.py" "gs://$GCS_BUCKET/inference/worker.py"

echo "[2/3] vertex_worker_job.yaml 템플릿 렌더링..."
RENDERED_YAML="$(mktemp -t vertex-job-XXXXXX.yaml)"
trap 'rm -f "$RENDERED_YAML"' EXIT
# envsubst 가 없으면 sed 폴백
if command -v envsubst >/dev/null; then
  envsubst '${GCS_BUCKET} ${VERTEX_IMAGE_URI}' \
    < "$SCRIPT_DIR/vertex_worker_job.yaml.tpl" > "$RENDERED_YAML"
else
  sed -e "s|\${GCS_BUCKET}|$GCS_BUCKET|g" \
      -e "s|\${VERTEX_IMAGE_URI}|$VERTEX_IMAGE_URI|g" \
    "$SCRIPT_DIR/vertex_worker_job.yaml.tpl" > "$RENDERED_YAML"
fi

echo "[3/3] Vertex Custom Job 제출..."
JOB_NAME="qa-inference-worker-$(date +%Y%m%d-%H%M%S)"
JOB_FULL=$(gcloud ai custom-jobs create \
  --region="$GCP_REGION" \
  --display-name="$JOB_NAME" \
  --config="$RENDERED_YAML" \
  --format="value(name)" 2>&1 | tail -1)

echo ""
echo "▶ Job submitted: $JOB_FULL"
echo "  - 큐 대기 시간 (FLEX_START): 0~30분 변동"
echo "  - 큐 통과 후 모델 다운로드+로드: ~5-10분"
echo "  - 그 후 큐의 추론 요청을 빠르게 처리"
echo ""
echo "▶ 상태 확인:"
echo "  gcloud ai custom-jobs describe $JOB_FULL --region=$GCP_REGION --format='value(state)'"
echo ""
echo "▶ 로그:"
echo "  gcloud logging read 'resource.labels.job_id=\"$(basename $JOB_FULL)\"' --limit=20 --order=desc"
echo ""
echo "▶ 강제 종료 (idle timeout 기다리기 싫을 때):"
echo "  gcloud ai custom-jobs cancel $JOB_FULL --region=$GCP_REGION"
