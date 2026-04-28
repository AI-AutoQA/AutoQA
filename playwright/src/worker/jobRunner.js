/**
 * src/runner.js
 *
 * Bridges incoming SQS jobs to the in-process QA analysis & execution
 * engine. All progress / terminal-state updates are pushed to Redis so
 * the backend can poll (`autoqa:status:{jobId}`) or subscribe
 * (`autoqa:progress:{jobId}`) in real time.
 *
 * Job payload (received from backend via SQS):
 * {
 *   jobType?:       'PAGE_DISCOVER' | 'PAGE_ELEMENT_DISCOVER' | 'QA_EXECUTE',
 *   jobId:          number | string,              // required
 *   projectId?:     number,
 *   pageUrl?:       string,                       // backend QA pipeline URL field
 *   baseUrl?:       string,                       // legacy URL field
 *   testType?:      'smoke' | 'analyze' | 'crawl' | 'scenario',
 *   suite?:         object,                       // QA scenario suite (testType=scenario)
 *   analysisReport?:object,                       // optional inline analysisReport
 *   credentials?:   { username, password },
 *   authHints?:     object,
 *   crawlOptions?:  { maxPages, maxDepth, ... }
 * }
 *
 * Status snapshot (Redis key `autoqa:status:{jobId}`, TTL 1h):
 * {
 *   jobId, projectId, testType,
 *   status:      'RUNNING' | 'PASSED' | 'FAILED' | 'ERROR',
 *   totalTests, passedTests, failedTests,
 *   durationMs,
 *   reportUrl,
 *   errorMessage?,
 *   startedAt, updatedAt, completedAt?
 * }
 */

import { publishProgress, publishStatus } from '../infra/redisReporter.js';
import { runAnalysis }      from '../core/qa-analysis/runAnalysis.js';
import { runCrawl }         from '../core/qa-analysis/crawl/crawlRunner.js';
import { runScenarioSuite } from '../core/qa-execution/index.js';
import { generateJobId }    from '../core/qa-analysis/utils.js';
import { publishResultEvent } from './resultPublisher.js';

/**
 * Execute a single job message received from SQS.
 * Resolves after a terminal status/result event is published. If result SQS
 * publishing fails, the error bubbles up so the source SQS message is retried.
 */
export async function runJob(job, context = {}) {
  const {
    jobType,
    jobId,
    reportId: legacyReportId = null,
    projectId      = null,
    baseUrl,
    pageUrl,
    pageIndex      = null,
    scenarioIndex  = null,
    testBrowser    = null,
    testType       = 'smoke',
    suite          = null,
    analysisReport = null,
    credentials    = null,
    authHints      = null,
    crawlOptions   = null,
  } = job ?? {};

  const effectiveJobId = String(jobId ?? legacyReportId ?? generateJobId());
  const effectiveJobType = normalizeJobType(jobType, testType);
  const effectiveTestType = normalizeTestType(effectiveJobType, testType);
  const targetUrl = baseUrl ?? pageUrl;

  const startedAt = new Date();
  const startedTs = Date.now();

  const log = async (message) => {
    await publishProgress(effectiveJobId, { message, jobType: effectiveJobType });
    console.log(`[JOB ${effectiveJobId}] ${message}`);
  };

  // Mark RUNNING immediately so the backend's poller sees it.
  await publishStatus(effectiveJobId, {
    projectId,
    jobType: effectiveJobType,
    testType: effectiveTestType,
    pageIndex,
    scenarioIndex,
    testBrowser,
    status:    'RUNNING',
    startedAt: startedAt.toISOString(),
  });

  try {
    await log(`AutoQA 실행 시작 (jobType=${effectiveJobType}, testType=${effectiveTestType})`);

    let outcome;
    switch (effectiveTestType) {
      case 'crawl':
        outcome = await handleCrawl({ jobId: effectiveJobId, baseUrl: targetUrl, credentials, authHints, crawlOptions, log });
        break;

      case 'scenario':
        outcome = await handleScenario({ suite, analysisReport, credentials, log });
        break;

      case 'scenario-generate':
        throw new Error('SCENARIO_GENERATE는 Playwright 실행 대상이 아닙니다. AI worker/ai-queue로 라우팅해야 합니다.');

      case 'smoke':
      case 'analyze':
      default:
        outcome = await handleAnalyze({ jobId: effectiveJobId, baseUrl: targetUrl, log });
        break;
    }

    const durationMs  = Date.now() - startedTs;
    const completedAt = new Date().toISOString();

    await publishStatus(effectiveJobId, {
      projectId,
      jobType: effectiveJobType,
      testType: effectiveTestType,
      pageIndex,
      scenarioIndex,
      testBrowser,
      status:      outcome.status,
      totalTests:  outcome.totalTests   ?? 1,
      passedTests: outcome.passedTests  ?? (outcome.status === 'PASSED' ? 1 : 0),
      failedTests: outcome.failedTests  ?? (outcome.status === 'PASSED' ? 0 : 1),
      durationMs,
      reportUrl:   outcome.reportUrl ?? null,
      startedAt:   startedAt.toISOString(),
      completedAt,
    });

    await log(`완료 (${(durationMs / 1000).toFixed(1)}s) → ${outcome.status}`);
    await publishResultEvent(buildResultEvent({
      job,
      context,
      jobId: effectiveJobId,
      jobType: effectiveJobType,
      testType: effectiveTestType,
      status: outcome.status,
      durationMs,
      outcome,
      completedAt,
    }));
  } catch (err) {
    const msg = err.message || String(err);
    console.error(`[RUNNER] Job ${effectiveJobId} error:`, err);
    await log(`오류 발생: ${msg}`).catch(() => {});

    const durationMs = Date.now() - startedTs;
    const completedAt = new Date().toISOString();

    await publishStatus(effectiveJobId, {
      projectId,
      jobType: effectiveJobType,
      testType: effectiveTestType,
      pageIndex,
      scenarioIndex,
      testBrowser,
      status:       'ERROR',
      totalTests:   0,
      passedTests:  0,
      failedTests:  0,
      durationMs,
      reportUrl:    null,
      errorMessage: msg,
      startedAt:    startedAt.toISOString(),
      completedAt,
    }).catch(() => {});

    await publishResultEvent(buildResultEvent({
      job,
      context,
      jobId: effectiveJobId,
      jobType: effectiveJobType,
      testType: effectiveTestType,
      status: 'ERROR',
      durationMs,
      errorMessage: msg,
      completedAt,
    }));
  }
}

