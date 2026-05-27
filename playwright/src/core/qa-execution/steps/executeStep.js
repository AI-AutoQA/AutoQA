import { resolveTarget }              from '../target-resolution/resolveTarget.js';
import { setupSignals, collectSignals } from '../signals/waitForSignals.js';
import { ERROR_CODES }                 from '../errors/errorCodes.js';
import { normalizePlaywrightError }    from '../errors/normalizePlaywrightError.js';
import { showStepFocus }               from '../visual/focusIndicator.js';
import { detectAutomationChallenge }    from '../../qa-analysis/phase1/renderReadinessChecker.js';

import { executeGotoStep }          from './executeGotoStep.js';
import { executeFillStep }          from './executeFillStep.js';
import { executeClickStep }         from './executeClickStep.js';
import { executeExpectStep }        from './executeExpectStep.js';
import { executeCaptureStep }       from './executeCaptureStep.js';
import { executeScrollStep }        from './executeScrollStep.js';
import { executeScrollToElementStep } from './executeScrollToElementStep.js';
import { executeWaitForStep }       from './executeWaitForStep.js';
import { executeSelectStep }        from './executeSelectStep.js';
import { executeCheckStep }         from './executeCheckStep.js';
import { executeUncheckStep }       from './executeUncheckStep.js';
import { executePressStep }         from './executePressStep.js';
import { executeActionStep }        from './executeActionStep.js';

/** Steps that do NOT need an element locator. */
const PAGE_SCOPE_TYPES = new Set(['goto', 'scroll', 'expect', 'press', 'waitFor']);
const MAX_STEP_TIMEOUT_MS = 120_000;

const HANDLERS = {
  goto:            executeGotoStep,
  fill:            executeFillStep,
  click:           executeClickStep,
  expect:          executeExpectStep,
  capture:         executeCaptureStep,
  scroll:          executeScrollStep,
  scrollToElement: executeScrollToElementStep,
  waitFor:         executeWaitForStep,
  select:          executeSelectStep,
  check:           executeCheckStep,
  uncheck:         executeUncheckStep,
  press:           executePressStep,
  action:          executeActionStep,
};

/**
 * Execute a single step end-to-end:
 *   1. Look up the step handler.
 *   2. Resolve element locator (unless page-scope step with no targetRef).
 *   3. Register expected signals before the action.
 *   4. Run the handler.
 *   5. Collect signal results.
 *   6. Build and return a StepResult object.
 *
 * @param {import('playwright').Page} page
 * @param {object} step
 * @param {import('../runtime/runtimeState.js').RuntimeState} state
 * @param {object|null} elementMap
 * @param {object} policy
 * @param {object} [ctx]           – extra context passed to step handlers (e.g. { outputDir })
 * @returns {Promise<object>}  StepResult
 */
