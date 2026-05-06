#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TF_DIR="${TF_DIR:-$ROOT_DIR/infra/terraform/main}"

AWS_REGION="${AWS_REGION:-ap-northeast-2}"
AWS_PROFILE="${AWS_PROFILE:-autoqa-main}"
PROJECT="${PROJECT:-autoqa}"
INSTANCE_TYPE="${INSTANCE_TYPE:-g6e.xlarge}"
ROOT_VOLUME_GB="${ROOT_VOLUME_GB:-120}"
MODEL_ROOT="${MODEL_ROOT:-/mnt/nvme/models}"
HF_SECRET_ID="${HF_SECRET_ID:-autoqa/hf-token}"
GEMMA_MODEL_ID="${GEMMA_MODEL_ID:-google/gemma-4-E4B-it}"
QWEN_FP8_MODEL_ID="${QWEN_FP8_MODEL_ID:-Qwen/Qwen3-8B-FP8}"
QWEN_BF16_MODEL_ID="${QWEN_BF16_MODEL_ID:-Qwen/Qwen3-8B}"
QWEN_MODEL_ID="${QWEN_MODEL_ID:-$QWEN_BF16_MODEL_ID}"
AMI_NAME="${AMI_NAME:-${PROJECT}-ai-gpu-models-$(date +%Y%m%d%H%M%S)}"
LORA_LOCAL_DIR="${LORA_LOCAL_DIR:-$ROOT_DIR/ai/gemma4-stage3-v1-adapter}"
TERMINATE_BAKE_INSTANCE="${TERMINATE_BAKE_INSTANCE:-1}"
MAX_WAIT_MINUTES="${MAX_WAIT_MINUTES:-180}"
MODEL_PROFILE="${MODEL_PROFILE:-gemma}"
MODEL_SET="${MODEL_SET:-all}"
UPDATE_TFVARS="${UPDATE_TFVARS:-1}"
TFVARS_FILE="${TFVARS_FILE:-$TF_DIR/terraform.tfvars}"
DRY_RUN="${DRY_RUN:-0}"
PYTHON_BIN="${PYTHON_BIN:-}"
PYTHON_CMD=()

aws_cli() {
  AWS_PAGER="" MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' aws --region "$AWS_REGION" --profile "$AWS_PROFILE" "$@"
}

host_path() {
  local path="$1"
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$path"
  else
    printf '%s' "$path"
  fi
}

tf_output_raw() {
  terraform -chdir="$TF_DIR" output -raw "$1" 2>/dev/null || true
}

tf_output_json_first() {
  terraform -chdir="$TF_DIR" output -json "$1" \
    | "${PYTHON_CMD[@]}" -c 'import json, sys; print(json.load(sys.stdin)[0])'
}

tfvars_string_value() {
  local key="$1"
  if [[ ! -f "$TFVARS_FILE" ]]; then
    return 0
  fi
  sed -n "s/^[[:space:]]*${key}[[:space:]]*=[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$TFVARS_FILE" | tail -n 1
}

tf_state_ssm_insecure_value() {
  terraform -chdir="$TF_DIR" state show data.aws_ssm_parameter.ecs_gpu_optimized_ami 2>/dev/null \
    | sed -n 's/^[[:space:]]*insecure_value[[:space:]]*=[[:space:]]*"\(ami-[^"]*\)".*/\1/p' \
    | head -n 1
}

aws_file_uri() {
  local path="$1"
  printf 'file://%s' "$(host_path "$path")"
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "ERROR: required command not found: $1" >&2
    exit 1
  fi
}

