'use strict';

require('dotenv').config();

const { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } = require('@aws-sdk/client-sqs');
const { runJob } = require('./runner');

const SQS_QUEUE_URL   = process.env.SQS_QUEUE_URL;
const AWS_REGION      = process.env.AWS_REGION || 'ap-northeast-2';
const AWS_ENDPOINT    = process.env.AWS_ENDPOINT_URL;

const sqsClient = new SQSClient({
  region: AWS_REGION,
  ...(AWS_ENDPOINT ? { endpoint: AWS_ENDPOINT } : {}),
  credentials: {
    accessKeyId:     process.env.AWS_ACCESS_KEY_ID     || 'test',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'test',
  },
});

// 그레이스풀 셧다운 플래그
let shuttingDown = false;

/**
 * SQS 롱 폴링 루프를 시작한다.
 * SIGTERM / SIGINT 수신 시 shuttingDown 플래그로 루프를 종료한다.
 */
async function poll() {
  if (!SQS_QUEUE_URL) {
    throw new Error('SQS_QUEUE_URL 환경변수가 설정되지 않았습니다.');
  }
  console.log('[SQS] 폴링 시작:', SQS_QUEUE_URL);

  while (!shuttingDown) {
    try {
      const response = await sqsClient.send(
        new ReceiveMessageCommand({
          QueueUrl:            SQS_QUEUE_URL,
          MaxNumberOfMessages: 1,
          WaitTimeSeconds:     20, // 롱 폴링
        })
      );

      if (shuttingDown) break;

      for (const message of response.Messages || []) {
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

function stopPolling() {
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

module.exports = { poll, stopPolling };


module.exports = { poll };
