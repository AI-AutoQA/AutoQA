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
 * Fetch and parse a credential secret stored by Backend (CredentialVaultService).
 * Returns null if secretRef is empty/missing or fetch fails (auth-flow fall-back).
 *
 * @param {string|null|undefined} secretRef - secret name, e.g. "autoqa/credentials/<reportId>"
 * @returns {Promise<{ username: string, password: string, loginUrl?: string } | null>}
 */
export async function fetchCredentialSecret(secretRef) {
  if (!secretRef) return null;
  try {
    const resp = await secretsClient.send(new GetSecretValueCommand({ SecretId: secretRef }));
    if (!resp.SecretString) return null;
    return JSON.parse(resp.SecretString);
  } catch (err) {
    console.warn(`[SECRETS] failed to fetch ${secretRef}: ${err.message}`);
    return null;
  }
}
