import { SendMessageCommand } from '@aws-sdk/client-sqs';

import { sqsClient } from '../infra/sqsClient.js';

const RESULT_QUEUE_URL = process.env.RESULT_QUEUE_URL || process.env.SQS_RESULT_QUEUE_URL;

let missingQueueLogged = false;

export async function publishResultEvent(event) {
  if (!RESULT_QUEUE_URL) {
    if (!missingQueueLogged) {
      console.log('[RESULT] RESULT_QUEUE_URL 미설정 - 결과 SQS 발행은 비활성화됩니다.');
      missingQueueLogged = true;
    }
    return;
  }

  const payload = {
    eventVersion: '1.0',
    producer: 'playwright-worker',
    emittedAt: new Date().toISOString(),
    ...event,
  };

  await sqsClient.send(
    new SendMessageCommand({
      QueueUrl: RESULT_QUEUE_URL,
      MessageBody: JSON.stringify(payload),
    })
  );

  console.log(`[RESULT] ${payload.eventType || 'EVENT'} 발행: ${payload.jobId || '-'}`);
}