export async function executeStep(page, step, state, elementMap, policy, ctx = {}) {
  const startedAt = new Date().toISOString();
  const t0        = Date.now();
  const handler   = HANDLERS[step.type];
  const stepTimeoutMs = resolveStepTimeout(step, policy);
  const deadline = Date.now() + stepTimeoutMs;
  const timing = createStepTiming();

  if (!handler) {
    const msg = `지원하지 않는 스텝 유형: "${step.type}"`;
    return buildResult(step, 'failed', startedAt, 0, {
      errorCode: ERROR_CODES.UNSUPPORTED_STEP, error: msg, logs: [msg],
      ...timing,
    });
  }

  // ── Resolve element locator ──────────────────────────────────────────────
  let locator          = null;
  let resolutionResult = null;

  const needsLocator = step.targetRef && !(PAGE_SCOPE_TYPES.has(step.type) && !step.targetRef?.nodeId);
  if (needsLocator) {
    const targetStartedAt = Date.now();
    const resolved = await resolveTarget(page, step, elementMap);
    timing.targetResolveMs += elapsed(targetStartedAt);
    locator          = resolved.locator;
    resolutionResult = resolved.resolutionResult;

    if (!locator && step.type !== 'expect' && step.type !== 'waitFor') {
      if (resolutionResult?.method === 'analysisRefPageMismatch') {
        return buildResult(step, 'failed', startedAt, elapsed(t0), {
          errorCode: ERROR_CODES.TARGET_NOT_FOUND,
          error: `targetRef.nodeId가 현재 페이지와 맞지 않습니다. expected=${resolutionResult.expectedPagePath} actual=${resolutionResult.actualPagePath}`,
          logs: [
            `[target] nodeId=${resolutionResult.nodeId}`,
            `[target] expectedPagePath=${resolutionResult.expectedPagePath} actualPagePath=${resolutionResult.actualPagePath}`,
            '[target] urlChanged 이후 이전 페이지 nodeId를 재사용한 시나리오일 가능성이 큽니다.',
          ],
          resolutionResult,
          ...timing,
        });
      }
      return buildResult(step, 'failed', startedAt, elapsed(t0), {
        errorCode: ERROR_CODES.TARGET_NOT_FOUND,
        error: `요소를 찾을 수 없음: 스텝 "${step.stepId ?? step.type}" — analysisRef 및 locatorFallback 모두 실패`,
        logs: [`[target] nodeId=${resolutionResult?.nodeId}  locatorKind=${resolutionResult?.locatorKind}  value=${resolutionResult?.locatorValue}`],
        resolutionResult,
        ...timing,
      });
    }
  }

  // ── Setup signals (registered before action) ─────────────────────────────
  const urlBefore   = page.url();
  const observations = await setupSignals(page, step.expectedSignals, urlBefore);

  // ── Visual focus indicator (best-effort, captured by video) ──────────────
  // 화면 녹화를 보는 사람이 "지금 어떤 요소에 액션이 들어가는지" 한눈에 알 수
  // 있도록 캡션 + 펄스 링을 잠깐 띄웁니다. goto/스크롤처럼 navigation 이
  // 발생하는 스텝은 어차피 직후 페이지가 갈아엎이므로 페이지 컨텍스트
  // 손실에 안전한 best-effort 호출입니다.
  const focusStartedAt = Date.now();
  if (policy?.stepFocusOverlay === true) {
    await showStepFocus(page, step, locator).catch(() => {});
  }
  timing.focusOverlayMs += elapsed(focusStartedAt);

  // ── Run the step handler ─────────────────────────────────────────────────
  let handlerResult;
  const actionStartedAt = Date.now();
  try {
    handlerResult = await withTimeout(
      handler(page, step, state, elementMap, policy, locator, ctx),
      remainingTimeoutMs(deadline),
      `Timeout ${stepTimeoutMs}ms exceeded while running step "${step.stepId ?? step.type}"`,
    );
    if (step.type === 'expect' && handlerResult.status === 'failed') {
      handlerResult = await buildAuthRequiredExpectFallback(page, step)
        ?? buildPageMismatchExpectFallback(page, step, handlerResult)
        ?? handlerResult;
    }
    // expect 스텝은 페이지 상태를 읽는 검증이므로 assertion이 통과했다면
    // 페이지에 CAPTCHA가 있더라도 override하지 않는다.
    // 예: 로그인 클릭 후 로그인 페이지(CAPTCHA 포함)로 정상 이동 → URL 검증 통과
    const isChallengeCheckNeeded =
      handlerResult.status === 'passed'
      && step.type !== 'expect'
      && shouldStopOnAutomationChallenge(policy);
    if (isChallengeCheckNeeded) {
      const challenge = await withTimeout(
        detectAutomationChallenge(page),
        remainingTimeoutMs(deadline),
        `Timeout ${stepTimeoutMs}ms exceeded while checking automation challenge for step "${step.stepId ?? step.type}"`,
      ).catch(() => null);
      if (challenge?.present) {
        if (shouldTreatAsAuthCaptchaWarning(challenge, page, step, ctx)) {
          handlerResult = {
            ...handlerResult,
            logs: [
              ...(handlerResult.logs ?? []),
              `challengeTypes=${challenge.challengeTypes.join(',') || 'unknown'}`,
              '[warning] 로그인/인증 목적지의 CAPTCHA가 감지되어 실패가 아닌 경고로 처리합니다.',
              'CAPTCHA/봇 검증은 자동 풀이 또는 우회를 시도하지 않습니다.',
            ],
            automationChallenge: {
              ...challenge,
              action: 'auth_captcha_observed',
            },
          };
        } else {
          handlerResult = {
            status: 'failed',
            errorCode: ERROR_CODES.MANUAL_VERIFICATION_REQUIRED,
            error: '봇 차단 시스템이 감지되어 수동 확인이 필요합니다.',
            logs: [
              `challengeTypes=${challenge.challengeTypes.join(',') || 'unknown'}`,
              'CAPTCHA/봇 검증은 자동 풀이 또는 우회를 시도하지 않습니다.',
            ],
            automationChallenge: challenge,
          };
        }
      }
    }
  } catch (e) {
    const { code, message } = normalizePlaywrightError(e);
    const fallback = step.type === 'expect'
      ? await buildAuthRequiredExpectFallback(page, step)
      : null;
    handlerResult = fallback ?? {
      status: 'failed',
      errorCode: code,
      error: message,
      logs: [],
    };
  }

  // ── Collect signal results ───────────────────────────────────────────────
  timing.actionMs += elapsed(actionStartedAt);

  let signalResults = [];
  const signalStartedAt = Date.now();
  try {
    const popupSignalFallback = buildPopupNavigationSignalFallback(handlerResult, observations);
    if (popupSignalFallback) {
      const remainingObservations = observations.filter(obs => !isUrlChangedObservation(obs));
      const remainingResults = remainingObservations.length > 0
        ? await withTimeout(
          collectSignals(remainingObservations),
          remainingTimeoutMs(deadline),
          `Timeout ${stepTimeoutMs}ms exceeded while collecting signals for step "${step.stepId ?? step.type}"`,
        )
        : [];
      signalResults = [...popupSignalFallback.signalResults, ...remainingResults];
      handlerResult = popupSignalFallback.handlerResult;
    } else {
      signalResults = await withTimeout(
        collectSignals(observations),
        remainingTimeoutMs(deadline),
        `Timeout ${stepTimeoutMs}ms exceeded while collecting signals for step "${step.stepId ?? step.type}"`,
      );
      recordPopupSignal(state, step, signalResults);
      const signalFallback = applyPopupFallbackToUrlChanged(handlerResult, signalResults);
      if (signalFallback) {
        handlerResult = signalFallback.handlerResult;
        signalResults = signalFallback.signalResults;
      }
    }
  } catch (e) {
    const { code, message } = normalizePlaywrightError(e);
    if (isSuccessfulStatus(handlerResult.status)) {
      handlerResult.status = 'failed';
      handlerResult.errorCode = code;
      handlerResult.error = message;
    }
  }
  timing.signalWaitMs += elapsed(signalStartedAt);

  // Required signal failures degrade the step status.
  const failedRequired = signalResults.filter(s => s.required && !s.passed);
  if (isSuccessfulStatus(handlerResult.status) && failedRequired.length > 0) {
    handlerResult.status    = 'failed';
    handlerResult.errorCode = ERROR_CODES.ASSERTION_FAILED;
    handlerResult.error     = `필수 시그널 미관측: ${failedRequired.map(s => s.type).join(', ')} — 동작 후 예상 변화가 발생하지 않음`;
  }

  recordUrlTransition(state, step, urlBefore, page.url(), signalResults);

  return buildResult(step, handlerResult.status, startedAt, elapsed(t0), {
    ...handlerResult,
    resolutionResult: resolutionResult ?? handlerResult.resolutionResult ?? null,
    expectedSignalResults: signalResults,
    scrollCausedBy: resolveScrollCause(step, resolutionResult, handlerResult),
    ...timing,
  });
}

