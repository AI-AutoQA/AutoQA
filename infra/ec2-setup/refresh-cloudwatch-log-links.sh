#!/usr/bin/env bash
set -euo pipefail

LOG_DIR="/var/log/autoqa"

link_container_log() {
  local container_name="$1"
  local link_name="$2"
  local container_id
  local log_path

  container_id="$(docker inspect -f '{{.Id}}' "$container_name")"
  log_path="/var/lib/docker/containers/${container_id}/${container_id}-json.log"

  if [[ ! -f "$log_path" ]]; then
    echo "log file not found for ${container_name}: ${log_path}" >&2
    return 1
  fi

  ln -sfn "$log_path" "${LOG_DIR}/${link_name}"
}

mkdir -p "$LOG_DIR"
link_container_log autoqa-backend-1 backend.log
link_container_log ec2-setup-jenkins-1 jenkins.log
