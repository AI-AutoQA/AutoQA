import { RuntimeState }            from './runtime/runtimeState.js';
import { buildAnalysisElementMap } from './target-resolution/resolveAnalysisRef.js';
import { executeStep }             from './steps/executeStep.js';
import { buildScenarioReport }     from './report/buildRunReport.js';
import { installPopupAutoCloser, quickDismissPopups } from '../shared/popupDismisser.js';
import { clearStepFocus }          from './visual/focusIndicator.js';
import { mkdir, writeFile }        from 'node:fs/promises';
import { join }                    from 'node:path';

function log(msg) { console.log(`[qa] ${msg}`); }

const STEP_TYPE_KO = {
  goto: '이동',
  fill: '입력',
  click: '클릭',
  expect: '검증',
  capture: '캡처',
  scroll: '스크롤',
  scrollToElement: '요소로 스크롤',
  waitFor: '대기',
  select: '선택',
  check: '체크',
  uncheck: '체크해제',
  press: '키 입력',
};

const STEP_TYPE_COLOR = {
  goto: '#3b82f6',
  fill: '#06b6d4',
  click: '#22c55e',
  press: '#22c55e',
  expect: '#a855f7',
  capture: '#eab308',
  scroll: '#64748b',
  scrollToElement: '#64748b',
  waitFor: '#94a3b8',
  select: '#06b6d4',
  check: '#22c55e',
  uncheck: '#f97316',
};

/**
 * Execute a single scenario: preconditions → steps → report.
 *
 * @param {object} params
 * @param {string} [params.outputDir]  – per-scenario output directory for screenshots
 */
export async function runScenario({ suite, scenario, analysisReport, defaults, credentials, page, validationWarnings = [], outputDir, telemetry = null, onEvent = null, scenarioIndex = null, artifactUploader = null }) {
  const startedAt    = new Date().toISOString();
  const elementMap   = buildAnalysisElementMap(analysisReport);
  const state        = new RuntimeState({ data: scenario.data ?? {}, credentials: credentials ?? {} });
  const policy       = defaults;
  const preconditions = scenario.preconditions ?? [];
  const steps = scenario.steps ?? [];
  const totalSteps = preconditions.length + steps.length;

  log(`\n┏━━ Scenario: [${scenario.scenarioId}] ${scenario.title ?? scenario.name ?? ''}`);
  if (Object.keys(scenario.data ?? {}).length) {
    log(`┃  data: ${JSON.stringify(scenario.data)}`);
  }
  if (!analysisReport) {
    log(`┃  ⚠ 분석 리포트가 로드되지 않음 — analysisRef 방식은 건너때집니다`);
  }

  if (outputDir) await mkdir(outputDir, { recursive: true });

  // Install background popup auto-closer for this scenario page so cookie
  // banners / coupon modals / consent overlays that appear AFTER navigation
  // do not block subsequent steps. Uninstalled in `finally`.
  const uninstallPopupCloser = installPopupAutoCloser(page, { intervalMs: 2000 });

  let preconditionResults, stepResults;
  try {
    preconditionResults = await runSteps(page, preconditions, state, elementMap, policy, defaults, 'pre', outputDir, {
      onEvent,
      telemetry,
      scenario,
      scenarioIndex,
      artifactUploader,
      totalSteps,
      stepOffset: 0,
    });
    stepResults = await runSteps(page, steps, state, elementMap, policy, defaults, 'step', outputDir, {
      onEvent,
      telemetry,
      scenario,
      scenarioIndex,
      artifactUploader,
      totalSteps,
      stepOffset: preconditions.length,
    });
  } finally {
    try { uninstallPopupCloser(); } catch { /* ignore */ }
    try { await clearStepFocus(page); } catch { /* ignore */ }
  }

  const report = buildScenarioReport({
    suite,
    scenario,
    preconditionResults,
    stepResults,
    state,
    startedAt,
    validationWarnings,
  });

  const STATUS_KO = { passed: '통과', partial: '부분 성공', failed: '실패', skipped: '건너뜀', blocked: '차단됨' };
  const icon = report.status === 'passed' ? '✅' : report.status === 'partial' ? '⚠️' : report.status === 'failed' ? '❌' : '⚠️';
  log(`┗━━ ${icon} ${STATUS_KO[report.status] ?? report.status}  [${scenario.scenarioId}]  (${report.durationMs}ms)\n`);

  return { report, state };
}

// ── Private helpers ───────────────────────────────────────────────────────────