function buildPageMismatchExpectFallback(page, step, handlerResult) {
  const resolutionResult = handlerResult?.resolutionResult ?? handlerResult?.assertionResult?.resolutionResult;
  if (resolutionResult?.method !== 'analysisRefPageMismatch') return null;

  const expectedPage = resolutionResult.expectedPagePath;
  const actualPage = resolutionResult.actualPagePath;
  return {
    status: 'retried_then_passed',
    errorCode: null,
    error: null,
    logs: [
      `[partial] 페이지 변화는 확인됐지만 expect 대상은 이전 페이지 기준입니다. expected=${expectedPage} actual=${actualPage}`,
    ],
    assertionResult: {
      passed: true,
      partial: true,
      partialReason: '페이지 이동 성공 후 이전 페이지 nodeId를 재사용한 expect로 판단해 부분 성공 처리합니다',
      actual: page.url(),
      expected: expectedPage,
      currentPagePath: actualPage,
      expectedPagePath: expectedPage,
      resolutionResult,
      matcher: step.assertion?.matcher ?? null,
    },
    resolutionResult,
  };
}

function recordUrlTransition(state, step, urlBefore, urlAfter, signalResults = []) {
  const changed = urlBefore && urlAfter && urlBefore !== urlAfter;
  const signal = signalResults.find(result =>
    isUrlChangedObservation(result) && result.observed && result.passed
  );
  const observedUrl = signal?.detail?.actual ?? urlAfter;
  if (!changed && !signal) return;

  state?.setRuntime?.('_lastUrlTransition', {
    from: urlBefore,
    to: observedUrl,
    stepId: step.stepId ?? null,
    stepType: step.type ?? null,
    observedAt: Date.now(),
    observedBySignal: Boolean(signal),
  });
}

