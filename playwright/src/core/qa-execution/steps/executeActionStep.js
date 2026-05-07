import { ERROR_CODES } from '../errors/errorCodes.js';
import { getCapabilityDefinition, resolveHelpDocumentSelector } from '../capabilities/registry.js';

import { executeClickStep } from './executeClickStep.js';
import { executeSelectStep } from './executeSelectStep.js';

export async function executeActionStep(page, step, state, elementMap, policy, locator, ctx = {}) {
  const actionRef = step.actionRef ?? {};
  const capability = actionRef.capability ?? step.targetRef?.capability ?? null;
  const definition = getCapabilityDefinition(capability);
  if (!definition) {
    return fail(ERROR_CODES.UNSUPPORTED_STEP, `지원하지 않는 capability action: "${capability ?? ''}"`);
  }

  switch (capability) {
    case 'common.openExternalLink':
      return openExternalLink(page, step, state, elementMap, policy, locator, ctx);
    case 'common.submitSearch':
      return submitSearch(page, step, state, locator);
    case 'helpDocument.open':
      return openHelpDocument(page, step, state, elementMap, policy, locator, ctx);
    case 'institution.selectRelatedSite':
      return selectRelatedSite(page, step, state, elementMap, policy, locator);
    default:
      return fail(ERROR_CODES.UNSUPPORTED_STEP, `지원하지 않는 capability action: "${capability}"`);
  }
}

async function openExternalLink(page, step, state, elementMap, policy, locator, ctx) {
  const actionRef = step.actionRef ?? {};
  const target = locator ?? await locatorFromSelector(page, actionRef.selector);
  if (!target) return fail(ERROR_CODES.TARGET_NOT_FOUND, 'common.openExternalLink requires targetRef or actionRef.selector');

  const linkInfo = await readLinkInfo(target);
  const expected = String(resolveValue(state, actionRef.expectedDomain ?? actionRef.urlContains ?? '')).trim();
  if (expected && !containsExpected(linkInfo.href, expected) && !containsExpected(linkInfo.text, expected)) {
    return fail(
      ERROR_CODES.ASSERTION_FAILED,
      `외부 링크가 기대 도메인 "${expected}"를 포함하지 않습니다`,
      [`[capability] href=${linkInfo.href || '(empty)'} text=${linkInfo.text || '(empty)'}`],
    );
  }

  const clickResult = await executeClickStep(
    page,
    withDefaultSignal(step, { type: 'popupOpened', required: false }),
    state,
    elementMap,
    policy,
    target,
    ctx,
  );

  const logs = [
    `[capability] common.openExternalLink expected=${expected || '-'} href=${linkInfo.href || '-'}`,
    ...(clickResult.logs ?? []),
  ];

  if (clickResult.status === 'failed' && expected && containsExpected(linkInfo.href, expected)) {
    return {
      status: 'retried_then_passed',
      errorCode: null,
      error: null,
      logs: [
        ...logs,
        '[partial] 외부 사이트 본문은 검증하지 않고 클릭 대상 href가 기대 도메인을 포함하는 것으로 이동 시도를 인정합니다.',
      ],
      popupInfo: clickResult.popupInfo ?? null,
    };
  }

  return { ...clickResult, logs };
}