async function runSteps(page, steps, state, elementMap, policy, defaults, phase = 'step', outputDir, realtime = {}) {
  const results = [];
  let blocked   = false;

  for (const [localIndex, step] of steps.entries()) {
    const absoluteStepIndex = (realtime.stepOffset ?? 0) + localIndex + 1;
    if (blocked) {
    log(`┃  ⏭ [스텝] ${step.stepId ?? step.type}  →  건너떄 (이전 실패로 차단)`);
      const skipped = skippedResult(step);
      results.push(skipped);
      await emitStepRealtime(realtime, {
        eventType: 'EXECUTION_STEP_FINISHED',
        phase,
        step,
        result: skipped,
        absoluteStepIndex,
      });
      continue;
    }

    const t0 = Date.now();
    let realtimeEmitMs = 0;
    let retryWaitMs = 0;
    log(`┃  ▶ [${phase === 'pre' ? '사전조건' : '스텝'}] ${step.stepId ?? step.type}  (${step.type})`);
    realtimeEmitMs += await measureAsyncDuration(() => emitStepRealtime(realtime, {
      eventType: 'EXECUTION_STEP_STARTED',
      phase,
      step,
      absoluteStepIndex,
    }));

    // Best-effort: clear any blocking modal that appeared since the previous
    // step (welcome coupon, cookie banner, app-install prompt, …).
    // This is bounded to ~250ms and never throws.
    try { await quickDismissPopups(page, { silent: true }); } catch { /* ignore */ }

    const telemetryMark = realtime.telemetry?.snapshot?.() ?? null;
    let result = await executeStep(page, step, state, elementMap, policy, { outputDir, telemetry: realtime.telemetry ?? null, scenario: realtime.scenario ?? null });

    // ── Retry logic ──────────────────────────────────────────────────────────
    // If the step failed and the policy allows retries, attempt the step again
    // (with popup dismissal between attempts).  A step that ultimately passes
    // after at least one retry is marked `retried_then_passed` so the report
    // can surface it as "partial success" instead of a clean pass.
    const maxRetries = defaults.retryCount ?? 0;
    let stepRetryCount = 0;
    let retryErrorCode = null;
    if (result.status === 'failed' && maxRetries > 0) {
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        if (attempt === 1) retryErrorCode = result.errorCode ?? null;
        log(`┃  🔄 재시도 ${attempt}/${maxRetries} — [${step.stepId ?? step.type}]`);
        realtimeEmitMs += await measureAsyncDuration(() => emitStepRealtime(realtime, {
          eventType: 'EXECUTION_STEP_RETRY',
          phase,
          step,
          result,
          retryCount: attempt,
          maxRetries,
          absoluteStepIndex,
        }));
        const retryWaitStartedAt = Date.now();
        await waitBeforeRetry(page, defaults);
        try { await quickDismissPopups(page, { silent: true }); } catch { /* ignore */ }
        retryWaitMs += Date.now() - retryWaitStartedAt;
        const retried = await executeStep(page, step, state, elementMap, policy, { outputDir, telemetry: realtime.telemetry ?? null, scenario: realtime.scenario ?? null });
        stepRetryCount = attempt;
        result = retried;
        if (retried.status !== 'failed') break;
      }
    }
    if (stepRetryCount > 0) {
      result = { ...result, retryCount: stepRetryCount };
      if (retryErrorCode) result.retryErrorCode = retryErrorCode;
      if (result.status === 'passed') result.status = 'retried_then_passed';
    }
    result.retryWaitMs = (result.retryWaitMs ?? 0) + retryWaitMs;
    if (realtime.telemetry && telemetryMark != null) {
      result = {
        ...result,
        ...realtime.telemetry.since(telemetryMark, { limit: 5 }),
      };
    }
    const ms = Date.now() - t0;
    const icon = result.status === 'passed' ? '✔' : result.status === 'retried_then_passed' ? '↺' : result.status === 'failed' ? '✘' : '⏭';
    const statusKo = result.status === 'passed' ? '통과' : result.status === 'retried_then_passed' ? '재시도 후 통과' : result.status === 'failed' ? '실패' : '건너뜀';
    log(`┃     ${icon} ${statusKo}  ${ms}ms${result.error ? `  → ${result.error}` : ''}`);

    if (result.capturedOutput?.saveAs) {
      const val = result.capturedOutput.value;
      const display = Buffer.isBuffer(val)
        ? '<screenshot buffer>'
        : typeof val === 'object' ? JSON.stringify(val) : String(val ?? '');
      log(`┃     📌 캡쳐: ${result.capturedOutput.saveAs} = ${display.slice(0, 100)}`);
    }
    if (result.assertionResult && !result.assertionResult.passed) {
      log(`┃     검증 실패: 예상값=${JSON.stringify(result.assertionResult.expected)}  실제값=${JSON.stringify(result.assertionResult.actual)}`);
    }
    if (result.expectedSignalResults?.length) {
      for (const sig of result.expectedSignalResults) {
        const ok = sig.passed ? '✔' : (sig.required ? '✘' : '○');
        log(`┃     시그널 ${ok} ${sig.type}: 관측=${sig.observed}${sig.detail?.reason ? `  (이유: ${sig.detail.reason})` : ''}`);
      }
    }
    if (result.resolutionResult?.method) {
      const r = result.resolutionResult;
      if (r.method === 'failed') {
        log(`┃     ⚠ 로케이터 검색 실패 (nodeId=${r.nodeId})`);
      } else if (r.method === 'bboxCoordinate') {
        log(`┃     📍 bbox 좌표 해석 성공: (${r.bboxCenter?.x}, ${r.bboxCenter?.y}) → xpath`);
      } else {
        log(`┃     로케이터: ${r.method}  ${r.locatorKind}="${r.locatorValue}"  count=${r.resolvedElementCount}${r.wasFallbackUsed ? '  [폴백 사용]' : ''}`);
      }
    }

    const screenshotStartedAt = Date.now();
    const screenshotArtifact = await captureStepScreenshot({
      page,
      step,
      result,
      defaults,
      outputDir,
      phase,
      stepIndex: absoluteStepIndex,
    });
    result.screenshotMs = Date.now() - screenshotStartedAt;
    if (result.screenshotMs > resolveScreenshotSlowMs(defaults)) {
      result.slowScreenshot = true;
      result.logs = Array.isArray(result.logs) ? result.logs : [];
      result.logs.push(`slow screenshot capture: ${result.screenshotMs}ms`);
    }
    let screenshotUrl = null;
    if (screenshotArtifact) {
      result.artifacts = result.artifacts ?? [];
      if (!result.artifacts.includes(screenshotArtifact)) result.artifacts.push(screenshotArtifact);
      scheduleRealtimeArtifactUpload(realtime, {
        filePath: screenshotArtifact.path,
        type: screenshotArtifact.type,
        label: screenshotArtifact.label,
        isFailureArtifact: isFailureLikeStatus(result.status),
      }, result, {
        targetArtifact: screenshotArtifact,
        phase,
        step,
        stepIndex: absoluteStepIndex,
      });
      log(`┃     📷 스크린샷 저장 → ${screenshotArtifact.fileName}`);
    }

    result.realtimeEmitMs = realtimeEmitMs;
    result.stepWallMs = Date.now() - t0;
    result.postStepGapMs = Math.max(0, result.stepWallMs - (result.durationMs ?? 0));

    const finishEmitMs = await measureAsyncDuration(() => emitStepRealtime(realtime, {
      eventType: 'EXECUTION_STEP_FINISHED',
      phase,
      step,
      result,
      retryCount: stepRetryCount,
      absoluteStepIndex,
      screenshotUrl,
    }));
    result.realtimeEmitMs += finishEmitMs;
    result.slowRealtimeEmit = result.realtimeEmitMs > 1500;
    result.stepWallMs = Date.now() - t0;
    result.postStepGapMs = Math.max(0, result.stepWallMs - (result.durationMs ?? 0));
    results.push(result);

    if (result.status === 'failed' && (result.required ?? true) && defaults.stopOnFailure) {
      log(`┃  ⛔ stopOnFailure 조건 충족 — [${step.stepId ?? step.type}] 실패 후 스키폄마캐요 중단`);
      blocked = true;
    }
  }

  return results;
}