select_python() {
  local candidates=()
  if [[ -n "$PYTHON_BIN" ]]; then
    candidates+=("$PYTHON_BIN")
  fi
  candidates+=("$ROOT_DIR/.venv/Scripts/python.exe" "python3" "python" "py -3")

  local candidate
  for candidate in "${candidates[@]}"; do
    local parts=()
    read -r -a parts <<< "$candidate"
    if [[ -z "${parts[0]:-}" ]]; then
      continue
    fi
    if [[ ! -x "${parts[0]}" ]] && ! command -v "${parts[0]}" >/dev/null 2>&1; then
      continue
    fi
    if "${parts[@]}" -c 'import json, sys' >/dev/null 2>&1; then
      PYTHON_CMD=("${parts[@]}")
      return 0
    fi
  done

  echo "ERROR: usable Python interpreter not found. Set PYTHON_BIN=/path/to/python and retry." >&2
  exit 1
}

require_cmd aws
require_cmd terraform
select_python

if [[ ! -d "$TF_DIR" ]]; then
  echo "ERROR: Terraform directory not found: $TF_DIR" >&2
  exit 1
fi

if [[ "$MODEL_PROFILE" != "gemma" && "$MODEL_PROFILE" != "qwen" ]]; then
  echo "ERROR: MODEL_PROFILE must be either 'gemma' or 'qwen'" >&2
  exit 1
fi

ARTIFACTS_BUCKET="$(tf_output_raw artifacts_bucket)"
if [[ -z "$ARTIFACTS_BUCKET" ]]; then
  echo "ERROR: terraform output artifacts_bucket is empty. Run terraform apply first." >&2
  exit 1
fi

LORA_S3_URI="${LORA_S3_URI:-s3://${ARTIFACTS_BUCKET}/models/lora/}"
CURRENT_MODEL_AMI_ID="$(tfvars_string_value ai_gpu_ami_id)"
BASE_AMI_ID="${BASE_AMI_ID:-$CURRENT_MODEL_AMI_ID}"
if [[ -n "$BASE_AMI_ID" && "$BASE_AMI_ID" != ami-* ]]; then
  BASE_AMI_ID=""
fi
if [[ -z "$BASE_AMI_ID" ]]; then
  BASE_AMI_ID="$(tf_output_raw ai_gpu_base_ami_id)"
fi
if [[ -z "$BASE_AMI_ID" ]]; then
  BASE_AMI_ID="$(tf_state_ssm_insecure_value)"
fi
if [[ -z "$BASE_AMI_ID" ]]; then
  BASE_AMI_ID="$(aws_cli ssm get-parameter \
    --name /aws/service/ecs/optimized-ami/amazon-linux-2023/gpu/recommended/image_id \
    --query Parameter.Value \
    --output text)"
fi
if [[ -z "$BASE_AMI_ID" || "$BASE_AMI_ID" == "None" ]]; then
  echo "ERROR: Could not resolve ECS GPU optimized AMI ID." >&2
  echo "       Run 'terraform apply' first, or pass BASE_AMI_ID=ami-... explicitly." >&2
  exit 1
fi

INSTANCE_PROFILE_NAME="$(tf_output_raw ai_gpu_instance_profile_name)"
if [[ -z "$INSTANCE_PROFILE_NAME" ]]; then
  INSTANCE_PROFILE_NAME="${PROJECT}-ai-gpu-instance-profile"
fi

SG_ID="$(tf_output_raw ai_gpu_instance_security_group_id)"
if [[ -z "$SG_ID" ]]; then
  VPC_ID="$(tf_output_raw vpc_id)"
  SG_ID="$(aws_cli ec2 describe-security-groups \
    --filters "Name=group-name,Values=${PROJECT}-sg-ai-gpu-instance" "Name=vpc-id,Values=${VPC_ID}" \
    --query 'SecurityGroups[0].GroupId' \
    --output text)"
fi

SUBNET_ID="${SUBNET_ID:-$(tf_output_json_first private_subnet_ids)}"

if [[ "$DRY_RUN" == "1" ]]; then
  cat <<EOF
