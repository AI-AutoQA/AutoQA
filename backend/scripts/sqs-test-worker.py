"""
SQS 병렬 처리 테스트용 더미 워커.

사용법:
  python sqs-test-worker.py <queue_name> <worker_id>

예:
  python sqs-test-worker.py qa-analysis-queue W1
  python sqs-test-worker.py qa-execute-queue W1

의존성:
  pip install boto3
"""
import boto3
import json
import sys
import time
from datetime import datetime

if len(sys.argv) < 3:
    print("사용법: python sqs-test-worker.py <queue_name> <worker_id>")
    sys.exit(1)

QUEUE_NAME = sys.argv[1]
WORKER_ID = sys.argv[2]
QUEUE_URL = f"http://localhost:4566/000000000000/{QUEUE_NAME}"
PROCESS_SECONDS = 3

sqs = boto3.client(
    'sqs',
    endpoint_url='http://localhost:4566',
    region_name='ap-northeast-2',
    aws_access_key_id='test',
    aws_secret_access_key='test'
)

def log(msg):
    now = datetime.now().strftime('%H:%M:%S.%f')[:-3]
    print(f"[{now}] [{WORKER_ID}] {msg}", flush=True)

log(f"시작 - 큐: {QUEUE_NAME}")
while True:
    try:
        resp = sqs.receive_message(
            QueueUrl=QUEUE_URL,
            MaxNumberOfMessages=1,
            WaitTimeSeconds=5,
            VisibilityTimeout=30,
        )
    except Exception as e:
        log(f"수신 에러: {e}")
        time.sleep(2)
        continue

    msgs = resp.get('Messages', [])
    if not msgs:
        continue

    for msg in msgs:
        try:
            body = json.loads(msg['Body'])
        except Exception:
            body = msg['Body']
        log(f"수신: {body}")
        time.sleep(PROCESS_SECONDS)
        sqs.delete_message(
            QueueUrl=QUEUE_URL,
            ReceiptHandle=msg['ReceiptHandle']
        )
        log(f"완료")
