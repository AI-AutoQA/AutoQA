import { SQSClient } from '@aws-sdk/client-sqs';

const AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2';
const AWS_ENDPOINT = process.env.AWS_ENDPOINT_URL;

const clientOptions = {
  region: AWS_REGION,
  ...(AWS_ENDPOINT
    ? {
        endpoint: AWS_ENDPOINT,
        credentials: {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'test',
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'test',
        },
      }
    : {}),
};

export const sqsClient = new SQSClient(clientOptions);