[bake] dry run resolved configuration
  AWS_PROFILE=$AWS_PROFILE
  AWS_REGION=$AWS_REGION
  MODEL_PROFILE=$MODEL_PROFILE
  MODEL_SET=$MODEL_SET
  BASE_AMI_ID=$BASE_AMI_ID
  INSTANCE_TYPE=$INSTANCE_TYPE
  SUBNET_ID=$SUBNET_ID
  SG_ID=$SG_ID
  INSTANCE_PROFILE_NAME=$INSTANCE_PROFILE_NAME
  ARTIFACTS_BUCKET=$ARTIFACTS_BUCKET
  LORA_S3_URI=$LORA_S3_URI
  GEMMA_MODEL_ID=$GEMMA_MODEL_ID
  QWEN_FP8_MODEL_ID=$QWEN_FP8_MODEL_ID
  QWEN_BF16_MODEL_ID=$QWEN_BF16_MODEL_ID
  TFVARS_FILE=$TFVARS_FILE

[bake] no AWS resources were created because DRY_RUN=1
EOF
  exit 0
fi

if [[ -d "$LORA_LOCAL_DIR" ]]; then
  echo "[bake] uploading LoRA adapter to $LORA_S3_URI"
  aws_cli s3 sync "$(host_path "$LORA_LOCAL_DIR")/" "$LORA_S3_URI" --only-show-errors
else
  echo "[bake] WARN: LoRA local directory not found: $LORA_LOCAL_DIR" >&2
  echo "[bake]       Gemma/Qwen base models will still be baked." >&2
fi

USER_DATA_FILE="$(mktemp)"
cleanup() {
  rm -f "$USER_DATA_FILE"
}
trap cleanup EXIT

cat > "$USER_DATA_FILE" <<USER_DATA
#!/bin/bash
set -euo pipefail

exec > >(tee /var/log/autoqa-model-bake.log | logger -t autoqa-model-bake -s 2>/dev/console) 2>&1

MODEL_ROOT="$MODEL_ROOT"
HF_SECRET_ID="$HF_SECRET_ID"
GEMMA_MODEL_ID="$GEMMA_MODEL_ID"
QWEN_MODEL_ID="$QWEN_MODEL_ID"
QWEN_FP8_MODEL_ID="$QWEN_FP8_MODEL_ID"
QWEN_BF16_MODEL_ID="$QWEN_BF16_MODEL_ID"
MODEL_SET="$MODEL_SET"
LORA_S3_URI="$LORA_S3_URI"