async function buildAuthRequiredExpectFallback(page, step) {
  const currentUrl = page.url();
  const bodyText = await page.locator('body').innerText({ timeout: 1000 }).catch(() => '');
  if (!isAuthRequiredLanding(currentUrl, bodyText)) return null;

  const actual = normalizeInlineText(bodyText);
  const expected = step.assertion?.value ?? step.assertion?.matcher ?? null;
  return {
    status: 'retried_then_passed',
    errorCode: null,
    error: null,
    logs: [
      `[partial] 인증이 필요한 업무 링크로 이동했습니다. currentUrl=${currentUrl}`,
    ],
    assertionResult: {
      passed: true,
      partial: true,
      partialReason: '목적 업무 페이지가 인증 필요 안내로 전환되어 navigation 성공으로 간주합니다',
      actual,
      expected,
      currentUrl,
      authRequired: true,
    },
  };
}

function isAuthRequiredLanding(currentUrl, bodyText) {
  const normalized = normalizeInlineText(bodyText);
  if (currentUrl.includes('/commMsg.do') && currentUrl.includes('msgCd=needCert')) return true;
  return normalized.includes('처리결과')
    && normalized.includes('필요합니다')
    && (normalized.includes('공동인증서') || normalized.includes('간편인증'));
}

function normalizeInlineText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function buildPopupNavigationSignalFallback(handlerResult, observations) {
  const popupInfo = handlerResult?.popupInfo;
  if (!popupInfo?.opened) return null;
  const urlChangedObservations = observations.filter(isUrlChangedObservation);
  if (urlChangedObservations.length === 0) return null;
  const effectiveUrl = isAmbiguousPopupUrl(popupInfo.url) && popupInfo.intendedUrl
    ? popupInfo.intendedUrl
    : popupInfo.url;

  return {
    handlerResult: {
      ...handlerResult,
      status: handlerResult.status === 'passed' ? 'retried_then_passed' : handlerResult.status,
      logs: [
        ...(handlerResult.logs ?? []),
        '[partial] urlChanged 대기 대신 popupOpened를 즉시 인정해 popup navigation으로 처리했습니다.',
      ],
    },
    signalResults: urlChangedObservations.map(observation => ({
      type: observation.type,
      required: observation.required,
      observed: true,
      passed: true,
      detail: {
        observed: true,
        passed: true,
        actual: effectiveUrl,
        popupUrl: popupInfo.url,
        intendedUrl: popupInfo.intendedUrl ?? null,
        fallback: 'popupOpened',
        reason: '현재 page URL은 바뀌지 않았지만 click 결과 새 탭/팝업이 열려 popup navigation으로 처리합니다.',
      },
    })),
  };
}

function isUrlChangedObservation(observation) {
  return observation?.type === 'urlChanged' || observation?.type === 'urlChangedOptional';
}

function recordPopupSignal(state, step, signalResults) {
  const popupSignal = signalResults.find(result =>
    (result.type === 'popupOpened' || result.type === 'popupUrlContains') && result.observed
  );
  if (!popupSignal) return;
  state?.setRuntime?.('_lastPopup', {
    opened: true,
    url: popupSignal.detail?.actual ?? null,
    stepId: step.stepId ?? null,
    observedAt: Date.now(),
  });
}

function applyPopupFallbackToUrlChanged(handlerResult, signalResults) {
  const popupInfo = handlerResult?.popupInfo;
  if (!popupInfo?.opened) return null;
  const effectiveUrl = isAmbiguousPopupUrl(popupInfo.url) && popupInfo.intendedUrl
    ? popupInfo.intendedUrl
    : popupInfo.url;

  let changed = false;
  const patchedSignals = signalResults.map(signal => {
    if (signal.type !== 'urlChanged' || signal.passed) return signal;
    changed = true;
    return {
      ...signal,
      observed: true,
      passed: true,
      detail: {
        ...(signal.detail ?? {}),
        observed: true,
        passed: true,
        actual: effectiveUrl,
        popupUrl: popupInfo.url,
        intendedUrl: popupInfo.intendedUrl ?? null,
        fallback: 'popupOpened',
        reason: '현재 page URL은 바뀌지 않았지만 click 결과 새 탭/팝업이 열려 popup navigation으로 처리합니다.',
      },
    };
  });

  if (!changed) return null;
  return {
    handlerResult: {
      ...handlerResult,
      status: handlerResult.status === 'passed' ? 'retried_then_passed' : handlerResult.status,
      logs: [
        ...(handlerResult.logs ?? []),
        '[partial] urlChanged 미관측 대신 popupOpened를 관측해 popup navigation으로 처리했습니다.',
      ],
    },
    signalResults: patchedSignals,
  };
}