async function emitStepRealtime(realtime, { eventType, phase, step, result = null, retryCount = 0, maxRetries = null, absoluteStepIndex, screenshotUrl = null }) {
  if (typeof realtime.onEvent !== 'function') return;
  const totalSteps = realtime.totalSteps ?? null;
  const current = eventType === 'EXECUTION_STEP_STARTED'
    ? Math.max(absoluteStepIndex - 1, 0)
    : absoluteStepIndex;
  const stepSummary = summarizeStepForRealtime(step, result, {
    phase,
    stepIndex: absoluteStepIndex,
    retryCount: retryCount ?? result?.retryCount ?? 0,
    maxRetries,
    screenshotUrl,
  });
  const log = buildStepLog(eventType, realtime.scenario, stepSummary);

  await realtime.onEvent({
    eventType,
    stage: 'execute',
    status: result ? normalizeRealtimeStatus(result.status) : 'RUNNING',
    log,
    message: log,
    progress: {
      scope: 'scenario',
      unit: 'step',
      current,
      total: totalSteps,
      percent: percent(current, totalSteps),
    },
    scenario: {
      scenarioId: realtime.scenario?.scenarioId ?? null,
      scenarioIndex: realtime.scenarioIndex,
    },
    step: stepSummary,
  }).catch(() => {});
}

function summarizeStepForRealtime(step, result, { phase, stepIndex, retryCount, maxRetries, screenshotUrl }) {
  const status = result?.status ?? 'running';
  const failure = buildFailureForRealtime(step, result);
  const effectiveRetryCount = result?.retryCount ?? retryCount ?? 0;
  return compactObject({
    phase: phase === 'pre' ? phase : null,
    stepIndex,
    stepId: step?.stepId ?? null,
    name: step?.name ?? step?.type ?? null,
    status,
    durationMs: result?.durationMs ?? null,
    retryCount: effectiveRetryCount > 0 ? effectiveRetryCount : null,
    maxRetries,
    screenshotUrl,
    failure,
  });
}

function scheduleRealtimeArtifactUpload(realtime, artifact, result, { targetArtifact, phase, step, stepIndex } = {}) {
  if (typeof realtime.artifactUploader !== 'function') return null;

  const applyUploadedArtifact = (uploaded) => {
    if (!uploaded || !targetArtifact) return;
    if (uploaded.s3Url) targetArtifact.s3Url = uploaded.s3Url;
    if (uploaded.contentType) targetArtifact.contentType = uploaded.contentType;
  };

  const recordUploadError = (err) => {
    const message = String(err?.message ?? err ?? 'unknown artifact upload error');
    result.logs = Array.isArray(result.logs) ? result.logs : [];
    result.logs.push(`artifact upload failed: ${message}`);
    console.warn(`[qa] artifact upload failed (${artifact?.label ?? artifact?.filePath ?? 'artifact'}): ${message}`);
  };

  try {
    const handle = realtime.artifactUploader({
      scenarioId: realtime.scenario?.scenarioId ?? null,
      ...artifact,
      realtime: {
        scenarioIndex: realtime.scenarioIndex,
        step: compactObject({
          phase: phase === 'pre' ? phase : null,
          stepIndex,
          stepId: step?.stepId ?? null,
          name: step?.name ?? step?.type ?? null,
          status: result?.status ?? null,
        }),
      },
      onUploaded: applyUploadedArtifact,
      onUploadError: recordUploadError,
    });

    if (typeof handle?.then === 'function') {
      handle.then(applyUploadedArtifact).catch(recordUploadError);
    }

    return handle;
  } catch (err) {
    recordUploadError(err);
    return null;
  }
}

function buildFailureForRealtime(step, result) {
  if (!result || !(result.status === 'failed' || result.status === 'blocked')) return null;
  const screenshot = (result.artifacts ?? []).find((artifact) => artifact?.type === 'screenshot');
  return {
    reason: result.error ?? result.assertionResult?.message ?? '스텝 실행에 실패했습니다.',
    errorCode: result.errorCode ?? null,
    screenshotAvailable: Boolean(screenshot),
    screenshotFailure: result.screenshotFailure ?? null,
  };
}

