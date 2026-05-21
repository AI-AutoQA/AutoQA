import { buildSummary }  from './buildSummary.js';
import { buildNotes }    from './buildHumanReadableNotes.js';
import { buildMetrics }  from './buildMetrics.js';
import { randomUUID }    from 'node:crypto';

const REPORT_VERSION = '2.0';

/**
 * Assemble the final scenario report from runtime artefacts.
 */
export function buildScenarioReport({
  suite,
  scenario,
  preconditionResults = [],
  stepResults         = [],
  state,
  startedAt,
  validationWarnings  = [],
}) {
  const allResults = [...preconditionResults, ...stepResults];
  const summary    = buildSummary(allResults);
  const status     = deriveScenarioStatus(scenario, allResults, summary);
  const notes      = buildNotes(scenario, status, summary, allResults);
  const finishedAt = new Date().toISOString();

  return {
    reportVersion:     REPORT_VERSION,
    scenarioId:        scenario.scenarioId,
    scenarioName:      scenario.name ?? scenario.title ?? '',
    description:       scenario.description ?? '',
    tags:              scenario.tags ?? [],
    dataDriven:        scenario.dataDriven ?? null,
    status,
    startedAt,
    finishedAt,
    durationMs:        Date.parse(finishedAt) - Date.parse(startedAt),
    summary,
    capturedValues:    state?.serializeCaptured() ?? {},
    stepResults:       allResults,
    validationWarnings,
    humanNotes:        notes,
    suiteId:           suite?.suiteId ?? null,
    analysisJobId:     suite?.analysisJobId ?? suite?.analysisContext?.analysisJobId ?? null,
    baseURL:           suite?.environment?.baseURL ?? suite?.baseURL ?? null,
  };
}

/**
 * Assemble the top-level suite report from individual scenario reports.
 */
export function buildSuiteReport(suite, scenarioReports, startedAt) {
  const finishedAt    = new Date().toISOString();
  const totalScenarios = scenarioReports.length;
  const passed        = scenarioReports.filter(r => r.status === 'passed').length;
  const partial       = scenarioReports.filter(r => r.status === 'partial').length;
  const failed        = scenarioReports.filter(r => r.status === 'failed').length;
  const skipped       = scenarioReports.filter(r => r.status === 'skipped').length;
  const blocked       = scenarioReports.filter(r => r.status === 'blocked').length;

  // Suite-level status: failed > partial > blocked > passed
  const suiteStatus = failed > 0 ? 'failed' : partial > 0 ? 'partial' : blocked > 0 ? 'blocked' : 'passed';
  const flakeAnalytics = buildSuiteFlakeAnalytics(scenarioReports);

  return {
    reportVersion:   REPORT_VERSION,
    runId:           `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}_${randomUUID().slice(0, 8)}`,
    suiteId:         suite?.suiteId ?? null,
    suiteName:       suite?.name ?? suite?.title ?? '',
    baseURL:         suite?.environment?.baseURL ?? suite?.baseURL ?? '',
    analysisJobId:   suite?.analysisJobId ?? suite?.analysisContext?.analysisJobId ?? null,
    executionPlan:   suite?.executionPlan ?? null,
    status:          suiteStatus,
    startedAt,
    finishedAt,
    durationMs:      Date.parse(finishedAt) - Date.parse(startedAt),
    summary: {
      totalScenarios,
      passed,
      partial,
      failed,
      skipped,
      blocked,
    },
    flakeAnalytics,
    metrics:        buildMetrics(scenarioReports),
    scenarioReports,
  };
}

function buildSuiteFlakeAnalytics(scenarioReports) {
  const analytics = scenarioReports
    .map(report => ({
      scenarioId: report.scenarioId,
      scenarioName: report.scenarioName,
      status: report.status,
      ...(report.summary?.flakeAnalytics ?? {}),
    }))
    .filter(item => Number.isFinite(item.flakeScore));

  if (analytics.length === 0) {
    return {
      flakeScore: 0,
      riskLevel: 'stable',
      retriedScenarioCount: 0,
      locatorInstabilityScenarioCount: 0,
      transientErrorScenarioCount: 0,
      highRiskScenarios: [],
    };
  }

  const weightedScore = Math.round(
    analytics.reduce((sum, item) => sum + item.flakeScore, 0) / analytics.length,
  );

  const highRiskScenarios = analytics
    .filter(item => item.riskLevel === 'high' || item.riskLevel === 'medium')
    .sort((a, b) => b.flakeScore - a.flakeScore)
    .slice(0, 5)
    .map(item => ({
      scenarioId: item.scenarioId,
      scenarioName: item.scenarioName,
      status: item.status,
      flakeScore: item.flakeScore,
      riskLevel: item.riskLevel,
      signals: item.signals ?? {},
    }));

  return {
    flakeScore: weightedScore,
    riskLevel: riskLevel(weightedScore),
    retriedScenarioCount: analytics.filter(item => (item.signals?.retriedStepCount ?? 0) > 0).length,
    locatorInstabilityScenarioCount: analytics.filter(item => item.locatorInstabilityRate > 0).length,
    transientErrorScenarioCount: analytics.filter(item => (item.signals?.transientErrorCount ?? 0) > 0).length,
    highRiskScenarios,
  };
}

function riskLevel(score) {
  if (score >= 70) return 'high';
  if (score >= 35) return 'medium';
  if (score > 0) return 'low';
  return 'stable';
}

// ── Status derivation ─────────────────────────────────────────────────────────

function deriveScenarioStatus(scenario, allResults, summary) {
  const required = allResults.filter(r => r.required !== false);
  const anyRequiredFailed = required.some(r => r.status === 'failed' || r.status === 'blocked');

  if (anyRequiredFailed) return 'failed';
  if (summary.skipped   === allResults.length) return 'skipped';
  if (summary.blocked   > 0) return 'blocked';
  // partial: all required steps ultimately passed, but at least one needed retries
  if (required.some(r => r.status === 'retried_then_passed')) return 'partial';
  return 'passed';
}
