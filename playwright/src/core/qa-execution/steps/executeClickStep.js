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
const POST_CLICK_OBSERVATION_GRACE_MS = 1000;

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
export async function executeClickStep(page, step, state, _elementMap, policy, locator) {
  if (!locator) {
    return noLocator('click');
  }

  const nodeId  = step.targetRef?.nodeId ?? null;
  const timeout = step.timeoutMs ?? 10000;
  const actionTimeout = Math.max(1000, timeout - POST_CLICK_OBSERVATION_GRACE_MS);

  const actionability = await inspectClickTarget(locator, timeout);
  if (actionability?.tagName === 'form') {
    return {
      status:    'failed',
      errorCode: ERROR_CODES.ASSERTION_FAILED,
      error:     'form 요소는 click target으로 실행하지 않습니다. 입력 필드 press Enter 또는 명시적인 submit button을 사용해야 합니다.',
      logs:      [`[target] form click blocked${actionability.id ? ` id=${actionability.id}` : ''}${actionability.name ? ` name=${actionability.name}` : ''}`],
    };
  }

  await autoCapturePre(locator, nodeId, state, timeout);

  // ── 새 탭/팝업 감지: 클릭 전 병렬 등록 ───────────────────────────────
  // target="_blank" 링크나 window.open() 으로 새 탭이 열릴 수 있다.
  // 클릭 전에 promise 를 등록하고 짧게 대기해서, 새 탭이 떴다면 캡처한다.
  // 새 탭은 닫고 URL 만 로그로 남긴다 (현재 시나리오 흐름은 원래 페이지에서 계속).
  const context = page.context();
  const urlBefore = page.url();
  const popupPromise = context.waitForEvent('page', { timeout: 1500 }).catch(() => null);
  const fileOpenPromise = waitForDocumentFileOpen(page, context, timeout);

  try {
    await locator.click({ timeout: actionTimeout });
    await settleAfterClickIfNeeded(page, step, policy, urlBefore);

    const popupResult = await _handlePopupIfAny(popupPromise, state, step, actionability);
    return { status: 'passed', logs: popupResult.logs, popupInfo: popupResult.popupInfo };
  } catch (e) {
    const rawMsg = e?.message ?? String(e);
    const [popupResult, fileOpenResult] = await Promise.all([
      _handlePopupIfAny(popupPromise, state, step, actionability),
      fileOpenPromise,
    ]);
    const fileOpenPartial = buildDocumentFileOpenPartial(fileOpenResult, popupResult, rawMsg, state, step);
    if (fileOpenPartial) return fileOpenPartial;
    if (popupResult.popupInfo?.opened) {
      return {
        status: 'retried_then_passed',
        errorCode: null,
        error: null,
        logs: [
          ...popupResult.logs,
          `[partial] click이 완료되기 전에 예외가 발생했지만 popup이 열렸습니다: ${rawMsg.split('\n')[0]}`,
        ],
        popupInfo: popupResult.popupInfo,
      };
    }

    const inputFocusPartial = await buildInputFocusPartial(locator, actionability, rawMsg);
    if (inputFocusPartial) return inputFocusPartial;

    // 오버레이/팝업 차단 감지 → 닫고 재시도
    if (isInterceptError(rawMsg)) {
      const { dismissed, method } = await dismissOverlay(page);

      if (dismissed) {
        try {
          await locator.click({ timeout: actionTimeout });
          await settleAfterClickIfNeeded(page, step, policy, urlBefore);
          const popupResult = await _handlePopupIfAny(popupPromise, state, step, actionability);
          return {
            status: 'passed',
            logs:   [`[overlay] 팝업 닫은 후 재시도 성공 (방법: ${method})`, ...popupResult.logs],
            popupInfo: popupResult.popupInfo,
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

        const inputFocusPartial = await buildInputFocusPartial(locator, actionability, rawMsg);
        if (inputFocusPartial) return inputFocusPartial;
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

function waitForDocumentFileOpen(page, context, timeout) {
  const eventTimeout = Math.min(Math.max(timeout, 2500), 7000);
  const requestPromise = context.waitForEvent('request', {
    timeout: eventTimeout,
    predicate: request => isDocumentFileUrl(request.url()),
  }).then(request => ({ kind: 'request', url: request.url() })).catch(() => null);

  const downloadPromise = page.waitForEvent('download', { timeout: eventTimeout })
    .then(download => ({
      kind: 'download',
      url: download.url(),
      suggestedFilename: download.suggestedFilename(),
    }))
    .catch(() => null);

  return Promise.race([requestPromise, downloadPromise]);
}

async function settleAfterClickIfNeeded(page, step, policy, urlBefore) {
  const profile = policy?.executionProfile === 'deep' ? 'deep' : 'fast';
  if (profile === 'deep') {
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
    return;
  }

  const hasNavigationSignal = (step.expectedSignals ?? []).some(signal => {
    const type = String(signal?.type ?? '');
    return type === 'urlChanged'
      || type === 'urlChangedOptional'
      || type === 'networkRequest'
      || type === 'popupOpened'
      || type === 'popupUrlContains';
  });
  const urlChanged = urlBefore && page.url() !== urlBefore;
  if (!hasNavigationSignal && !urlChanged) return;

  const timeout = Math.max(0, Number(policy?.clickPostNavSettleMs ?? 700) || 0);
  if (timeout <= 0) return;
  await Promise.race([
    page.waitForLoadState('domcontentloaded', { timeout }).catch(() => null),
    page.waitForURL(url => url.href !== urlBefore, { timeout }).catch(() => null),
    page.waitForTimeout(timeout).then(() => null).catch(() => null),
  ]).catch(() => {});
}

function buildDocumentFileOpenPartial(fileOpenResult, popupResult, rawMsg, state, step) {
  if (!fileOpenResult?.url) return null;
  const fileInfo = recordDocumentFileOpen(state, step, fileOpenResult);
  const popupInfo = popupResult.popupInfo ?? recordPopup(state, step, fileInfo.url);
  popupInfo.url = isAmbiguousPopupUrl(popupInfo.url) ? fileInfo.url : popupInfo.url;
  popupInfo.fileOpen = true;

  return {
    status: 'retried_then_passed',
    errorCode: null,
    error: null,
    logs: [
      ...(popupResult.logs ?? []),
      `[file] ${fileInfo.kind} 감지 → URL: ${fileInfo.url}${fileInfo.suggestedFilename ? ` (${fileInfo.suggestedFilename})` : ''}`,
      `[partial] click이 완료되기 전에 예외가 발생했지만 문서 파일이 열렸습니다: ${rawMsg.split('\n')[0]}`,
    ],
    popupInfo,
    fileInfo,
  };
}

function isDocumentFileUrl(url) {
  return /\.(pdf|hwp|hwpx|zip|xlsx?|docx?|pptx?)(?:[?#].*)?$/i.test(String(url ?? ''));
}

function isAmbiguousPopupUrl(url) {
  const value = String(url ?? '');
  return !value || value === ':' || value === 'about:blank' || value.startsWith('chrome-error://');
}

function recordDocumentFileOpen(state, step, fileOpenResult) {
  const fileInfo = {
    opened: true,
    kind: fileOpenResult.kind,
    url: fileOpenResult.url,
    suggestedFilename: fileOpenResult.suggestedFilename ?? null,
    stepId: step.stepId ?? null,
    observedAt: Date.now(),
  };
  state?.setRuntime?.('_lastFileOpen', fileInfo);
  state?.setRuntime?.('_lastPopup', {
    opened: true,
    url: fileInfo.url,
    stepId: step.stepId ?? null,
    observedAt: fileInfo.observedAt,
    fileOpen: true,
  });
  return fileInfo;
}

/**
 * 클릭으로 새 탭이 열렸는지 확인하고, 열렸다면 URL 만 기록 후 닫는다.
 * 시나리오 흐름은 원래 페이지를 유지한다.
 */
async function _handlePopupIfAny(popupPromise, state, step, actionability = null) {
  const popup = await popupPromise;
  if (!popup) return { logs: [], popupInfo: null };
  const intendedUrl = actionability?.href ?? actionability?.closestHref ?? null;
  try {
    await popup.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => {});
    const popupUrl = popup.url();
    const popupInfo = recordPopup(state, step, popupUrl, {
      intendedUrl,
      targetText: actionability?.text ?? null,
    });
    await popup.close().catch(() => {});
    const intendedLog = intendedUrl && isAmbiguousPopupUrl(popupUrl) ? `, intended=${intendedUrl}` : '';
    return { logs: [`[popup] 새 탭 감지 → URL: ${popupUrl}${intendedLog} (자동 닫음)`], popupInfo };
  } catch {
    try { await popup.close(); } catch { /* ignore */ }
    const popupInfo = recordPopup(state, step, null, {
      intendedUrl,
      targetText: actionability?.text ?? null,
    });
    return { logs: ['[popup] 새 탭 감지 (URL 확인 실패, 자동 닫음)'], popupInfo };
  }
}

async function inspectClickTarget(locator, timeout) {
  return locator.evaluate(el => ({
    tagName:     String(el.tagName || '').toLowerCase(),
    id:          el.getAttribute('id') || '',
    name:        el.getAttribute('name') || '',
    type:        el.getAttribute('type') || '',
    role:        el.getAttribute('role') || '',
    href:        el.href || el.getAttribute('href') || '',
    closestHref: el.closest?.('a[href]')?.href || '',
    text:        (el.innerText || el.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 160),
  }), undefined, { timeout: Math.min(timeout, 3000) }).catch(() => null);
}

function recordPopup(state, step, url, extra = {}) {
  const popupInfo = {
    opened: true,
    url: url ?? null,
    intendedUrl: extra.intendedUrl ?? null,
    targetText: extra.targetText ?? null,
    stepId: step.stepId ?? null,
    observedAt: Date.now(),
  };
  state?.setRuntime?.('_lastPopup', popupInfo);
  return popupInfo;
}

async function buildInputFocusPartial(locator, actionability, rawMsg) {
  if (!isTextEntryTarget(actionability)) return null;
  const focused = await locator.evaluate(el => {
    if (typeof el.focus !== 'function') return false;
    el.focus();
    return document.activeElement === el;
  }, undefined, { timeout: 500 }).catch(() => false);
  if (!focused) return null;
  return {
    status: 'retried_then_passed',
    errorCode: null,
    error: null,
    logs: [
      `[partial] click target이 텍스트 입력 요소(${describeActionability(actionability)})로 해석되어 click timeout 대신 focus 성공으로 처리했습니다.`,
      `[partial] 원래 click 오류: ${rawMsg.split('\n')[0]}`,
    ],
  };
}

function isTextEntryTarget(actionability) {
  if (!actionability) return false;
  const tagName = String(actionability.tagName ?? '').toLowerCase();
  if (tagName === 'textarea') return true;
  if (tagName !== 'input') return false;
  const type = String(actionability.type ?? '').toLowerCase();
  return !type || ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(type);
}

function describeActionability(actionability) {
  const parts = [actionability.tagName];
  if (actionability.type) parts.push(`type=${actionability.type}`);
  if (actionability.id) parts.push(`#${actionability.id}`);
  if (actionability.name) parts.push(`name=${actionability.name}`);
  return parts.filter(Boolean).join(' ');
}