function buildStepLog(eventType, scenario, step) {
  const scenarioName = scenario?.name ?? scenario?.title ?? scenario?.scenarioId ?? '시나리오';
  const stepName = step.name ?? step.stepId ?? step.type ?? '스텝';
  if (eventType === 'EXECUTION_STEP_STARTED') {
    return `${scenarioName} - ${step.stepIndex}번 스텝 시작: ${stepName}`;
  }
  if (eventType === 'EXECUTION_STEP_RETRY') {
    return `${scenarioName} - ${step.stepIndex}번 스텝 재시도 ${step.retryCount}/${step.maxRetries ?? '-'}: ${stepName}`;
  }
  if (step.failure) {
    const screenshot = step.failure.screenshotAvailable ? ' 실패 화면을 저장했습니다.' : '';
    return `${scenarioName} - ${step.stepIndex}번 스텝 실패: ${stepName}. 이유: ${step.failure.reason}.${screenshot}`;
  }
  return `${scenarioName} - ${step.stepIndex}번 스텝 ${stepStatusLabel(step.status)}: ${stepName}`;
}

function stepStatusLabel(status) {
  switch (String(status ?? '').toLowerCase()) {
    case 'running':
      return '진행 중';
    case 'passed':
      return '통과';
    case 'retried_then_passed':
      return '재시도 후 통과';
    case 'failed':
      return '실패';
    case 'skipped':
      return '건너뜀';
    case 'blocked':
      return '차단됨';
    default:
      return status ? String(status) : '알 수 없음';
  }
}

function normalizeRealtimeStatus(status) {
  switch (String(status ?? '').toLowerCase()) {
    case 'passed':
    case 'retried_then_passed':
      return 'PASSED';
    case 'skipped':
      return 'SKIPPED';
    case 'blocked':
      return 'BLOCKED';
    case 'failed':
      return 'FAILED';
    default:
      return 'RUNNING';
  }
}

function percent(current, total) {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((current / total) * 100)));
}

function compactObject(value) {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null));
}

async function waitBeforeRetry(page, defaults = {}) {
  if (defaults.executionProfile === 'deep') {
    await page.waitForLoadState('domcontentloaded', { timeout: 1_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 1_000 }).catch(() => {});
    return;
  }
  await page.waitForTimeout(250).catch(() => {});
}

async function measureAsyncDuration(fn) {
  const startedAt = Date.now();
  await fn();
  return Date.now() - startedAt;
}

function resolveScreenshotSlowMs(defaults = {}) {
  const value = Number(defaults.screenshotSlowMs ?? 1500);
  return Number.isFinite(value) && value >= 0 ? value : 1500;
}

// ── Private helpers ───────────────────────────────────────────────────────────

function skippedResult(step) {
  const now = new Date().toISOString();
  return {
    stepId:               step.stepId ?? null,
    name:                 step.name   ?? step.type,
    type:                 step.type,
    required:             step.required ?? true,
    status:               'skipped',
    startedAt:            now,
    finishedAt:           now,
    durationMs:           0,
    logs:                 ['이전 필수 스텝 실패로 인해 이 스텝이 건너뛰어졌습니다.'],
    error:                null,
    errorCode:            null,
    resolutionResult:     null,
    capturedOutput:       null,
    assertionResult:      null,
    expectedSignalResults: [],
    artifacts:            [],
    targetResolveMs:      0,
    focusOverlayMs:       0,
    actionMs:             0,
    signalWaitMs:         0,
    retryWaitMs:          0,
    screenshotMs:         0,
    realtimeEmitMs:       0,
    postStepGapMs:        0,
    stepWallMs:           0,
    scrollCausedBy:       null,
  };
}

// ── Step screenshot helpers ──────────────────────────────────────────────────

async function captureStepScreenshot({ page, step, result, defaults, outputDir, phase, stepIndex }) {
  if (!outputDir || result.status === 'skipped') return null;
  const failureLike = isFailureLikeStatus(result.status);
  if (failureLike) {
    if (defaults.captureOnFailure === false) return null;
  } else if (defaults.captureOnSuccess === false) {
    return null;
  }

  const reusedCaptureArtifact = reuseCaptureScreenshotArtifact(step, result, { phase, stepIndex });
  if (reusedCaptureArtifact) return reusedCaptureArtifact;

  const status = normalizeStatusForFileName(result.status);
  const stepKey = sanitizeFileName(step.stepId ?? step.type ?? 'step');
  const ssName = `${phase}-${String(stepIndex).padStart(2, '0')}-${status}-${stepKey}.png`;
  const ssPath = join(outputDir, ssName);
  const screenshotRetryCount = failureLike
    ? Math.max(1, Number(defaults.screenshotRetryCount ?? 0) || 0)
    : defaults.screenshotRetryCount;

  try {
    let failNotes = null;
    let stepNotes = null;
    let overlayKind = null;
    let overlayBbox = null;

    if (failureLike) {
      failNotes = buildFailureExplanationKo(step, result);
      overlayBbox = await resolveStepBbox(page, result.resolutionResult, step, result);
      await installFailureScreenshotOverlay(page, step, result, failNotes, overlayBbox);
      overlayKind = 'failure';
    } else if (shouldAnnotateStepScreenshot(step, result, defaults)) {
      stepNotes = buildStepScreenshotExplanationKo(step, result);
      overlayBbox = await resolveStepBbox(page, result.resolutionResult, step, result);
      await installStepScreenshotOverlay(page, step, stepNotes, overlayBbox);
      overlayKind = 'step';
    }

    const screenshotCapture = await capturePageScreenshotWithRetry(page, {
      path: ssPath,
      fullPage: false,
      targetSize: defaults.artifactSize,
    }, {
      retryCount: screenshotRetryCount,
      retryDelayMs: defaults.screenshotRetryDelayMs,
    });

    if (overlayKind === 'failure') {
      await removeFailureScreenshotOverlay(page).catch(() => {});
    } else if (overlayKind === 'step') {
      await removeStepScreenshotOverlay(page).catch(() => {});
    }

    const labelPrefix = failureLike ? 'failure' : 'step';
    const artifact = {
      type: 'screenshot',
      path: ssPath.replace(/\\/g, '/'),
      label: `${labelPrefix}: ${step.stepId ?? step.type}`,
      status: result.status,
      phase,
      stepIndex,
      fileName: ssName,
    };
    if (failNotes) artifact.explanation = failNotes;
    if (stepNotes) {
      artifact.explanation = stepNotes;
      artifact.annotated = true;
      artifact.highlighted = Boolean(overlayBbox);
    }
    if (screenshotCapture.outputSize) {
      artifact.width = screenshotCapture.outputSize.width;
      artifact.height = screenshotCapture.outputSize.height;
    }
    if (screenshotCapture.retryCount > 0) {
      artifact.screenshotRetryCount = screenshotCapture.retryCount;
      result.logs = Array.isArray(result.logs) ? result.logs : [];
      result.logs.push(`screenshot captured after ${screenshotCapture.retryCount} retry attempt(s)`);
    }
    return artifact;
  } catch (err) {
    await removeFailureScreenshotOverlay(page).catch(() => {});
    await removeStepScreenshotOverlay(page).catch(() => {});
    recordStepScreenshotFailure(result, {
      err,
      phase,
      stepIndex,
      fileName: ssName,
      status: result.status,
      stepId: step.stepId ?? step.type ?? null,
      attempts: resolveScreenshotAttempts(screenshotRetryCount),
    });
    return null;
  }
}

