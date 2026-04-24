import { normalizePlaywrightError } from '../errors/normalizePlaywrightError.js';
import { ERROR_CODES }              from '../errors/errorCodes.js';
import { autoCapturePre }           from '../assertions/builtInMatchers.js';
import { dismissOverlay }           from './dismissOverlay.js';

/** 이 오류 메시지가 포함된 경우 오버레이 차단으로 판단합니다. */
const INTERCEPT_PATTERNS = [
  'intercepts pointer events',
  'element is not visible',
  'element is outside of the viewport',
  'element is covered by another',
];

function isInterceptError(msg) {
  return INTERCEPT_PATTERNS.some(p => msg.includes(p));
}

/**
 * Click a resolved element.
 *
 * Pre-click aria/text state is automatically captured for every click that has
 * a nodeId, enabling the `textOrAriaStateChanged` matcher in a later step.
 *
 * 팝업/모달 차단 감지 시:
 *   1. dismissOverlay()로 닫기 시도 (ESC → 닫기버튼 → 배경 클릭)
 *   2. 닫기 성공 시 300ms 대기 후 클릭 재시도 1회
 */
export async function executeClickStep(page, step, state, _elementMap, _policy, locator) {
  if (!locator) {
    return noLocator('click');
  }

  const nodeId  = step.targetRef?.nodeId ?? null;
  const timeout = step.timeoutMs ?? 10000;

  await autoCapturePre(locator, nodeId, state, timeout);

  // ── 새 탭/팝업 감지: 클릭 전 병렬 등록 ───────────────────────────────
  // target="_blank" 링크나 window.open() 으로 새 탭이 열릴 수 있다.
  // 클릭 전에 promise 를 등록하고 짧게 대기해서, 새 탭이 떴다면 캡처한다.
  // 새 탭은 닫고 URL 만 로그로 남긴다 (현재 시나리오 흐름은 원래 페이지에서 계속).
  const context = page.context();
  const popupPromise = context.waitForEvent('page', { timeout: 1500 }).catch(() => null);

  try {
    await locator.click({ timeout });
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});

    const popupLogs = await _handlePopupIfAny(popupPromise);
    return { status: 'passed', logs: popupLogs };
  } catch (e) {
    const rawMsg = e?.message ?? String(e);

    // 오버레이/팝업 차단 감지 → 닫고 재시도
    if (isInterceptError(rawMsg)) {
      const { dismissed, method } = await dismissOverlay(page);

      if (dismissed) {
        try {
          await locator.click({ timeout });
          await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
          const popupLogs = await _handlePopupIfAny(popupPromise);
          return {
            status: 'passed',
            logs:   [`[overlay] 팝업 닫은 후 재시도 성공 (방법: ${method})`, ...popupLogs],
          };
        } catch (e2) {
          // 재시도도 실패 → 원래 오버레이 오류로 반환
          const { code, message } = normalizePlaywrightError(e2);
          return {
            status:    'failed',
            errorCode: code,
            error:     `${message} (오버레이 닫기 후 재시도 실패)`,
            logs:      [`[overlay] 닫기 방법: ${method} → 재시도 후에도 실패`],
          };
        }
      }

      // 닫지 못한 경우
      const { code, message } = normalizePlaywrightError(e);
      return {
        status:    'failed',
        errorCode: code,
        error:     `${message} (오버레이 자동 닫기 실패)`,
        logs:      ['[overlay] ESC·닫기버튼·배경 클릭 시도했으나 팝업을 닫지 못했습니다.'],
      };
    }

    return fromError(e);
  }
}

function noLocator(type) {
  const msg = `Could not resolve element for "${type}" step`;
  return { status: 'failed', errorCode: ERROR_CODES.TARGET_NOT_FOUND, error: msg, logs: [msg] };
}

function fromError(e) {
  const { code, message } = normalizePlaywrightError(e);
  return { status: 'failed', errorCode: code, error: message, logs: [message] };
}

/**
 * 클릭으로 새 탭이 열렸는지 확인하고, 열렸다면 URL 만 기록 후 닫는다.
 * 시나리오 흐름은 원래 페이지를 유지한다.
 */
async function _handlePopupIfAny(popupPromise) {
  const popup = await popupPromise;
  if (!popup) return [];
  try {
    await popup.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => {});
    const popupUrl = popup.url();
    await popup.close().catch(() => {});
    return [`[popup] 새 탭 감지 → URL: ${popupUrl} (자동 닫음)`];
  } catch {
    try { await popup.close(); } catch { /* ignore */ }
    return ['[popup] 새 탭 감지 (URL 확인 실패, 자동 닫음)'];
  }
}
