import { ERROR_CODES } from '../errors/errorCodes.js';
import { normalizePlaywrightError } from '../errors/normalizePlaywrightError.js';
import { waitForIntroMedia } from '../runtime/waitForIntroMedia.js';

/**
 * Navigate to a URL, resolving relative paths against the policy baseURL.
 * Blocks external navigation when the safety policy requires it.
 *
 * After a successful navigation, also waits for any prominent intro/splash
 * `<video>` to finish so the next step doesn't fire on a covered UI.
 *   - step.waitForIntroMedia    (default: true) — disable per-step if needed
 *   - step.introMediaMaxWaitMs  (default: uses waitForPageReady internal default)
 *   - step.introOverlay         (optional) pageReadiness.introOverlay from analysis
 *                               report — when present:false, skips overlay detection
 *                               and uses faster PHASE B thresholds.
 */
export async function executeGotoStep(page, step, _state, _elementMap, policy) {
  const rawUrl    = step.url ?? '/';
  const baseURL   = policy.baseURL ?? '';
  const resolved  = rawUrl.startsWith('http') ? rawUrl : baseURL + rawUrl;
  const timeout   = step.timeoutMs ?? 30000;
  const profile   = policy?.executionProfile === 'deep' ? 'deep' : 'fast';
  const waitUntil = step.waitUntil ?? (profile === 'deep' ? 'load' : 'domcontentloaded');

  if (rawUrl.startsWith('http') && !policy.safety?.allowExternalNavigation) {
    const targetHost = hostnameOf(resolved);
    const baseHost   = hostnameOf(baseURL || 'http://localhost');
    if (targetHost && baseHost && targetHost !== baseHost) {
      return {
        status:    'failed',
        errorCode: ERROR_CODES.NAVIGATION_BLOCKED,
        error:     `External navigation to "${resolved}" is blocked by safety policy`,
        logs:      [],
      };
    }
  }

  try {
    await page.goto(resolved, { timeout, waitUntil });

    // After navigation, wait until the page has actually rendered its real
    // UI (visible text content has appeared and stabilized). This handles
    // intro/splash screens whose dismissal triggers the actual hydration.
    // Disabled with `step.waitForIntroMedia: false`. Always non-fatal.
    let readyInfo = null;
    if (step.waitForIntroMedia !== false) {
      const waitOpts = {};
      // Only forward maxWaitMs if explicitly set on the step — otherwise let
      // waitForPageReady use its own default (10 s).
      if (step.introMediaMaxWaitMs != null) {
        waitOpts.maxWaitMs = step.introMediaMaxWaitMs;
      } else if (profile !== 'deep' && step.introOverlay?.present === false) {
        waitOpts.maxWaitMs = Math.max(0, Number(policy?.pageReadyNoIntroMaxWaitMs ?? 2500) || 0);
      }
      // Forward introOverlay hint from analysis report so pages without an
      // intro (e.g. Naver) skip PHASE A entirely and use fast PHASE B.
      if (step.introOverlay != null) waitOpts.introOverlay = step.introOverlay;
      readyInfo = await waitForIntroMedia(page, waitOpts).catch(() => null);
    }

    const logs = [];
    if (readyInfo) {
      logs.push(
        readyInfo.ready
          ? `페이지 ready 까지 ${readyInfo.waitedMs}ms 대기${readyInfo.skippedByButton ? ' (Skip 클릭)' : ''}`
          : `페이지 ready 대기 타임아웃 (${readyInfo.waitedMs}ms, ${readyInfo.reason})`,
      );
    }

    return {
      status: 'passed',
      logs,
      extra: {
        navigatedTo: page.url(),
        pageReady:   readyInfo ?? undefined,
      },
    };
  } catch (e) {
    const { code, message } = normalizePlaywrightError(e);
    return { status: 'failed', errorCode: code, error: message, logs: [message] };
  }
}

function hostnameOf(url) {
  try { return new URL(url).hostname; } catch { return null; }
}