function reuseCaptureScreenshotArtifact(step, result, { phase, stepIndex }) {
  if (step?.type !== 'capture') return null;
  if (result?.capturedOutput?.kind !== 'screenshot') return null;
  const artifact = (result.artifacts ?? []).find(item => item?.type === 'screenshot' && item?.path);
  if (!artifact) return null;

  artifact.label = artifact.label ?? `capture: ${result.capturedOutput.saveAs ?? step.stepId ?? step.type}`;
  artifact.status = artifact.status ?? result.status;
  artifact.phase = artifact.phase ?? phase;
  artifact.stepIndex = artifact.stepIndex ?? stepIndex;
  artifact.fileName = artifact.fileName ?? fileNameFromPath(artifact.path);
  artifact.reusedAsStepScreenshot = true;
  return artifact;
}

function fileNameFromPath(pathValue) {
  return String(pathValue ?? '').replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? null;
}

async function capturePageScreenshotWithRetry(page, screenshotOptions, { retryCount, retryDelayMs } = {}) {
  const attempts = resolveScreenshotAttempts(retryCount);
  const baseDelayMs = Math.max(0, parseInt(retryDelayMs ?? 250, 10) || 0);
  const { targetSize, ...playwrightScreenshotOptions } = screenshotOptions ?? {};
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const outputSize = await captureViewportScreenshot(page, playwrightScreenshotOptions, targetSize);
      return { attempts, retryCount: attempt - 1, outputSize };
    } catch (err) {
      lastError = err;
      if (attempt >= attempts) break;
      await page.waitForLoadState('domcontentloaded', { timeout: 500 }).catch(() => {});
      if (baseDelayMs > 0) await page.waitForTimeout(baseDelayMs * attempt).catch(() => {});
    }
  }

  throw lastError;
}

async function captureViewportScreenshot(page, screenshotOptions, targetSize) {
  const size = normalizeArtifactSize(targetSize);
  if (!size || screenshotOptions.fullPage !== false || !screenshotOptions.path) {
    await page.screenshot(screenshotOptions);
    return null;
  }

  const viewport = page.viewportSize?.();
  if (!viewport?.width || !viewport?.height) {
    await page.screenshot(screenshotOptions);
    return null;
  }

  const scale = Math.min(size.width / viewport.width, size.height / viewport.height, 1);
  if (!Number.isFinite(scale) || scale <= 0 || scale >= 1) {
    await page.screenshot(screenshotOptions);
    return { width: viewport.width, height: viewport.height };
  }

  const session = await page.context().newCDPSession(page);
  try {
    const captured = await session.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
      clip: {
        x: 0,
        y: 0,
        width: viewport.width,
        height: viewport.height,
        scale,
      },
    });
    await writeFile(screenshotOptions.path, Buffer.from(captured.data, 'base64'));
    return {
      width: Math.round(viewport.width * scale),
      height: Math.round(viewport.height * scale),
    };
  } finally {
    await session.detach().catch(() => {});
  }
}

