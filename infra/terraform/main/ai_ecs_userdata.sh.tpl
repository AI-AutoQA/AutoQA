#!/bin/bash
set -euo pipefail

exec > >(tee /var/log/autoqa-ai-ecs-userdata.log | logger -t autoqa-ai-ecs-userdata -s 2>/dev/console) 2>&1

CLUSTER_NAME="${cluster_name}"
MODEL_CACHE_HOST_PATH="${model_cache_host_path}"
MODEL_S3_URI="${model_s3_uri}"

echo "[autoqa-ai-ecs] configuring ECS GPU container instance"

mkdir -p /etc/ecs
cat > /etc/ecs/ecs.config <<EOF
ECS_CLUSTER=$CLUSTER_NAME
ECS_ENABLE_GPU_SUPPORT=true
ECS_ENABLE_CONTAINER_METADATA=true
EOF

mkdir -p "$MODEL_CACHE_HOST_PATH/gemma-base" "$MODEL_CACHE_HOST_PATH/qwen3-8b-fp8" "$MODEL_CACHE_HOST_PATH/lora" "$MODEL_CACHE_HOST_PATH/no-lora"
chmod 755 "$MODEL_CACHE_HOST_PATH"

if [[ -n "$MODEL_S3_URI" ]]; then
  echo "[autoqa-ai-ecs] warming model cache from $MODEL_S3_URI"
  aws s3 sync "$MODEL_S3_URI" "$MODEL_CACHE_HOST_PATH" --only-show-errors || {
    echo "[autoqa-ai-ecs] model cache warmup failed; ECS task may still start if cache already exists"
  }
fi

echo "[autoqa-ai-ecs] model cache contents"
find "$MODEL_CACHE_HOST_PATH" -maxdepth 2 -type d -print || true

systemctl enable ecs
systemctl start --no-block ecs

echo "[autoqa-ai-ecs] done"
