#!/bin/bash
set -euo pipefail

exec > >(tee /var/log/autoqa-ai-ecs-userdata.log | logger -t autoqa-ai-ecs-userdata -s 2>/dev/console) 2>&1

CLUSTER_NAME="${cluster_name}"
MODEL_CACHE_HOST_PATH="${model_cache_host_path}"
MODEL_S3_URI="${model_s3_uri}"
BASE_MODEL_PATH="${base_model_path}"
PREWARM_MODEL_ON_BOOT="${prewarm_model_on_boot}"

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

if [[ "$PREWARM_MODEL_ON_BOOT" == "true" ]]; then
  MODEL_RELATIVE_PATH="$BASE_MODEL_PATH"
  MODEL_RELATIVE_PATH="$${MODEL_RELATIVE_PATH#/models}"
  MODEL_RELATIVE_PATH="$${MODEL_RELATIVE_PATH#/}"
  PREWARM_PATH="$MODEL_CACHE_HOST_PATH/$MODEL_RELATIVE_PATH"

  if [[ -d "$PREWARM_PATH" ]]; then
    echo "[autoqa-ai-ecs] prewarming model files from $PREWARM_PATH before ECS start"
    while IFS= read -r -d '' model_file; do
      echo "[autoqa-ai-ecs] prewarm read: $model_file"
      if ! dd if="$model_file" of=/dev/null bs=64M iflag=fullblock status=none; then
        echo "[autoqa-ai-ecs] WARNING: prewarm read failed for $model_file; continuing"
      fi
    done < <(find "$PREWARM_PATH" -type f \( -name '*.safetensors' -o -name '*.bin' -o -name '*.pt' \) -print0 | sort -z)
    echo "[autoqa-ai-ecs] prewarm complete"
  else
    echo "[autoqa-ai-ecs] prewarm path not found: $PREWARM_PATH; ECS will start normally"
  fi
fi

systemctl enable ecs
systemctl start --no-block ecs

# ── CloudWatch Agent: nvidia GPU 메트릭 수집 ─────────────────────────────
echo "[autoqa-ai-ecs] installing CloudWatch Agent"
rpm -q amazon-cloudwatch-agent 2>/dev/null || \
  yum install -y amazon-cloudwatch-agent

mkdir -p /opt/aws/amazon-cloudwatch-agent/etc
cat > /opt/aws/amazon-cloudwatch-agent/etc/amazon-cloudwatch-agent.json <<'CWCONFIG'
{
  "agent": {
    "metrics_collection_interval": 60,
    "run_as_user": "root"
  },
  "metrics": {
    "namespace": "AutoQA/AIGpu",
    "append_dimensions": {
      "InstanceId": "$${aws:InstanceId}",
      "AutoScalingGroupName": "$${aws:AutoScalingGroupName}"
    },
    "aggregation_dimensions": [["AutoScalingGroupName"]],
    "metrics_collected": {
      "nvidia_gpu": {
        "measurement": [
          "utilization_gpu",
          "utilization_memory",
          "memory_used",
          "memory_total",
          "temperature_gpu"
        ],
        "metrics_collection_interval": 60
      }
    }
  }
}
CWCONFIG

/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl \
  -a fetch-config -m ec2 \
  -c file:/opt/aws/amazon-cloudwatch-agent/etc/amazon-cloudwatch-agent.json -s || \
  echo "[autoqa-ai-ecs] WARNING: CloudWatch Agent start failed; continuing"

echo "[autoqa-ai-ecs] done"