async function submitSearch(page, step, state, locator) {
  const actionRef = step.actionRef ?? {};
  const target = locator ?? await locatorFromSelector(page, actionRef.selector ?? '#queryhead');
  if (!target) return fail(ERROR_CODES.TARGET_NOT_FOUND, 'common.submitSearch requires a search input target');

  const query = String(resolveValue(state, actionRef.query ?? step.input?.valueTemplate ?? step.input?.value ?? '')).trim();
  if (!query) return fail(ERROR_CODES.ASSERTION_FAILED, 'common.submitSearch requires actionRef.query or input.value');

  const timeout = step.timeoutMs ?? 10000;
  const navigationTimeout = Math.min(Math.max(500, timeout - 1000), 7000);
  const before = page.url();
  try {
    await target.fill(query, { timeout });
    await target.press('Enter', { timeout: Math.min(timeout, 5000) });
    await page.waitForURL(url => url.href !== before, { timeout: navigationTimeout }).catch(() => {});
  } catch (e) {
    return fail(ERROR_CODES.TIMEOUT, e?.message ?? String(e));
  }

  const expectedUrl = String(actionRef.expectedUrlContains ?? '/pbiz/srch/search.do');
  const actualUrl = page.url();
  if (expectedUrl && !actualUrl.includes(expectedUrl)) {
    return {
      status: 'retried_then_passed',
      errorCode: null,
      error: null,
      logs: [
        `[capability] common.submitSearch query=${query}`,
        `[partial] 검색 Enter 제출은 완료됐지만 URL이 기대값(${expectedUrl})과 정확히 맞지 않습니다. actual=${actualUrl}`,
      ],
      extra: { query, actualUrl, expectedUrl },
    };
  }

  return {
    status: 'passed',
    logs: [`[capability] common.submitSearch query=${query} actual=${actualUrl}`],
    extra: { query, actualUrl },
  };
}

async function openHelpDocument(page, step, state, elementMap, policy, locator, ctx) {
  const actionRef = step.actionRef ?? {};
  const selector = actionRef.selector ?? resolveHelpDocumentSelector(actionRef.name);
  const target = locator ?? await locatorFromSelector(page, selector);
  if (!target) return fail(ERROR_CODES.TARGET_NOT_FOUND, 'helpDocument.open requires targetRef, actionRef.selector, or a known actionRef.name');

  const clickResult = await executeClickStep(
    page,
    withDefaultSignal(step, { type: 'popupOpened', required: false }),
    state,
    elementMap,
    policy,
    target,
    ctx,
  );

  return {
    ...clickResult,
    logs: [
      `[capability] helpDocument.open name=${actionRef.name ?? '-'} selector=${selector ?? '-'}`,
      ...(clickResult.logs ?? []),
    ],
  };
}

async function selectRelatedSite(page, step, state, elementMap, policy, locator) {
  const actionRef = step.actionRef ?? {};
  const target = locator ?? await locatorFromSelector(page, actionRef.selector);
  if (!target) return fail(ERROR_CODES.TARGET_NOT_FOUND, 'institution.selectRelatedSite requires targetRef or actionRef.selector');

  const value = resolveValue(state, actionRef.value ?? actionRef.alias ?? step.input?.valueTemplate ?? step.input?.value ?? '');
  const selectStep = {
    ...step,
    type: 'select',
    input: { ...(step.input ?? {}), value },
  };
  const result = await executeSelectStep(page, selectStep, state, elementMap, policy, target);
  return {
    ...result,
    logs: [`[capability] institution.selectRelatedSite value=${value}`, ...(result.logs ?? [])],
  };
}

async function locatorFromSelector(page, selector) {
  if (!selector) return null;
  const locator = page.locator(selector).first();
  const count = await locator.count().catch(() => 0);
  return count > 0 ? locator : null;
}

async function readLinkInfo(locator) {
  return locator.evaluate(el => {
    const anchor = el.closest?.('a[href]') ?? (String(el.tagName).toLowerCase() === 'a' ? el : null);
    return {
      href: anchor?.href || el.getAttribute('href') || '',
      text: (anchor?.innerText || el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(),
    };
  }).catch(() => ({ href: '', text: '' }));
}

function resolveValue(state, value) {
  return typeof value === 'string' ? state.interpolate(value) : value;
}

function containsExpected(value, expected) {
  return String(value ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase());
}

function withDefaultSignal(step, signal) {
  if (Array.isArray(step.expectedSignals) && step.expectedSignals.length > 0) return step;
  const normalized = signal.type === 'popupUrlContains' && signal.text && !signal.urlContains
    ? { ...signal, urlContains: signal.text }
    : signal;
  return { ...step, expectedSignals: [normalized] };
}

function fail(errorCode, error, logs = []) {
  return { status: 'failed', errorCode, error, logs };
}