function normalizeArtifactSize(size) {
  const width = Number(size?.width);
  const height = Number(size?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return {
    width: Math.floor(width),
    height: Math.floor(height),
  };
}

function resolveScreenshotAttempts(retryCount) {
  const retries = Math.max(0, parseInt(retryCount ?? 0, 10) || 0);
  return retries + 1;
}

function recordStepScreenshotFailure(result, { err, phase, stepIndex, fileName, status, stepId, attempts }) {
  const message = normalizeErrorMessage(err);
  const failure = {
    phase,
    stepIndex,
    stepId,
    status,
    fileName,
    attempts,
    errorName: err?.name ?? null,
    message,
    capturedAt: new Date().toISOString(),
  };

  result.screenshotFailure = failure;
  result.logs = Array.isArray(result.logs) ? result.logs : [];
  result.logs.push(`screenshot capture failed: ${message}`);
  result.artifacts = result.artifacts ?? [];
  result.artifacts.push({
    type: 'screenshot_error',
    label: `screenshot failed: ${stepId ?? 'step'}`,
    status,
    phase,
    stepIndex,
    fileName,
    attempts,
    error: message,
  });
  console.warn(`[qa] screenshot capture failed (${phase}-${stepIndex} ${stepId ?? 'step'}): ${message}`);
}

function normalizeErrorMessage(err) {
  return String(err?.message ?? err ?? 'unknown screenshot error').split('\n')[0].slice(0, 500);
}

function shouldAnnotateStepScreenshot(step, result, defaults = {}) {
  if (defaults.stepScreenshotOverlay === false) return false;
  if (!step || isFailureLikeStatus(result?.status) || result?.status === 'skipped') return false;
  if (step.type === 'goto' || step.type === 'waitFor' || step.type === 'scroll') return false;
  if (step.type === 'expect' || step.assertion) return true;
  if (Array.isArray(step.expectedSignals) && step.expectedSignals.length > 0) return true;
  if (step.targetRef || step.resolution || result?.resolutionResult?.method) return true;
  return ['click', 'fill', 'select', 'check', 'uncheck', 'press', 'capture', 'scrollToElement'].includes(step.type);
}

function buildStepScreenshotExplanationKo(step, result) {
  const lines = [];
  if (step.name) lines.push(`스텝 설명: ${step.name}`);

  switch (step.type) {
    case 'click':
      lines.push('동작: 대상 요소를 클릭했습니다.');
      break;
    case 'fill':
      lines.push('동작: 대상 입력칸에 값을 입력했습니다. 입력값은 보안상 표시하지 않습니다.');
      break;
    case 'select':
      lines.push('동작: 선택 값을 적용했습니다.');
      break;
    case 'check':
      lines.push('동작: 체크 상태로 변경했습니다.');
      break;
    case 'uncheck':
      lines.push('동작: 체크를 해제했습니다.');
      break;
    case 'press':
      lines.push(`동작: 키 입력 "${trimForBanner(step.key, 40)}"을 수행했습니다.`);
      break;
    case 'expect':
      lines.push('검증: 기대 조건을 확인했습니다.');
      break;
    default:
      lines.push(`동작: ${step.type} 스텝을 수행했습니다.`);
  }

  const assertion = step.assertion ?? null;
  const assertionResult = result.assertionResult ?? null;
  if (assertion?.matcher) {
    const attribute = assertion.attribute ? `.${assertion.attribute}` : '';
    lines.push(`기대 조건: ${assertion.matcher}${attribute}`);
  }
  if (assertionResult?.expected !== undefined) {
    lines.push(`기대값: "${trimForBanner(assertionResult.expected)}"`);
  } else if (assertion?.value !== undefined) {
    lines.push(`기대값: "${trimForBanner(assertion.value)}"`);
  }
  if (assertionResult?.actual !== undefined && step.type === 'expect') {
    lines.push(`실제값: "${trimForBanner(assertionResult.actual)}"`);
  }

  for (const signal of result.expectedSignalResults ?? []) {
    const status = signal.passed ? '통과' : (signal.required ? '실패' : '선택');
    lines.push(`기대 시그널: ${signal.type} ${status}`);
  }

  if (result.automationChallenge?.action === 'auth_captcha_observed') {
    lines.push('인증 페이지 CAPTCHA가 관찰되었습니다. 자동 풀이/우회는 시도하지 않습니다.');
  }

  const resolution = result.resolutionResult;
  if (resolution?.method && resolution.method !== 'failed') {
    const fallback = resolution.wasFallbackUsed ? ' (폴백 로케이터)' : '';
    lines.push(`대상 요소: ${resolution.locatorKind}="${trimForBanner(resolution.locatorValue, 60)}" cnt=${resolution.resolvedElementCount}${fallback}`);
  } else {
    const declared = resolveDeclaredLocatorHint(step);
    if (declared) {
      lines.push(`대상 요소: ${declared.kind}="${trimForBanner(declared.value, 60)}" (선언 로케이터)`);
    }
  }

  return lines.slice(0, 6);
}

function resolveDeclaredLocatorHint(step) {
  const fallback = step.resolution?.locatorFallback ?? step.assertion?.resolution?.locatorFallback ?? null;
  const first = Array.isArray(fallback) ? fallback.find(Boolean) : fallback;
  if (!first) return null;
  const kind = first.strategy ?? first.kind ?? null;
  const value = first.value ?? first.name ?? first.role ?? null;
  if (!kind || !value) return null;
  return { kind, value };
}

async function installStepScreenshotOverlay(page, step, lines, rect) {
  const type = step?.type ?? 'unknown';
  const labelKo = STEP_TYPE_KO[type] ?? type;
  const color = STEP_TYPE_COLOR[type] ?? '#2563eb';
  const msg = `${labelKo}: ${step.stepId ?? type} (${type})`;
  await page.evaluate(({ msg, lines, rect, color, labelKo }) => {
    const ID_BANNER = '__qa_step_screenshot_banner__';
    const ID_HIGHLIGHT = '__qa_step_screenshot_highlight__';
    const ID_LABEL = '__qa_step_screenshot_label__';
    document.getElementById(ID_BANNER)?.remove();
    document.getElementById(ID_HIGHLIGHT)?.remove();
    document.getElementById(ID_LABEL)?.remove();

    if (rect && rect.w > 0 && rect.h > 0) {
      const hl = document.createElement('div');
      hl.id = ID_HIGHLIGHT;
      hl.style.cssText = [
        'position:absolute',
        `left:${rect.x}px`,
        `top:${rect.y}px`,
        `width:${rect.w}px`,
        `height:${rect.h}px`,
        `border:4px solid ${color}`,
        `box-shadow:0 0 0 3px rgba(255,255,255,0.7), 0 0 24px 4px ${color}99`,
        `background:${color}1f`,
        'border-radius:6px',
        'z-index:2147483646',
        'pointer-events:none',
      ].join(';');
      document.documentElement.appendChild(hl);

      const lbl = document.createElement('div');
      lbl.id = ID_LABEL;
      const labelTop = (rect.y - (window.scrollY || 0)) < 34
        ? rect.y + rect.h + 6
        : Math.max(0, rect.y - 30);
      lbl.style.cssText = [
        'position:absolute',
        `left:${rect.x}px`,
        `top:${labelTop}px`,
        `background:${color}`,
        'color:#fff',
        'font:bold 12px/1 system-ui,Segoe UI,Arial,sans-serif',
        'padding:5px 9px',
        'border-radius:4px',
        'z-index:2147483647',
        'pointer-events:none',
        'white-space:nowrap',
      ].join(';');
      lbl.textContent = `${labelKo} 대상`;
      document.documentElement.appendChild(lbl);
    }

    const banner = document.createElement('div');
    banner.id = ID_BANNER;
    const targetViewportTop = rect ? rect.y - (window.scrollY || 0) : null;
    const placeBottom = Number.isFinite(targetViewportTop) && targetViewportTop < 190;
    banner.style.cssText = [
      'position:fixed',
      'left:0', placeBottom ? 'bottom:0' : 'top:0', 'right:0',
      'z-index:2147483647',
      'background:rgba(15,23,42,0.94)',
      'color:#fff',
      'font:14px/1.5 system-ui,Segoe UI,Arial,sans-serif',
      'padding:10px 16px',
      'max-height:38vh',
      'overflow:hidden',
      'pointer-events:none',
      placeBottom ? `border-top:3px solid ${color}` : `border-bottom:3px solid ${color}`,
      placeBottom ? 'box-shadow:0 -4px 16px rgba(0,0,0,0.35)' : 'box-shadow:0 4px 16px rgba(0,0,0,0.35)',
    ].join(';');

    const safe = (value) => String(value ?? '').replace(/[<>&]/g, char => ({ '<':'&lt;', '>':'&gt;', '&':'&amp;' })[char]);
    const titleHtml = `<div style="font-weight:800;font-size:15px;margin-bottom:4px">${safe(msg)}</div>`;
    const linesHtml = (lines || []).map(line =>
      `<div style="font-size:12.5px;opacity:0.95;margin-top:2px">• ${safe(line)}</div>`
    ).join('');
    banner.innerHTML = titleHtml + linesHtml;
    document.documentElement.appendChild(banner);
  }, { msg, lines, rect, color, labelKo }).catch(() => {});
}

async function removeStepScreenshotOverlay(page) {
  await page.evaluate(() => {
    document.getElementById('__qa_step_screenshot_banner__')?.remove();
    document.getElementById('__qa_step_screenshot_highlight__')?.remove();
    document.getElementById('__qa_step_screenshot_label__')?.remove();
  }).catch(() => {});
}

async function installFailureScreenshotOverlay(page, step, result, lines, rect) {
  const msg = `${result.status === 'blocked' ? '실행 차단' : '검증 실패'}: ${step.stepId ?? step.type} (${step.type})`;
  await page.evaluate(({ msg, lines, rect }) => {
    const ID_BANNER  = '__qa_fail_banner__';
    const ID_HIGHLIGHT = '__qa_fail_highlight__';
    const ID_LABEL   = '__qa_fail_label__';
    document.getElementById(ID_BANNER)?.remove();
    document.getElementById(ID_HIGHLIGHT)?.remove();
    document.getElementById(ID_LABEL)?.remove();

    if (rect && rect.w > 0 && rect.h > 0) {
      const hl = document.createElement('div');
      hl.id = ID_HIGHLIGHT;
      hl.style.cssText = [
        'position:absolute',
        `left:${rect.x}px`,
        `top:${rect.y}px`,
        `width:${rect.w}px`,
        `height:${rect.h}px`,
        'border:4px solid #ef4444',
        'box-shadow:0 0 0 3px rgba(239,68,68,0.35), 0 0 24px 4px rgba(239,68,68,0.55)',
        'background:rgba(239,68,68,0.10)',
        'border-radius:4px',
        'z-index:2147483646',
        'pointer-events:none',
      ].join(';');
      document.documentElement.appendChild(hl);

      const lbl = document.createElement('div');
      lbl.id = ID_LABEL;
      const labelTop = Math.max(0, rect.y - 28);
      lbl.style.cssText = [
        'position:absolute',
        `left:${rect.x}px`,
        `top:${labelTop}px`,
        'background:#ef4444',
        'color:#fff',
        'font:bold 12px/1 system-ui,Segoe UI,Arial,sans-serif',
        'padding:4px 8px',
        'border-radius:3px',
        'z-index:2147483647',
        'pointer-events:none',
        'white-space:nowrap',
      ].join(';');
      lbl.textContent = '⛔ 검증 실패 대상';
      document.documentElement.appendChild(lbl);
    }

    const n = document.createElement('div');
    n.id = ID_BANNER;
    n.style.cssText = [
      'position:fixed',
      'left:0', 'top:0', 'right:0',
      'z-index:2147483647',
      'background:rgba(127,29,29,0.96)',
      'color:#fff',
      'font:14px/1.5 system-ui,Segoe UI,Arial,sans-serif',
      'padding:10px 16px',
      'pointer-events:none',
      'border-bottom:3px solid #ef4444',
      'box-shadow:0 4px 16px rgba(0,0,0,0.4)',
    ].join(';');
    const titleHtml = `<div style="font-weight:800;font-size:15px;margin-bottom:4px">❌ ${msg}</div>`;
    const linesHtml = (lines || []).map(l =>
      `<div style="font-size:12.5px;opacity:0.95;margin-top:2px">• ${l}</div>`
    ).join('');
    n.innerHTML = titleHtml + linesHtml;
    document.documentElement.appendChild(n);
  }, { msg, lines, rect }).catch(() => {});
}

async function removeFailureScreenshotOverlay(page) {
  await page.evaluate(() => {
    document.getElementById('__qa_fail_banner__')?.remove();
    document.getElementById('__qa_fail_highlight__')?.remove();
    document.getElementById('__qa_fail_label__')?.remove();
  }).catch(() => {});
}

function isFailureLikeStatus(status) {
  return status === 'failed' || status === 'blocked';
}

function normalizeStatusForFileName(status) {
  return sanitizeFileName(status || 'unknown');
}

function sanitizeFileName(value) {
  return String(value ?? 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
}

// ── Failure visualization helpers ────────────────────────────────────────────

/**
 * Build a short, human-readable Korean explanation of why a step failed.
 * Returned as an array of bullet strings shown in the failure screenshot banner.
 */
function buildFailureExplanationKo(step, result) {
  const lines = [];
  const code  = result.errorCode;
  const ar    = result.assertionResult;

  if (step.name) lines.push(`스텝 설명: ${step.name}`);

  switch (code) {
    case 'target_not_found':
      lines.push('대상 요소를 화면에서 찾지 못했습니다 (analysisRef + locatorFallback 모두 실패).');
      break;
    case 'target_not_visible':
      lines.push('요소는 존재하지만 화면에 보이지 않습니다 (display:none / visibility:hidden / 뷰포트 밖).');
      break;
    case 'timeout':
      lines.push('지정된 시간 안에 동작/조건이 완료되지 않았습니다.');
      break;
    case 'assertion_failed':
      if (ar && (ar.expected !== undefined || ar.actual !== undefined)) {
        const exp = trimForBanner(ar.expected);
        const act = trimForBanner(ar.actual);
        lines.push(`기대: "${exp}"`);
        lines.push(`실제: "${act}"`);
      } else if (ar && (ar.before !== undefined || ar.current !== undefined)) {
        lines.push('이전 상태와 현재 상태가 동일합니다 — 클릭/입력 후 변화가 감지되지 않았습니다.');
      } else {
        lines.push('검증(assertion) 조건을 만족하지 않습니다.');
      }
      break;
    case 'navigation_blocked':
      lines.push('페이지 이동이 차단되었습니다 (allowExternalNavigation 정책 또는 호스트 제한).');
      break;
    case 'modal_blocked':
      lines.push('모달/팝업이 동작을 차단했습니다.');
      break;
    case 'context_destroyed':
      lines.push('실행 도중 페이지 컨텍스트가 파괴되었습니다 (예상 외 navigation).');
      break;
    case 'capture_failed':
      lines.push('값 캡처(capture)에 실패했습니다.');
      break;
    default:
      if (result.error) lines.push(`오류: ${trimForBanner(result.error)}`);
  }

  // Add resolved-locator hint when available — useful when the wrong element was hit.
  const r = result.resolutionResult;
  if (r?.method && r.method !== 'failed') {
    const fallback = r.wasFallbackUsed ? ' (폴백 로케이터)' : '';
    lines.push(`해석된 요소: ${r.locatorKind}="${trimForBanner(r.locatorValue, 60)}" cnt=${r.resolvedElementCount}${fallback}`);
  }

  return lines;
}

function trimForBanner(v, max = 120) {
  if (v == null) return '';
  let s = typeof v === 'string' ? v : JSON.stringify(v);
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/**
 * Resolve a page-coordinate bounding box for the failure highlight.
 *  1. Use resolutionResult.bboxCenter if present (build a synthetic box around it).
 *  2. Otherwise re-resolve the step target and call boundingBox().
 *  3. Returns null if no box can be determined.
 */
async function resolveStepBbox(page, resolutionResult, step, _result) {
  // Convert visible-coordinate bbox back to page coordinates by adding scrollY.
  const scroll = await page.evaluate(() => ({ x: window.scrollX || 0, y: window.scrollY || 0 })).catch(() => ({ x: 0, y: 0 }));

  // 1. resolutionResult bbox
  if (resolutionResult?.bbox && resolutionResult.bbox.width > 0) {
    const b = resolutionResult.bbox;
    return { x: b.x + scroll.x, y: b.y + scroll.y, w: b.width, h: b.height };
  }
  if (resolutionResult?.bboxCenter) {
    const c = resolutionResult.bboxCenter;
    const w = 240, h = 60;
    return { x: c.x + scroll.x - w / 2, y: c.y + scroll.y - h / 2, w, h };
  }

  // 2. Re-resolve the locator and ask Playwright for its bounding box.
  const targetRef = step.targetRef ?? step.assertion?.targetRef ?? null;
  if (targetRef) {
    try {
      const { resolveTarget } = await import('./target-resolution/resolveTarget.js');
      const resolved = await resolveTarget(page, step, null);
      const loc = resolved.locator;
      if (loc) {
        const box = await loc.boundingBox().catch(() => null);
        if (box && box.width > 0 && box.height > 0) {
          return { x: box.x + scroll.x, y: box.y + scroll.y, w: box.width, h: box.height };
        }
      }
    } catch { /* ignore */ }
  }
  return null;
}