TOKEN=\$(curl -s -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600")
INSTANCE_ID=\$(curl -s -H "X-aws-ec2-metadata-token: \$TOKEN" http://169.254.169.254/latest/meta-data/instance-id)
REGION=\$(curl -s -H "X-aws-ec2-metadata-token: \$TOKEN" http://169.254.169.254/latest/meta-data/placement/region)

tag_status() {
  local status="\$1"
  local message="\$2"
  aws ec2 create-tags \
    --region "\$REGION" \
    --resources "\$INSTANCE_ID" \
    --tags "Key=AutoQAModelBakeStatus,Value=\$status" "Key=AutoQAModelBakeMessage,Value=\$message" || true
}

fail() {
  tag_status failed "line-\$1"
  shutdown -h now || true
}
trap 'fail \$LINENO' ERR

tag_status running "installing-tools"

if command -v dnf >/dev/null 2>&1; then
  dnf install -y python3-pip git awscli || dnf install -y python3-pip git
fi

python3 -m pip install --no-cache-dir --upgrade huggingface_hub hf_transfer \
  || python3 -m pip install --user --no-cache-dir --upgrade huggingface_hub hf_transfer

HF_TOKEN=\$(aws secretsmanager get-secret-value \
  --secret-id "\$HF_SECRET_ID" \
  --region "\$REGION" \
  --query SecretString \
  --output text)

export HF_TOKEN HF_HUB_ENABLE_HF_TRANSFER=1 MODEL_ROOT GEMMA_MODEL_ID QWEN_MODEL_ID QWEN_FP8_MODEL_ID QWEN_BF16_MODEL_ID MODEL_SET

mkdir -p "\$MODEL_ROOT/gemma-base" "\$MODEL_ROOT/qwen3-8b-fp8" "\$MODEL_ROOT/qwen3-8b-bf16" "\$MODEL_ROOT/lora" "\$MODEL_ROOT/no-lora"

tag_status running "downloading-huggingface-models"
python3 - <<'PY'
import os
from huggingface_hub import snapshot_download
from pathlib import Path

root = os.environ["MODEL_ROOT"]
token = os.environ["HF_TOKEN"]
model_set = os.environ.get("MODEL_SET", "all")
all_models = [
  ("gemma", os.environ["GEMMA_MODEL_ID"], f"{root}/gemma-base"),
  ("qwen-fp8", os.environ["QWEN_FP8_MODEL_ID"], f"{root}/qwen3-8b-fp8"),
  ("qwen-bf16", os.environ["QWEN_BF16_MODEL_ID"], f"{root}/qwen3-8b-bf16"),
]

if model_set == "all":
  models = all_models
else:
  selected = {part.strip() for part in model_set.split(",") if part.strip()}
  if "qwen" in selected:
    selected.add("qwen-bf16")
  models = [model for model in all_models if model[0] in selected]
  if not models:
    raise SystemExit(f"MODEL_SET={model_set!r} selected no known models")

def model_ready(local_dir: str) -> bool:
  path = Path(local_dir)
  has_config = (path / "config.json").is_file()
  has_weights = (
    (path / "model.safetensors.index.json").is_file()
    or any(path.glob("*.safetensors"))
    or any(path.glob("*.bin"))
  )
  return has_config and has_weights

for key, repo_id, local_dir in models:
  if model_ready(local_dir):
    print(f"[autoqa-model-bake] already present, skipping {repo_id} -> {local_dir}", flush=True)
    continue
  print(f"[autoqa-model-bake] downloading {repo_id} -> {local_dir}", flush=True)
  snapshot_download(
      repo_id=repo_id,
      local_dir=local_dir,
      token=token,
      resume_download=True,
      local_dir_use_symlinks=False,
  )
PY

model_set_contains() {
  local key="\$1"
  case ",\$MODEL_SET," in
    *,all,*|*,\$key,*) return 0 ;;
    *,qwen,*) [[ "\$key" == "qwen-bf16" ]] && return 0 || return 1 ;;
    *) return 1 ;;
  esac
}

if aws s3 ls "\$LORA_S3_URI" --region "\$REGION" >/dev/null 2>&1; then
  tag_status running "syncing-lora"
  aws s3 sync "\$LORA_S3_URI" "\$MODEL_ROOT/lora" --region "\$REGION" --only-show-errors
else
  echo "[autoqa-model-bake] WARN: LoRA S3 URI not found or empty: \$LORA_S3_URI"
fi

verify_model_dir() {
  local dir="\$1"
  test -f "\$dir/config.json"
  if [[ ! -f "\$dir/model.safetensors.index.json" ]] && ! compgen -G "\$dir/*.safetensors" >/dev/null && ! compgen -G "\$dir/*.bin" >/dev/null; then
    echo "[autoqa-model-bake] ERROR: no model weight files found under \$dir" >&2
    return 1
  fi
}

model_set_contains gemma && verify_model_dir "\$MODEL_ROOT/gemma-base"
model_set_contains qwen-fp8 && verify_model_dir "\$MODEL_ROOT/qwen3-8b-fp8"
model_set_contains qwen-bf16 && verify_model_dir "\$MODEL_ROOT/qwen3-8b-bf16"

