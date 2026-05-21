import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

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

const secretsClient = new SecretsManagerClient(clientOptions);

/**
 * Secrets Manager error names that are safe to retry.
 * ResourceNotFoundException is included because SM has a brief multi-AZ propagation
 * window after createSecret() — the SQS message can reach the worker before the
 * secret is readable from the worker's availability zone.
 */
const RETRYABLE_ERRORS = new Set([
  'ResourceNotFoundException',
  'ThrottlingException',
  'InternalServiceError',
]);

/**
 * Fetch and parse a credential secret stored by Backend (CredentialVaultService).
 * Retries up to maxAttempts times on transient / propagation errors.
 * Returns null if secretRef is empty/missing or all attempts fail (auth-flow fall-back).
 *
 * @param {string|null|undefined} secretRef   - secret name, e.g. "autoqa/credentials/<reportId>"
 * @param {{ maxAttempts?: number, baseDelayMs?: number }} [opts]
 * @returns {Promise<{ username: string, password: string, loginUrl?: string } | null>}
 */
export async function fetchCredentialSecret(secretRef, { maxAttempts = 4, baseDelayMs = 300 } = {}) {
  if (!secretRef) return null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const resp = await secretsClient.send(new GetSecretValueCommand({ SecretId: secretRef }));
      if (!resp.SecretString) return null;
      return JSON.parse(resp.SecretString);
    } catch (err) {
      if (attempt < maxAttempts && RETRYABLE_ERRORS.has(err.name)) {
        const delay = baseDelayMs * attempt;
        console.warn(`[SECRETS] fetch attempt ${attempt}/${maxAttempts} failed (${err.name}), retrying in ${delay}ms…`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      console.warn(`[SECRETS] failed to fetch ${secretRef}: ${err.message}`);
      return null;
    }
  }

  return null;
}
