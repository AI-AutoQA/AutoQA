/**
 * src/worker.js
 *
 * Long-polls an AWS SQS job queue and dispatches received jobs to runJob().
 * Started conditionally from src/main.js when SQS_QUEUE_URL is set.
 *
 * All status / progress reporting flows through Redis (see redisReporter.js).
 * The worker NEVER calls back to the backend over HTTP or SQS — the backend
 * polls / subscribes Redis to learn about job state changes.
 *
 * Lifecycle (designed for ASG-managed EC2 that lives ~1 hour):
 *   - WORKER_MAX_RUNTIME_MS  : hard upper bound; process exits 0 when reached.
 *   - WORKER_IDLE_TIMEOUT_MS : exits 0 after N ms with no messages received.
 *   - SIGTERM / SIGINT       : graceful shutdown via stopPolling().
 *
 * Both timeouts are optional (0 / unset = disabled).
 */

import {
  SQSClient,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} from '@aws-sdk/client-sqs';
import { runJob } from './jobRunner.js';

const SQS_QUEUE_URL    = process.env.SQS_QUEUE_URL;
const AWS_REGION       = process.env.AWS_REGION || 'ap-northeast-2';
const AWS_ENDPOINT     = process.env.AWS_ENDPOINT_URL;
const MAX_RUNTIME_MS   = parseInt(process.env.WORKER_MAX_RUNTIME_MS  || '0', 10);
const IDLE_TIMEOUT_MS  = parseInt(process.env.WORKER_IDLE_TIMEOUT_MS || '0', 10);

const sqsClient = new SQSClient({
  region: AWS_REGION,
  ...(AWS_ENDPOINT ? { endpoint: AWS_ENDPOINT } : {}),
  credentials: {
    accessKeyId:     process.env.AWS_ACCESS_KEY_ID     || 'test',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'test',
  },
});

let shuttingDown = false;

export async function poll() {
  if (!SQS_QUEUE_URL) {
    throw new Error('SQS_QUEUE_URL 환경변수가 설정되지 않았습니다.');
  }
  console.log('[SQS] 폴링 시작:', SQS_QUEUE_URL);
  if (MAX_RUNTIME_MS  > 0) console.log(`[SQS] 최대 실행 시간: ${MAX_RUNTIME_MS}ms`);
  if (IDLE_TIMEOUT_MS > 0) console.log(`[SQS] idle 종료 임계: ${IDLE_TIMEOUT_MS}ms`);

  const startedAt = Date.now();
  let lastMessageAt = Date.now();

  while (!shuttingDown) {
    // ── ASG lifecycle: hard runtime cap ────────────────────────────────────
    if (MAX_RUNTIME_MS > 0 && Date.now() - startedAt >= MAX_RUNTIME_MS) {
      console.log('[SQS] WORKER_MAX_RUNTIME_MS 도달 — 종료');
      break;
    }
    // ── ASG lifecycle: idle scale-in ───────────────────────────────────────
    if (IDLE_TIMEOUT_MS > 0 && Date.now() - lastMessageAt >= IDLE_TIMEOUT_MS) {
      console.log('[SQS] WORKER_IDLE_TIMEOUT_MS 도달 (수신 메시지 없음) — 종료');
      break;
    }

    try {
      const response = await sqsClient.send(
        new ReceiveMessageCommand({
          QueueUrl:            SQS_QUEUE_URL,
          MaxNumberOfMessages: 1,
          WaitTimeSeconds:     20,
        })
      );

      if (shuttingDown) break;

      const messages = response.Messages || [];
      if (messages.length > 0) lastMessageAt = Date.now();

      for (const message of messages) {
        console.log('[SQS] 메시지 수신:', message.MessageId);

        let job;
        try {
          job = JSON.parse(message.Body);
        } catch {
          console.error('[SQS] 메시지 파싱 실패, 삭제 후 계속 진행');
          await deleteMessage(message.ReceiptHandle);
          continue;
        }

        try {
          await runJob(job);
        } catch (e) {
          console.error('[WORKER] 잡 실행 오류:', e.message);
        } finally {
          await deleteMessage(message.ReceiptHandle);
          lastMessageAt = Date.now();
        }
      }
    } catch (e) {
      if (shuttingDown) break;
      console.error('[SQS] 폴링 오류:', e.message);
      await sleep(5_000);
    }
  }

  console.log('[SQS] 폴링 종료');
}

export function stopPolling() {
  shuttingDown = true;
}

async function deleteMessage(receiptHandle) {
  try {
    await sqsClient.send(
      new DeleteMessageCommand({
        QueueUrl:      SQS_QUEUE_URL,
        ReceiptHandle: receiptHandle,
      })
    );
  } catch (e) {
    console.error('[SQS] 메시지 삭제 실패:', e.message);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