chmod -R a+rX "\$MODEL_ROOT"
du -sh "\$MODEL_ROOT"/* || true

tag_status done "models-ready"
shutdown -h now
USER_DATA

USER_DATA_URI="$(aws_file_uri "$USER_DATA_FILE")"

echo "[bake] launching temporary $INSTANCE_TYPE model bake instance"
echo "[bake] base AMI: $BASE_AMI_ID"
echo "[bake] subnet:   $SUBNET_ID"
echo "[bake] sg:       $SG_ID"

INSTANCE_ID="$(aws_cli ec2 run-instances \
  --image-id "$BASE_AMI_ID" \
  --instance-type "$INSTANCE_TYPE" \
  --iam-instance-profile "Name=$INSTANCE_PROFILE_NAME" \
  --network-interfaces "DeviceIndex=0,SubnetId=$SUBNET_ID,Groups=$SG_ID,AssociatePublicIpAddress=false" \
  --block-device-mappings "DeviceName=/dev/xvda,Ebs={VolumeSize=${ROOT_VOLUME_GB},VolumeType=gp3,DeleteOnTermination=true,Encrypted=true}" \
  --metadata-options "HttpEndpoint=enabled,HttpTokens=required,HttpPutResponseHopLimit=2" \
  --user-data "$USER_DATA_URI" \
  --tag-specifications \
    "ResourceType=instance,Tags=[{Key=Name,Value=${PROJECT}-ai-model-baker},{Key=Purpose,Value=ai-model-ami-bake}]" \
    "ResourceType=volume,Tags=[{Key=Name,Value=${PROJECT}-ai-model-baker-root},{Key=Purpose,Value=ai-model-ami-bake}]" \
  --query 'Instances[0].InstanceId' \
  --output text)"

echo "[bake] instance: $INSTANCE_ID"
aws_cli ec2 wait instance-running --instance-ids "$INSTANCE_ID"

echo "[bake] waiting for model download to finish; this can take a long time"
for minute in $(seq 1 "$MAX_WAIT_MINUTES"); do
  STATUS="$(aws_cli ec2 describe-instances \
    --instance-ids "$INSTANCE_ID" \
    --query 'Reservations[0].Instances[0].Tags[?Key==`AutoQAModelBakeStatus`].Value | [0]' \
    --output text 2>/dev/null || echo None)"
  MESSAGE="$(aws_cli ec2 describe-instances \
    --instance-ids "$INSTANCE_ID" \
    --query 'Reservations[0].Instances[0].Tags[?Key==`AutoQAModelBakeMessage`].Value | [0]' \
    --output text 2>/dev/null || echo None)"

  if [[ "$STATUS" == "done" ]]; then
    echo "[bake] model bake completed: $MESSAGE"
    break
  fi
  if [[ "$STATUS" == "failed" ]]; then
    echo "[bake] ERROR: model bake failed: $MESSAGE" >&2
    echo "[bake] inspect /var/log/autoqa-model-bake.log on $INSTANCE_ID via SSM" >&2
    exit 1
  fi
  if (( minute % 5 == 0 )); then
    echo "[bake] still running (${minute}m): status=${STATUS:-None} message=${MESSAGE:-None}"
  fi
  sleep 60
done

FINAL_STATUS="$(aws_cli ec2 describe-instances \
  --instance-ids "$INSTANCE_ID" \
  --query 'Reservations[0].Instances[0].Tags[?Key==`AutoQAModelBakeStatus`].Value | [0]' \
  --output text)"
if [[ "$FINAL_STATUS" != "done" ]]; then
  echo "[bake] ERROR: timed out waiting for model bake to complete" >&2
  exit 1
fi

aws_cli ec2 wait instance-stopped --instance-ids "$INSTANCE_ID"

echo "[bake] creating AMI: $AMI_NAME"
AMI_ID="$(aws_cli ec2 create-image \
  --instance-id "$INSTANCE_ID" \
  --name "$AMI_NAME" \
  --description "AutoQA AI GPU worker AMI with model set $MODEL_SET under $MODEL_ROOT" \
  --query ImageId \
  --output text)"

aws_cli ec2 create-tags \
  --resources "$AMI_ID" \
  --tags \
    "Key=Name,Value=$AMI_NAME" \
    "Key=Purpose,Value=autoqa-ai-model-cache" \
    "Key=ModelSet,Value=$MODEL_SET" \
    "Key=GemmaModelId,Value=$GEMMA_MODEL_ID" \
    "Key=QwenFp8ModelId,Value=$QWEN_FP8_MODEL_ID" \
    "Key=QwenBf16ModelId,Value=$QWEN_BF16_MODEL_ID" \
    "Key=QwenModelId,Value=$QWEN_MODEL_ID"

aws_cli ec2 wait image-available --image-ids "$AMI_ID"

if [[ "$TERMINATE_BAKE_INSTANCE" == "1" ]]; then
  echo "[bake] terminating temporary instance $INSTANCE_ID"
  aws_cli ec2 terminate-instances --instance-ids "$INSTANCE_ID" >/dev/null
fi

if [[ "$UPDATE_TFVARS" == "1" ]]; then
  echo "[bake] updating $TFVARS_FILE for MODEL_PROFILE=$MODEL_PROFILE"
  "${PYTHON_CMD[@]}" - "$TFVARS_FILE" "$AMI_ID" "$MODEL_PROFILE" "$GEMMA_MODEL_ID" "$QWEN_MODEL_ID" <<'PY'
import re
import sys
from pathlib import Path

tfvars_path = Path(sys.argv[1])
ami_id = sys.argv[2]
profile = sys.argv[3]
gemma_model_id = sys.argv[4]
qwen_model_id = sys.argv[5]

if profile == "qwen":
  values = {
    "ai_gpu_ami_id": f'"{ami_id}"',
    "ai_model_s3_uri": '""',
    "ai_base_model_id": f'"{qwen_model_id}"',
    "ai_base_model_path": '"/models/qwen3-8b-bf16"',
    "ai_lora_path": '"/models/no-lora"',
    "ai_use_vllm_lora": 'false',
  }
else:
  values = {
    "ai_gpu_ami_id": f'"{ami_id}"',
    "ai_model_s3_uri": '""',
    "ai_base_model_id": f'"{gemma_model_id}"',
    "ai_base_model_path": '"/models/gemma-base"',
    "ai_lora_path": '"/models/lora"',
    "ai_use_vllm_lora": 'true',
  }

lines = tfvars_path.read_text(encoding="utf-8").splitlines(keepends=True)
seen = set()
out = []

for line in lines:
  replaced = False
  for key, value in values.items():
    if re.match(rf"^\s*#?\s*{re.escape(key)}\s*=", line):
      out.append(f"{key:<20}= {value}\n")
      seen.add(key)
      replaced = True
      break
  if not replaced:
    out.append(line)

missing = [key for key in values if key not in seen]
if missing:
  if out and not out[-1].endswith("\n"):
    out[-1] += "\n"
  out.append("\n# AI prebaked model AMI\n")
  for key in missing:
    out.append(f"{key:<20}= {values[key]}\n")

tfvars_path.write_text("".join(out), encoding="utf-8")
PY
fi

cat <<EOF

[bake] AMI is ready: $AMI_ID

MODEL_PROFILE=$MODEL_PROFILE
UPDATE_TFVARS=$UPDATE_TFVARS

Add this to infra/terraform/main/terraform.tfvars:

ai_gpu_ami_id      = "$AMI_ID"
ai_model_s3_uri    = ""
ai_base_model_path = "/models/gemma-base"
ai_lora_path       = "/models/lora"

For Qwen3-8B-BF16 instead, use:

ai_gpu_ami_id      = "$AMI_ID"
ai_model_s3_uri    = ""
ai_base_model_id   = "$QWEN_MODEL_ID"
ai_base_model_path = "/models/qwen3-8b-bf16"
ai_lora_path       = "/models/no-lora"
ai_use_vllm_lora   = false

Then run:
  cd infra/terraform/main
  terraform apply
EOF