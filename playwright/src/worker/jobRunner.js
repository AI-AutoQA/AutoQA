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
 *   jobType?:       'PAGE_ANALYSIS' | 'PAGE_DISCOVER' | 'PAGE_ELEMENT_DISCOVER' | 'QA_EXECUTE',
 *   jobId:          number | string,              // required
 *   projectId?:     number,
 *   pageUrl?:       string,                       // backend QA pipeline URL field
 *   baseUrl?:       string,                       // legacy URL field
 *   testType?:      'smoke' | 'analyze' | 'crawl' | 'scenario',
 *   suite?:         object,                       // QA scenario suite (testType=scenario)
 *   analysisReport?:object,                       // optional inline analysisReport
 *   analysisS3Url?: string,                       // s3://.../final-report.json
 *   suiteS3Url?:    string,                       // s3://.../analysis-summary_qa_scenarios.json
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
import path from 'node:path';
import { runAnalysis }      from '../core/qa-analysis/runAnalysis.js';
import { runCrawl }         from '../core/qa-analysis/crawl/crawlRunner.js';
import { runScenarioSuite } from '../core/qa-execution/index.js';
import { generateJobId }    from '../core/qa-analysis/utils.js';
import {
  buildArtifactPrefix,
  buildS3Url,
  deleteS3Artifact,
  fetchFileArtifact,
  fetchJsonArtifact,
  isS3Configured,
  uploadQaExecutionArtifactImmediate,
  uploadQaExecutionArtifacts,
  uploadJsonArtifact,
  uploadPageAnalysisArtifacts,
} from '../infra/s3Artifacts.js';
import { publishResultEvent } from './resultPublisher.js';
import { createArtifactUploadQueue } from './artifactUploadQueue.js';
import { fetchCredentialSecret } from '../infra/secretsClient.js';
import {
  buildAnalysisArtifactsReadyEvent,
  buildExecutionArtifactsReadyEvent,
  createRealtimePublisher,
} from './realtimeEvents.js';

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
    analysisS3Url: rawAnalysisS3Url = null,
    analysisReportS3Url = null,
    finalReportS3Url    = null,
    suiteS3Url: rawSuiteS3Url = null,
    qaSuiteS3Url       = null,
    scenarioSuiteS3Url = null,
    executionOptions = null,
    credentials    = null,
    credentialSecretRef = null,
    authHints      = null,
    crawlOptions   = null,
  } = job ?? {};

  const analysisS3Url = rawAnalysisS3Url ?? analysisReportS3Url ?? finalReportS3Url;
  const suiteS3Url = rawSuiteS3Url ?? qaSuiteS3Url ?? scenarioSuiteS3Url;

  // Backend 가 평문 credentials 대신 SM 의 secretRef 만 메시지에 첨부.
  // 평문이 들어있는 레거시 경로 (직접 credentials 필드) 와 양립.
  let effectiveCredentials = credentials;
  if (!effectiveCredentials && credentialSecretRef) {
    effectiveCredentials = await fetchCredentialSecret(credentialSecretRef);
    if (effectiveCredentials) {
      console.log(`[JOB] credentials hydrated from Secrets Manager (ref=${credentialSecretRef})`);
    } else {
      console.warn(`[JOB] credentialSecretRef present but secret not retrievable; proceeding without auth`);
    }
  }

  const effectiveJobId = String(jobId ?? legacyReportId ?? generateJobId());
  const effectiveJobType = normalizeJobType(jobType, testType);
  const effectiveTestType = normalizeTestType(effectiveJobType, testType);
  const targetUrl = baseUrl ?? pageUrl;

  const startedAt = new Date();
  const startedTs = Date.now();
  const emitRealtime = createRealtimePublisher({
    jobId: effectiveJobId,
    projectId,
    jobType: effectiveJobType,
    testType: effectiveTestType,
    pageIndex,
    scenarioIndex,
    testBrowser,
  });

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
  const jobStartedLog = `작업을 시작합니다. 유형: ${effectiveJobType}, 실행 단계: ${effectiveTestType}.`;
  await emitRealtime({
    eventType: 'PLAYWRIGHT_JOB_STARTED',
    stage: effectiveTestType === 'scenario' ? 'execute' : 'analysis',
    status: 'RUNNING',
    log: jobStartedLog,
    message: jobStartedLog,
    target: { url: targetUrl ?? null },
  });

  try {
    await log(`AutoQA 실행 시작 (jobType=${effectiveJobType}, testType=${effectiveTestType})`);

    let outcome;
    switch (effectiveTestType) {
      case 'page-analysis':
        outcome = await handlePageAnalysis({ jobId: effectiveJobId, baseUrl: targetUrl, credentials: effectiveCredentials, authHints, crawlOptions, log, emitRealtime });
        break;

      case 'crawl':
        outcome = await handleCrawl({ jobId: effectiveJobId, baseUrl: targetUrl, credentials: effectiveCredentials, authHints, crawlOptions, log, emitRealtime });
        break;

      case 'scenario':
        outcome = await handleScenario({ jobId: effectiveJobId, suite, analysisReport, analysisS3Url, suiteS3Url, credentials: effectiveCredentials, executionOptions, log, emitRealtime });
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
    const jobCompletedLog = `작업이 완료되었습니다. 최종 상태는 ${outcome.status}입니다. 소요 시간은 ${(durationMs / 1000).toFixed(1)}초입니다.`;
    await emitRealtime({
      eventType: 'PLAYWRIGHT_JOB_COMPLETED',
      stage: effectiveTestType === 'scenario' ? 'execute' : 'analysis',
      status: outcome.status,
      log: jobCompletedLog,
      message: jobCompletedLog,
      durationMs,
      artifacts: buildRealtimeCompletionArtifacts(effectiveTestType, outcome),
    });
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

    await emitRealtime({
      eventType: 'PLAYWRIGHT_JOB_FAILED',
      stage: effectiveTestType === 'scenario' ? 'execute' : 'analysis',
      status: 'ERROR',
      log: `작업이 실패했습니다. 이유: ${msg}`,
      message: `작업이 실패했습니다. 이유: ${msg}`,
      error: { message: msg },
      durationMs,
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

  if (typeof emitRealtime.waitForIdle === 'function') {
    await emitRealtime.waitForIdle().catch(() => {});
  }
}

// ── Handlers ────────────────────────────────────────────────────────────────

async function handlePageAnalysis({ jobId, baseUrl, credentials, authHints, crawlOptions, log, emitRealtime }) {
  if (!baseUrl) throw new Error('pageUrl is required for PAGE_ANALYSIS');
  await log(`페이지 분석 시작: ${baseUrl}`);
  const analysisStartedLog = `URL 분석을 시작합니다: ${baseUrl}`;
  await emitRealtime({
    eventType: 'ANALYSIS_STARTED',
    stage: 'analysis',
    status: 'RUNNING',
    log: analysisStartedLog,
    message: analysisStartedLog,
    progress: { scope: 'analysis', unit: 'page', current: 0, total: crawlOptions?.maxPages ?? null, percent: 0 },
    target: { url: baseUrl },
  });

  const result = await runCrawl({
    jobId:        String(jobId),
    originalUrl:  baseUrl,
    requestUrl:   null,
    crawlOptions: crawlOptions ?? {},
    credentials:  credentials  ?? null,
    authHints:    authHints    ?? null,
    onEvent:      emitRealtime,
  });

  let artifacts = {};
  let reportUrl = result?.outputPath ?? null;

  if (isS3Configured()) {
    await log('페이지 분석 산출물 S3 업로드 시작');
    artifacts = await uploadPageAnalysisArtifacts({
      jobId,
      outputPath: result.outputPath,
      finalReport: result.finalReport,
    });
    reportUrl = artifacts.analysisS3Url;
  }

  const summary = result?.finalReport?.crawlSummary ?? {};
  const totalPages = result?.finalReport?.pages?.length ?? summary.totalQueueEnqueued ?? 1;
  const manualVerificationPages = summary.totalManualVerificationRequired ?? 0;
  const failedPages = (summary.totalPagesFailed ?? 0) + manualVerificationPages;
  const passedPages = Math.max(totalPages - failedPages, 0);

  const outcome = {
    status:      failedPages > 0 && passedPages === 0 ? 'FAILED' : 'PASSED',
    totalTests:  totalPages,
    passedTests: passedPages,
    failedTests: failedPages,
    manualVerificationRequired: manualVerificationPages,
    reportUrl,
    pages:       result?.finalReport?.pages ?? [],
    summary,
    ...artifacts,
  };
  await emitRealtime(buildAnalysisArtifactsReadyEvent({
    finalReport: result?.finalReport,
    artifacts,
    status: outcome.status,
    reportUrl,
  }));
  return outcome;
}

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

async function handleCrawl({ jobId, baseUrl, credentials, authHints, crawlOptions, log, emitRealtime }) {
  if (!baseUrl) throw new Error('baseUrl is required for crawl');
  await log(`크롤 시작: ${baseUrl}`);
  const analysisStartedLog = `URL 분석을 시작합니다: ${baseUrl}`;
  await emitRealtime({
    eventType: 'ANALYSIS_STARTED',
    stage: 'analysis',
    status: 'RUNNING',
    log: analysisStartedLog,
    message: analysisStartedLog,
    progress: { scope: 'analysis', unit: 'page', current: 0, total: crawlOptions?.maxPages ?? null, percent: 0 },
    target: { url: baseUrl },
  });

  const result = await runCrawl({
    jobId:        String(jobId ?? generateJobId()),
    originalUrl:  baseUrl,
    requestUrl:   null,
    crawlOptions: crawlOptions ?? {},
    credentials:  credentials  ?? null,
    authHints:    authHints    ?? null,
    onEvent:      emitRealtime,
  });

  const summary = result?.finalReport?.crawlSummary ?? {};
  const totalPages = result?.finalReport?.pages?.length ?? summary.totalQueueEnqueued ?? 1;
  const failedPages = summary.totalPagesFailed ?? 0;
  const passedPages = Math.max(totalPages - failedPages, 0);
  let artifacts = {};
  let reportUrl = result?.outputPath ?? null;

  if (isS3Configured()) {
    await log('분석 산출물 S3 업로드 시작');
    artifacts = await uploadPageAnalysisArtifacts({
      jobId,
      outputPath: result.outputPath,
      finalReport: result.finalReport,
    });
    reportUrl = artifacts.analysisS3Url;
  }

  const outcome = {
    status:      failedPages > 0 && passedPages === 0 ? 'FAILED' : 'PASSED',
    totalTests:  totalPages,
    passedTests: passedPages,
    failedTests: failedPages,
    reportUrl,
    pages:       result?.finalReport?.pages ?? [],
    summary,
    ...artifacts,
  };
  await emitRealtime(buildAnalysisArtifactsReadyEvent({
    finalReport: result?.finalReport,
    artifacts,
    status: outcome.status,
    reportUrl,
  }));
  return outcome;
}

async function handleScenario({ jobId, suite, analysisReport, analysisS3Url, suiteS3Url, credentials, executionOptions, log, emitRealtime }) {
  let effectiveSuite = suite;
  if (!effectiveSuite && suiteS3Url) {
    await log(`시나리오 스위트 S3 로드: ${suiteS3Url}`);
    effectiveSuite = await fetchJsonArtifact(suiteS3Url);
  }
  if (!effectiveSuite) throw new Error('suite payload or suiteS3Url is required for QA_EXECUTE');

  let effectiveAnalysisReport = analysisReport;
  if (!effectiveAnalysisReport && analysisS3Url) {
    await log(`분석 리포트 S3 로드: ${analysisS3Url}`);
    effectiveAnalysisReport = await fetchJsonArtifact(analysisS3Url);
  }

  const authSessionState = await resolveAnalysisStorageState({
    jobId,
    analysisReport: effectiveAnalysisReport,
    log,
  });

  await log(`시나리오 스위트 실행: ${effectiveSuite.suiteId ?? '(unnamed)'}`);
  const executionRequestedLog = `QA 실행 준비가 완료되었습니다. 시나리오 묶음: ${effectiveSuite.name ?? effectiveSuite.title ?? effectiveSuite.suiteId ?? '이름 없음'}.`;
  await emitRealtime({
    eventType: 'EXECUTION_REQUESTED',
    stage: 'execute',
    status: 'RUNNING',
    log: executionRequestedLog,
    message: executionRequestedLog,
    execution: {
      suiteId: effectiveSuite.suiteId ?? null,
      suiteName: effectiveSuite.name ?? effectiveSuite.title ?? null,
    },
  });

  const artifactUploadQueue = isS3Configured()
    ? createArtifactUploadQueue({
        uploadArtifact: (artifact) => uploadQaExecutionArtifactImmediate({
          jobId,
          expiresIn: 3600,
          ...artifact,
        }),
        emitRealtime,
        concurrency: executionOptions?.artifactUploadConcurrency,
      })
    : null;
  const artifactUploader = artifactUploadQueue
    ? Object.assign((artifact) => artifactUploadQueue.enqueue(artifact), {
        waitForIdle: () => artifactUploadQueue.waitForIdle(),
      })
    : null;

  let { suiteReport, runId, outputDir } = await runScenarioSuite({
    suite: effectiveSuite,
    analysisReport: effectiveAnalysisReport,
    credentials: credentials ?? {},
    storageStatePath: authSessionState?.storageStatePath ?? null,
    headless:    executionOptions?.headless ?? true,
    maxParallelScenarios: executionOptions?.maxParallelScenarios,
    artifactSize: executionOptions?.artifactSize ?? executionOptions?.artifactResolution,
    artifactUploader,
    onEvent:    emitRealtime,
  });

  const summary = buildExecuteSummary(suiteReport);
  const total  = summary.totalScenarios;
  const passed = summary.passed;
  const failed = summary.failed;
  const status = normalizeExecuteStatus(suiteReport?.status);

  let resultS3Url = null;
  let artifactPrefix = null;
  let executionArtifacts = [];
  let failureArtifacts = [];
  if (isS3Configured()) {
    await log('QA 실행 증적 S3 업로드 시작');
    suiteReport = await uploadQaExecutionArtifacts({
      jobId,
      suiteReport,
      outputDir,
    });
    executionArtifacts = suiteReport.executionArtifacts ?? [];
    failureArtifacts = suiteReport.failureArtifacts ?? [];

    await log('QA 실행 결과 S3 업로드 시작');
    resultS3Url = await uploadJsonArtifact({
      jobId,
      stage: 'execute',
      fileName: 'suite-report.json',
      payload: suiteReport,
    });
    const bucket = process.env.S3_BUCKET || process.env.S3_ARTIFACTS_BUCKET || process.env.AWS_S3_BUCKET;
    artifactPrefix = buildS3Url(bucket, `${buildArtifactPrefix(jobId, 'execute')}/`);
  }

  const reportUrl = resultS3Url ?? outputDir ?? `outputs/qa-runs/${runId}/`;
  const outcomeStatus = status;
  await emitRealtime(buildExecutionArtifactsReadyEvent({
    suiteReport,
    status: outcomeStatus,
    summary,
    resultS3Url,
    failureArtifacts,
  }));

  if (authSessionState?.storageStateS3Url) {
    await deleteS3Artifact(authSessionState.storageStateS3Url)
      .then(() => log('분석 인증 세션 S3 artifact 정리 완료'))
      .catch((error) => log(`분석 인증 세션 S3 artifact 정리 실패: ${error.message}`));
  }

  return {
    status,
    totalTests:  total,
    passedTests: passed,
    failedTests: failed,
    reportUrl,
    analysisS3Url,
    suiteS3Url,
    resultS3Url,
    artifactPrefix,
    executionArtifacts,
    failureArtifacts,
    summary,
  };
}

async function resolveAnalysisStorageState({ jobId, analysisReport, log }) {
  const storageStateS3Url = analysisReport?.authSession?.storageStateS3Url
    ?? analysisReport?.authSession?.storageStateArtifact?.s3Url
    ?? null;

  if (!storageStateS3Url) return null;

  const destinationPath = path.join(
    'outputs',
    'qa-runs',
    'auth-sessions',
    `${safeFileSegment(jobId)}-storage-state.json`,
  );

  try {
    await fetchFileArtifact(storageStateS3Url, destinationPath);
    await log('분석 인증 세션 storageState 로드 완료 — QA 실행 컨텍스트에 재사용합니다');
    return { storageStatePath: destinationPath, storageStateS3Url };
  } catch (error) {
    await log(`분석 인증 세션 storageState 로드 실패 — credentials 템플릿만 사용합니다: ${error.message}`);
    return null;
  }
}

function safeFileSegment(value) {
  return String(value ?? 'unknown').replace(/[^a-zA-Z0-9._=-]/g, '_');
}

function normalizeJobType(jobType, testType) {
  if (jobType) return jobType;
  if (testType === 'page-analysis') return 'PAGE_ANALYSIS';
  if (testType === 'crawl') return 'PAGE_DISCOVER';
  if (testType === 'scenario') return 'QA_EXECUTE';
  if (testType === 'analyze' || testType === 'smoke') return 'PAGE_ELEMENT_DISCOVER';
  return 'PLAYWRIGHT_JOB';
}

function buildRealtimeCompletionArtifacts(testType, outcome) {
  if (testType === 'scenario') {
    return {
      resultS3Url: outcome?.resultS3Url ?? null,
    };
  }
  return {
    reportUrl: outcome?.reportUrl ?? null,
    analysisS3Url: outcome?.analysisS3Url ?? null,
  };
}

function normalizeTestType(jobType, testType) {
  switch (jobType) {
    case 'PAGE_ANALYSIS':
      return 'page-analysis';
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
    analysisSummaryS3Url: outcome?.analysisSummaryS3Url ?? undefined,
    briefS3Url: outcome?.briefS3Url ?? outcome?.analysisSummaryS3Url ?? undefined,
    summaryS3Url: outcome?.summaryS3Url ?? undefined,
    analysisS3Url: outcome?.analysisS3Url ?? job?.analysisS3Url ?? job?.analysisReportS3Url ?? job?.finalReportS3Url ?? undefined,
    suiteS3Url: outcome?.suiteS3Url ?? job?.suiteS3Url ?? job?.qaSuiteS3Url ?? job?.scenarioSuiteS3Url ?? undefined,
    resultS3Url: outcome?.resultS3Url ?? undefined,
    artifactPrefix: outcome?.artifactPrefix ?? undefined,
    pageImageArtifacts: outcome?.pageImageArtifacts ?? undefined,
    executionArtifacts: outcome?.executionArtifacts ?? undefined,
    failureArtifacts: outcome?.failureArtifacts ?? undefined,
    summary: outcome?.summary ?? null,
    pages: outcome?.pages ?? undefined,
    errorMessage,
  };
}

function terminalEventType(jobType, status) {
  const normalizedStatus = String(status || '').toUpperCase();
  const isDone = normalizedStatus === 'PASSED' || (jobType === 'QA_EXECUTE' && normalizedStatus === 'PARTIAL');
  const suffix = isDone ? 'DONE' : 'FAILED';
  return `${jobType || 'PLAYWRIGHT_JOB'}_${suffix}`;
}

function normalizeExecuteStatus(status) {
  switch (String(status || '').toLowerCase()) {
    case 'passed':
      return 'PASSED';
    case 'partial':
    case 'blocked':
      return 'PARTIAL';
    default:
      return 'FAILED';
  }
}

function buildExecuteSummary(suiteReport) {
  const suiteSummary = suiteReport?.summary ?? {};
  const scenarioReports = suiteReport?.scenarioReports ?? [];
  let assertionPassedCount = 0;
  let assertionFailedCount = 0;

  for (const report of scenarioReports) {
    assertionPassedCount += report?.summary?.assertionPassedCount ?? 0;
    assertionFailedCount += report?.summary?.assertionFailedCount ?? 0;
  }

  return {
    totalScenarios: suiteSummary.totalScenarios ?? scenarioReports.length ?? 0,
    passed: suiteSummary.passed ?? 0,
    partial: suiteSummary.partial ?? 0,
    failed: suiteSummary.failed ?? Math.max((suiteSummary.totalScenarios ?? scenarioReports.length ?? 0) - (suiteSummary.passed ?? 0), 0),
    assertionPassedCount,
    assertionFailedCount,
  };
}