// ── Handlers ────────────────────────────────────────────────────────────────

async function handleAnalyze({ jobId, baseUrl, log }) {
  if (!baseUrl) throw new Error('baseUrl is required for analyze');
  await log(`단일 페이지 분석: ${baseUrl}`);

  const result = await runAnalysis({
    jobId:       String(jobId),
    originalUrl: baseUrl,
    requestUrl:  baseUrl,
  });

  return {
    status:    'PASSED',
    reportUrl: result?.outputPath ?? null,
    summary:   result?.summary ?? null,
  };
}

async function handleCrawl({ jobId, baseUrl, credentials, authHints, crawlOptions, log }) {
  if (!baseUrl) throw new Error('baseUrl is required for crawl');
  await log(`크롤 시작: ${baseUrl}`);

  const result = await runCrawl({
    jobId:        String(jobId ?? generateJobId()),
    originalUrl:  baseUrl,
    requestUrl:   null,
    crawlOptions: crawlOptions ?? {},
    credentials:  credentials  ?? null,
    authHints:    authHints    ?? null,
  });

  const summary = result?.finalReport?.crawlSummary ?? {};
  const totalPages = result?.finalReport?.pages?.length ?? summary.totalQueueEnqueued ?? 1;
  const failedPages = summary.totalPagesFailed ?? 0;
  const passedPages = Math.max(totalPages - failedPages, 0);

  return {
    status:      failedPages > 0 && passedPages === 0 ? 'FAILED' : 'PASSED',
    totalTests:  totalPages,
    passedTests: passedPages,
    failedTests: failedPages,
    reportUrl:   result?.outputPath ?? null,
    pages:       result?.finalReport?.pages ?? [],
    summary,
  };
}

async function handleScenario({ suite, analysisReport, credentials, log }) {
  if (!suite) throw new Error('suite payload is required for scenario testType');
  await log(`시나리오 스위트 실행: ${suite.suiteId ?? '(unnamed)'}`);

  const { suiteReport, runId } = await runScenarioSuite({
    suite,
    analysisReport,
    credentials: credentials ?? {},
    headless:    true,
  });

  const total  = suiteReport?.summary?.total  ?? suiteReport?.scenarios?.length ?? 0;
  const passed = suiteReport?.summary?.passed ?? 0;
  const failed = suiteReport?.summary?.failed ?? Math.max(total - passed, 0);

  return {
    status:      suiteReport?.status === 'passed' ? 'PASSED' : 'FAILED',
    totalTests:  total,
    passedTests: passed,
    failedTests: failed,
    reportUrl:   `outputs/qa-runs/${runId}/`,
    summary:     suiteReport?.summary ?? null,
  };
}

function normalizeJobType(jobType, testType) {
  if (jobType) return jobType;
  if (testType === 'crawl') return 'PAGE_DISCOVER';
  if (testType === 'scenario') return 'QA_EXECUTE';
  if (testType === 'analyze' || testType === 'smoke') return 'PAGE_ELEMENT_DISCOVER';
  return 'PLAYWRIGHT_JOB';
}

function normalizeTestType(jobType, testType) {
  switch (jobType) {
    case 'PAGE_DISCOVER':
      return 'crawl';
    case 'PAGE_ELEMENT_DISCOVER':
      return 'analyze';
    case 'QA_EXECUTE':
      return 'scenario';
    case 'SCENARIO_GENERATE':
      return 'scenario-generate';
    default:
      return testType || 'smoke';
  }
}

function buildResultEvent({ job, context, jobId, jobType, testType, status, durationMs, outcome = null, errorMessage = null, completedAt }) {
  return {
    eventType: terminalEventType(jobType, status),
    jobType,
    testType,
    status,
    jobId,
    projectId: job?.projectId ?? null,
    pageIndex: job?.pageIndex ?? null,
    scenarioIndex: job?.scenarioIndex ?? null,
    pageUrl: job?.pageUrl ?? job?.baseUrl ?? null,
    testBrowser: job?.testBrowser ?? null,
    sourceQueue: context?.sourceQueue ?? null,
    durationMs,
    completedAt,
    reportUrl: outcome?.reportUrl ?? null,
    totalTests: outcome?.totalTests ?? null,
    passedTests: outcome?.passedTests ?? null,
    failedTests: outcome?.failedTests ?? null,
    summary: outcome?.summary ?? null,
    pages: outcome?.pages ?? undefined,
    errorMessage,
  };
}

function terminalEventType(jobType, status) {
  const suffix = status === 'PASSED' ? 'DONE' : 'FAILED';
  return `${jobType || 'PLAYWRIGHT_JOB'}_${suffix}`;
}
