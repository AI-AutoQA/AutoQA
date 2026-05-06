# Vertex Custom Job: 장기 실행 추론 워커 (envsubst 템플릿)
# - 시작 시 worker.py 를 GCS에서 받아 실행
# - GCS queue 폴링하며 추론 처리
# - IDLE_TIMEOUT_SEC 동안 idle 이면 자기 자신 종료 (비용 절감)
# - FLEX_START 라 무료 tier 에서도 동작 (DWS 풀 사용)
#
# 변수: ${GCS_BUCKET}, ${VERTEX_IMAGE_URI} 는 start_worker.sh 가 envsubst 로 치환.
workerPoolSpecs:
  - machineSpec:
      # A100 40GB. L4 시도했으나 Vertex AI 내 L4 quota = 0 (별도 풀)으로 차단됨.
      # A100은 학습 때부터 검증된 FLEX_START 경로.
      machineType: a2-highgpu-1g
      acceleratorType: NVIDIA_TESLA_A100
      acceleratorCount: 1
    diskSpec:
      bootDiskType: pd-ssd
      bootDiskSizeGb: 200
    replicaCount: 1
    containerSpec:
      imageUri: ${VERTEX_IMAGE_URI}
      env:
        - name: BUCKET
          value: "${GCS_BUCKET}"
        - name: MODEL_PFX
          # Qwen3-8B stage A merged. 다른 모델로 바꾸려면 이 prefix 만 변경.
          value: "outputs/qwen3-stage-a-v1/merged_model/"
        - name: MAX_NEW_TOKENS
          value: "6144"
        - name: IDLE_TIMEOUT_SEC
          value: "7200"   # 2시간 (작업 세션 동안 워커 유지하여 큐 대기 줄임)
        - name: POLL_SEC
          value: "5"
        - name: PYTHONUNBUFFERED
          value: "1"
      command:
        - "bash"
        - "-c"
      args:
        # 컨테이너에 gcloud SDK가 없으므로 google-cloud-storage Python SDK로 worker.py 다운로드.
        # 부트스트랩 시간 ~10초.
        - |
          set -e
          pip install -q google-cloud-storage
          python -c "from google.cloud import storage; storage.Client().bucket('${GCS_BUCKET}').blob('inference/worker.py').download_to_filename('/tmp/worker.py')"
          exec python /tmp/worker.py
scheduling:
  strategy: FLEX_START
  maxWaitDuration: 86400s
