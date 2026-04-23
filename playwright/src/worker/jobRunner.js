/**
 * src/runner.js
 *
 * Bridges incoming SQS jobs to the in-process QA analysis & execution
 * engine. All progress / terminal-state updates are pushed to Redis so
 * the backend can poll (`autoqa:status:{jobId}`) or subscribe
 * (`autoqa:progress:{jobId}`) in real time.
 *
 * Job payload (received from backend via SQS_QUEUE_URL):
 * {
 *   jobId:          number | string,              // required
 *   projectId?:     number,
 *   baseUrl:        string,                       // required for analyze/crawl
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

/**
 * Execute a single job message received from SQS.
 * Always resolves — errors are reported via Redis status snapshot.
 */
export async function runJob(job) {
  const {
    jobId,
    projectId      = null,
    baseUrl,
    testType       = 'smoke',
    suite          = null,
    analysisReport = null,
    credentials    = null,
    authHints      = null,
    crawlOptions   = null,
  } = job ?? {};

  if (!jobId) {
    console.error('[RUNNER] jobId 없는 메시지 무시');
    return;
  }

  const startedAt = new Date();
  const startedTs = Date.now();

  const log = async (message) => {
    await publishProgress(jobId, { message });
    console.log(`[JOB ${jobId}] ${message}`);
  };

  // Mark RUNNING immediately so the backend's poller sees it.
  await publishStatus(jobId, {
    projectId, testType,
    status:    'RUNNING',
    startedAt: startedAt.toISOString(),
  });

  try {
    await log(`AutoQA 실행 시작 (testType=${testType})`);

    let outcome;
    switch (testType) {
      case 'crawl':
        outcome = await handleCrawl({ jobId, baseUrl, credentials, authHints, crawlOptions, log });
        break;

      case 'scenario':
        outcome = await handleScenario({ suite, analysisReport, credentials, log });
        break;

      case 'smoke':
      case 'analyze':
      default:
        outcome = await handleAnalyze({ jobId, baseUrl, log });
        break;
    }

    const durationMs  = Date.now() - startedTs;
    const completedAt = new Date().toISOString();

    await publishStatus(jobId, {
      projectId, testType,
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
  } catch (err) {
    const msg = err.message || String(err);
    console.error(`[RUNNER] Job ${jobId} error:`, err);
    await log(`오류 발생: ${msg}`).catch(() => {});

    await publishStatus(jobId, {
      projectId, testType,
      status:       'ERROR',
      totalTests:   0,
      passedTests:  0,
      failedTests:  0,
      durationMs:   Date.now() - startedTs,
      reportUrl:    null,
      errorMessage: msg,
      startedAt:    startedAt.toISOString(),
      completedAt:  new Date().toISOString(),
    }).catch(() => {});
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

  return {
    status:      'PASSED',
    totalTests:  result?.pageCount ?? 1,
    passedTests: result?.pageCount ?? 1,
    failedTests: 0,
    reportUrl:   result?.outputPath ?? null,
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
  };
}
