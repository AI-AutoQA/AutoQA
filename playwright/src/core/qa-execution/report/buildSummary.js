import { ERROR_CODES, ALL_KNOWN_CODES } from '../errors/errorCodes.js';

/**
 * Build a summary object from an array of StepResult objects.
 *
 * @param {object[]} stepResults
 * @returns {object}
 */
export function buildSummary(stepResults) {
  const counts = { passed: 0, failed: 0, skipped: 0, blocked: 0, retried: 0 };
  let assertionPassed = 0;
  let assertionFailed = 0;
  let totalDuration   = 0;
  let slowestStep     = null;
  let fallbackCount   = 0;
  let selfHealingCount = 0;
  let locatorAttemptCount = 0;
  let ambiguousLocatorCount = 0;
  let ambiguousHealingCount = 0;
  let lowConfidenceLocatorCount = 0;
  let transientErrorCount = 0;
  let slowScreenshotCount = 0;
  let slowRealtimeEmitCount = 0;
  let timeoutRetryCount = 0;
  let hiddenGapMs = 0;

  const errorClassification = Object.fromEntries(ALL_KNOWN_CODES.map(c => [c, 0]));

  for (const r of stepResults) {
    // retried_then_passed counts as a passed step in summary totals,
    // but also increments the 'retried' counter so partial status can be derived.
    const statusForCount = r.status === 'retried_then_passed' ? 'passed' : r.status;
    counts[statusForCount] = (counts[statusForCount] ?? 0) + 1;
    if (r.status === 'retried_then_passed') counts.retried++;
    totalDuration += r.durationMs ?? 0;

    if (r.assertionResult != null) {
      if (r.assertionResult.passed) assertionPassed++;
      else                          assertionFailed++;
    }

    if (r.resolutionResult) {
      locatorAttemptCount++;
      if (r.resolutionResult.wasFallbackUsed) fallbackCount++;
      if (r.resolutionResult.method === 'selfHealing') selfHealingCount++;
      if (r.resolutionResult.ambiguousLocator) ambiguousLocatorCount++;
      if (r.resolutionResult.ambiguousHealing) ambiguousHealingCount++;
      if (r.resolutionResult.adaptiveConfidence === 'low') lowConfidenceLocatorCount++;
    }

    if (r.errorCode && r.errorCode in errorClassification) {
      errorClassification[r.errorCode]++;
    }
    if (isTransientErrorCode(r.errorCode)) transientErrorCount++;
    if (r.slowScreenshot === true || (r.screenshotMs ?? 0) > 1500) slowScreenshotCount++;
    if (r.slowRealtimeEmit === true || (r.realtimeEmitMs ?? 0) > 1500) slowRealtimeEmitCount++;
    if ((r.retryCount ?? 0) > 0 && (r.retryErrorCode ?? r.errorCode) === ERROR_CODES.TIMEOUT) timeoutRetryCount++;
    hiddenGapMs += r.postStepGapMs ?? 0;

    if (!slowestStep || (r.durationMs ?? 0) > (slowestStep.durationMs ?? 0)) {
      slowestStep = { stepId: r.stepId, durationMs: r.durationMs };
    }
  }

  const total = stepResults.length;
  const flakeAnalytics = buildFlakeAnalytics({
    total,
    counts,
    fallbackCount,
    locatorAttemptCount,
    ambiguousLocatorCount,
    ambiguousHealingCount,
    lowConfidenceLocatorCount,
    transientErrorCount,
    errorClassification,
  });

  return {
    total,
    ...counts,
    assertionPassedCount:    assertionPassed,
    assertionFailedCount:    assertionFailed,
    averageStepDurationMs:   total > 0 ? Math.round(totalDuration / total) : 0,
    slowestStepId:           slowestStep?.stepId ?? null,
    fallbackLocatorUsageCount: fallbackCount,
    selfHealingCount,
    ambiguousHealingCount,
    slowScreenshotCount,
    slowRealtimeEmitCount,
    timeoutRetryCount,
    hiddenGapMs,
    errorClassification,
    flakeAnalytics,
  };
}

function buildFlakeAnalytics({
  total,
  counts,
  fallbackCount,
  locatorAttemptCount,
  ambiguousLocatorCount,
  ambiguousHealingCount,
  lowConfidenceLocatorCount,
  transientErrorCount,
  errorClassification,
}) {
  const retryRate = ratio(counts.retried, total);
  const failureRate = ratio(counts.failed + counts.blocked, total);
  const fallbackLocatorRate = ratio(fallbackCount, locatorAttemptCount);
  const locatorInstabilityRate = ratio(
    fallbackCount + ambiguousLocatorCount + ambiguousHealingCount + lowConfidenceLocatorCount,
    locatorAttemptCount,
  );
  const transientErrorRate = ratio(transientErrorCount, total);
  const flakeScore = boundedScore(
    retryRate * 45
    + transientErrorRate * 30
    + locatorInstabilityRate * 20
    + failureRate * 5,
  );

  return {
    flakeScore,
    riskLevel: riskLevel(flakeScore),
    retryRate,
    failureRate,
    transientErrorRate,
    fallbackLocatorRate,
    locatorInstabilityRate,
    signals: compactObject({
      retriedStepCount: counts.retried,
      fallbackLocatorUsageCount: fallbackCount,
      ambiguousLocatorCount,
      ambiguousHealingCount,
      lowConfidenceLocatorCount,
      transientErrorCount,
      dominantErrorCode: dominantErrorCode(errorClassification),
    }),
  };
}

function isTransientErrorCode(errorCode) {
  return [
    ERROR_CODES.TIMEOUT,
    ERROR_CODES.CONTEXT_DESTROYED,
    ERROR_CODES.RENDER_UNSTABLE,
    ERROR_CODES.MODAL_BLOCKED,
    ERROR_CODES.TARGET_NOT_VISIBLE,
  ].includes(errorCode);
}

function dominantErrorCode(errorClassification) {
  let best = null;
  for (const [code, count] of Object.entries(errorClassification ?? {})) {
    if (count <= 0) continue;
    if (!best || count > best.count) best = { code, count };
  }
  return best;
}

function ratio(numerator, denominator) {
  if (!denominator || denominator <= 0) return 0;
  return Number((numerator / denominator).toFixed(4));
}

function boundedScore(value) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function riskLevel(score) {
  if (score >= 70) return 'high';
  if (score >= 35) return 'medium';
  if (score > 0) return 'low';
  return 'stable';
}

function compactObject(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => {
    if (item == null) return false;
    if (typeof item === 'number') return item !== 0;
    return true;
  }));
}
