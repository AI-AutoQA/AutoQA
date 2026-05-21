import { normalizePlaywrightError } from '../errors/normalizePlaywrightError.js';
import { ERROR_CODES } from '../errors/errorCodes.js';

const MAX_WAIT_FOR_TIMEOUT_MS = 60_000;

export async function executeWaitForStep(page, step, _state, _elementMap, policy, locator) {
  const waitFor = step.waitFor ?? {};
  const kind    = waitFor.kind    ?? 'timeout';
  const ms      = waitFor.ms      ?? 1000;
  const timeout = step.timeoutMs  ?? policy.timeoutMs ?? ms + 5000;

  if (!Number.isInteger(ms) || ms < 0 || ms > MAX_WAIT_FOR_TIMEOUT_MS) {
    return {
      status: 'failed',
      errorCode: ERROR_CODES.TIMEOUT,
      error: `waitFor.ms는 0 이상 ${MAX_WAIT_FOR_TIMEOUT_MS} 이하의 정수여야 합니다.`,
      logs: [],
    };
  }

  try {
    if (kind === 'timeout') {
      await page.waitForTimeout(ms);
    } else if (locator) {
      await locator.waitFor({ state: kind, timeout });
    } else {
      await page.waitForTimeout(ms);
    }
    return { status: 'passed', logs: [] };
  } catch (e) {
    const { code, message } = normalizePlaywrightError(e);
    return { status: 'failed', errorCode: code, error: message, logs: [message] };
  }
}