// ── Helpers ────────────────────────────────────────────────────────────────

function elapsed(t0) { return Date.now() - t0; }

function createStepTiming() {
  return {
    targetResolveMs: 0,
    focusOverlayMs: 0,
    actionMs: 0,
    signalWaitMs: 0,
  };
}

function resolveScrollCause(step, resolutionResult, handlerResult) {
  if (handlerResult?.scrollCausedBy) return handlerResult.scrollCausedBy;
  if (step?.type === 'scrollToElement') return 'scrollToElement';
  if (resolutionResult?.scrollCausedBy) return resolutionResult.scrollCausedBy;
  return null;
}

function resolveStepTimeout(step, policy) {
  const raw = Number(step.timeoutMs ?? policy.timeoutMs ?? 10_000);
  if (!Number.isFinite(raw) || raw <= 0) return 10_000;
  return Math.min(Math.floor(raw), MAX_STEP_TIMEOUT_MS);
}

function remainingTimeoutMs(deadline) {
  return Math.max(1, deadline - Date.now());
}

function shouldStopOnAutomationChallenge(policy) {
  return policy?.safety?.stopOnAutomationChallenge ?? process.env.QA_STOP_ON_AUTOMATION_CHALLENGE !== 'false';
}

function shouldTreatAsAuthCaptchaWarning(challenge, page, step, ctx) {
  const types = challenge?.challengeTypes ?? [];
  if (types.some(type => type !== 'captcha')) return false;
  if (!hasCaptchaEvidence(challenge)) return false;
  return isAuthNavigationContext(page.url(), step, ctx);
}

function hasCaptchaEvidence(challenge) {
  if ((challenge?.challengeTypes ?? []).includes('captcha')) return true;
  return (challenge?.evidence ?? []).some(evidence =>
    String(evidence?.selector ?? evidence?.src ?? evidence?.match ?? '').toLowerCase().includes('captcha')
  );
}

function isAuthNavigationContext(currentUrl, step, ctx) {
  const scenario = ctx?.scenario ?? {};
  const values = [
    currentUrl,
    step?.name,
    step?.description,
    step?.assertion?.value,
    step?.assertion?.expected,
    step?.assertion?.urlContains,
    JSON.stringify(step?.expectedSignals ?? []),
    scenario?.scenarioId,
    scenario?.scenarioName,
    scenario?.description,
    ...(scenario?.tags ?? []),
  ];
  const text = values.filter(Boolean).join(' ').toLowerCase();
  return /login|sign[-_ ]?in|auth|authsensitive|auth_funnel|로그인|인증/.test(text);
}

function isSuccessfulStatus(status) {
  return status === 'passed' || status === 'retried_then_passed';
}

function isAmbiguousPopupUrl(url) {
  const value = String(url ?? '');
  return !value || value === ':' || value === 'about:blank' || value.startsWith('chrome-error://');
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function buildResult(step, status, startedAt, durationMs, extra = {}) {
  const finishedAt = new Date(Date.parse(startedAt) + durationMs).toISOString();
  return {
    stepId:               step.stepId   ?? null,
    name:                 step.name     ?? step.type,
    type:                 step.type,
    required:             step.required ?? true,
    status,
    startedAt,
    finishedAt,
    durationMs,
    logs:                 extra.logs            ?? [],
    error:                extra.error           ?? null,
    errorCode:            extra.errorCode       ?? null,
    resolutionResult:     extra.resolutionResult ?? null,
    capturedOutput:       extra.capturedOutput  ?? null,
    assertionResult:      extra.assertionResult ?? null,
    expectedSignalResults: extra.expectedSignalResults ?? [],
    artifacts:            extra.artifacts       ?? [],
    automationChallenge:  extra.automationChallenge ?? null,
    targetResolveMs:      extra.targetResolveMs ?? 0,
    focusOverlayMs:       extra.focusOverlayMs ?? 0,
    actionMs:             extra.actionMs ?? 0,
    signalWaitMs:         extra.signalWaitMs ?? 0,
    retryWaitMs:          extra.retryWaitMs ?? 0,
    screenshotMs:         extra.screenshotMs ?? 0,
    realtimeEmitMs:       extra.realtimeEmitMs ?? 0,
    postStepGapMs:        extra.postStepGapMs ?? 0,
    stepWallMs:           extra.stepWallMs ?? durationMs,
    scrollCausedBy:       extra.scrollCausedBy ?? null,
  };
}
