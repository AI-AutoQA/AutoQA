import { SendMessageCommand } from '@aws-sdk/client-sqs';

import { sqsClient } from '../infra/sqsClient.js';

const RESULT_QUEUE_URL = process.env.RESULT_QUEUE_URL || process.env.SQS_RESULT_QUEUE_URL;

const RESULT_QUEUE_BY_JOB_TYPE = {
  PAGE_ANALYSIS:
    process.env.PAGE_ANALYSIS_RESULT_QUEUE_URL ||
    process.env.SQS_PAGE_ANALYSIS_RESULT_QUEUE_URL ||
    RESULT_QUEUE_URL,
  QA_EXECUTE:
    process.env.EXECUTE_RESULT_QUEUE_URL ||
    process.env.SQS_EXECUTE_RESULT_QUEUE_URL ||
    RESULT_QUEUE_URL,
};

let missingQueueLogged = false;

export async function publishResultEvent(event) {
  const queueUrl = RESULT_QUEUE_BY_JOB_TYPE[event?.jobType] || RESULT_QUEUE_URL;

  if (!queueUrl) {
    if (!missingQueueLogged) {
      console.log('[RESULT] result queue URL 미설정 - 결과 SQS 발행은 비활성화됩니다.');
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
      QueueUrl: queueUrl,
      MessageBody: JSON.stringify(payload),
    })
  );

  console.log(`[RESULT] ${payload.eventType || 'EVENT'} 발행: ${payload.jobId || '-'}`);
}
