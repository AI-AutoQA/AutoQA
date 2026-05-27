import { publishRealtimeEvent } from '../infra/redisReporter.js';

const MAX_FAILURE_ITEMS = 10;
const MAX_SCREENSHOTS = 10;

export function createRealtimePublisher(baseContext = {}) {
  let sequence = 0;
  let active = 0;
  const queue = [];
  const pending = new Set();
  const concurrency = Math.max(1, parseInt(process.env.QA_REALTIME_EVENT_CONCURRENCY || '2', 10) || 2);

  async function publish(event = {}) {
    const jobId = String(baseContext.jobId ?? event.jobId ?? '');
    if (!jobId) return;

    sequence += 1;
    await publishRealtimeEvent(jobId, {
      sequence,
      projectId: baseContext.projectId ?? null,
      jobType: baseContext.jobType ?? event.jobType ?? null,
      testType: baseContext.testType ?? event.testType ?? null,
      pageIndex: baseContext.pageIndex ?? event.pageIndex ?? null,
      scenarioIndex: baseContext.scenarioIndex ?? event.scenarioIndex ?? null,
      testBrowser: baseContext.testBrowser ?? event.testBrowser ?? null,
      ...event,
      jobId,
    });
  }

  function pump() {
    while (active < concurrency && queue.length > 0) {
      const task = queue.shift();
      active += 1;
      publish(task.event)
        .catch(() => {})
        .finally(() => {
          active -= 1;
          task.resolve();
          pump();
        });
    }
  }

  async function waitForIdle() {
    while (queue.length > 0 || active > 0 || pending.size > 0) {
      await Promise.allSettled([...pending]);
    }
  }

  function emitRealtime(event = {}) {
    const promise = new Promise((resolve) => {
      queue.push({ event, resolve });
    });
    pending.add(promise);
    promise.finally(() => pending.delete(promise));
    pump();
    return Promise.resolve({ queued: true });
  }

  emitRealtime.waitForIdle = waitForIdle;
  return emitRealtime;
}

export function buildAnalysisArtifactsReadyEvent({ finalReport, artifacts = {}, status = 'PASSED', reportUrl = null }) {
  const summary = finalReport?.crawlSummary ?? {};
  const totalPages = finalReport?.pages?.length ?? summary.totalQueueEnqueued ?? 0;
  const completedPages = completedAnalysisPageCount(summary, totalPages);
  const failedPages = Number(summary.totalPagesFailed ?? 0) + Number(summary.totalManualVerificationRequired ?? 0);
  const graph = summarizeGraph(finalReport, artifacts);
  const failures = summarizeAnalysisPages(finalReport)
    .filter((page) => page.failureReason)
    .slice(0, MAX_FAILURE_ITEMS);
  const log = failedPages > 0
    ? `분석이 완료되었습니다. ${completedPages}/${totalPages}개 페이지를 처리했고, 확인이 필요한 페이지가 ${failedPages}개 있습니다.`
    : `분석이 완료되었습니다. ${completedPages}/${totalPages}개 페이지를 처리했습니다.`;

  return {
    eventType: 'ANALYSIS_ARTIFACTS_READY',
    stage: 'analysis',
    status,
    log,
    message: log,
    progress: buildProgress('analysis', 'page', completedPages, totalPages),
    analysis: {
      summary: {
        totalPages,
        completedPages,
        analyzedPages: Number(summary.totalPagesAnalyzed ?? 0),
        failedPages,
        skippedPages: Number(summary.totalPagesSkipped ?? 0),
        outOfScopePages: Number(summary.totalPagesOutOfScope ?? 0),
      },
      graph,
      failures,
    },
    artifacts: compactObject({
      analysisS3Url: artifacts.analysisS3Url ?? reportUrl ?? null,
      analysisSummaryS3Url: artifacts.analysisSummaryS3Url ?? artifacts.briefS3Url ?? null,
    }),
  };
}

export function buildExecutionArtifactsReadyEvent({ suiteReport, status, summary, resultS3Url, failureArtifacts = [] }) {
  const scenarioReports = suiteReport?.scenarioReports ?? [];
  const total = summary?.totalScenarios ?? scenarioReports.length;
  const completed = (summary?.passed ?? 0) + (summary?.partial ?? 0) + (summary?.failed ?? 0);
  const failedScenarios = scenarioReports
    .map(summarizeFailedScenario)
    .filter(Boolean)
    .slice(0, MAX_FAILURE_ITEMS);
  const failureScreenshots = summarizeFailureScreenshots(failureArtifacts).slice(0, MAX_SCREENSHOTS);
  const failedCount = summary?.failed ?? failedScenarios.length;
  const partialCount = summary?.partial ?? 0;
  const log = failedCount > 0 || partialCount > 0
    ? `QA 실행이 완료되었습니다. 통과 ${summary?.passed ?? 0}개, 부분 성공 ${partialCount}개, 실패 ${failedCount}개입니다.`
    : `QA 실행이 완료되었습니다. ${summary?.passed ?? completed}/${total}개 시나리오가 통과했습니다.`;

  return {
    eventType: 'EXECUTION_ARTIFACTS_READY',
    stage: 'execute',
    status,
    log,
    message: log,
    progress: buildProgress('execute', 'scenario', completed, total),
    execution: {
      suiteId: suiteReport?.suiteId ?? null,
      suiteName: suiteReport?.suiteName ?? null,
      summary: {
        totalScenarios: total,
        passed: summary?.passed ?? 0,
        partial: partialCount,
        failed: failedCount,
      },
      failedScenarios,
    },
    artifacts: compactObject({
      resultS3Url: resultS3Url ?? null,
      failureScreenshots,
    }),
  };
}

export function buildKoreanStatusLabel(status) {
  switch (String(status ?? '').toLowerCase()) {
    case 'running':
      return '진행 중';
    case 'passed':
    case 'retried_then_passed':
    case 'passed_with_warnings':
    case 'analyzed_successfully':
    case 'analyzed_new_page':
      return '성공';
    case 'partial':
    case 'analyzed_partially':
    case 'screenshot_only_no_dom':
      return '부분 성공';
    case 'failed':
    case 'error':
      return '실패';
    case 'skipped':
    case 'skipped_prior_run':
    case 'skipped_existing_page':
      return '건너뜀';
    case 'blocked':
    case 'manual_verification_required':
      return '확인 필요';
    case 'stopped_out_of_scope':
    case 'stopped_redirect_out_of_scope':
      return '범위 밖';
    default:
      return status ? String(status) : '알 수 없음';
  }
}

function summarizeAnalysisPages(finalReport) {
  const reportByArtifact = new Map((finalReport?.pageReports ?? []).map((page) => [page.artifactSafeName, page]));
  return (finalReport?.pages ?? []).map((page) => {
    const report = reportByArtifact.get(page.artifactSafeName) ?? {};
    const failureReason = page.error ?? page.reason ?? null;
    return {
      pageIndex: page.pageIndex ?? report.pageIndex ?? null,
      url: report.url ?? page.url ?? null,
      title: report.title ?? null,
      status: page.status ?? null,
      statusLabel: buildKoreanStatusLabel(page.status),
      failureReason,
    };
  });
}

function summarizeGraph(finalReport, artifacts) {
  const graphStats = finalReport?.graphVisualization?.graphStats ?? finalReport?.graphStats ?? artifacts?.graphArtifacts?.graphStats ?? {};
  return {
    nodeCount: graphStats.totalNodes ?? 0,
    edgeCount: graphStats.totalEdges ?? 0,
  };
}

function summarizeFailedScenario(report) {
  if (!report || report.status === 'passed') return null;
  const failedSteps = (report.stepResults ?? [])
    .map((step, index) => summarizeFailedStep(step, index))
    .filter(Boolean)
    .slice(0, MAX_FAILURE_ITEMS);

  return {
    scenarioId: report.scenarioId ?? null,
    scenarioName: report.scenarioName ?? report.name ?? report.title ?? null,
    status: report.status ?? null,
    failedSteps,
  };
}

function summarizeFailedStep(step, index) {
  if (!step || !(step.status === 'failed' || step.status === 'blocked')) return null;
  const screenshot = (step.artifacts ?? []).find((artifact) => artifact?.type === 'screenshot');
  const failureReason = step.error ?? step.assertionResult?.message ?? '스텝 실행에 실패했습니다.';
  return {
    stepIndex: index + 1,
    stepId: step.stepId ?? null,
    name: step.name ?? step.type ?? null,
    failureReason,
    screenshotAvailable: Boolean(screenshot),
  };
}

function summarizeFailureScreenshots(artifacts = []) {
  return artifacts
    .filter((artifact) => artifact?.type === 'screenshot' && artifact?.s3Url)
    .map((artifact) => ({
      scenarioId: artifact.scenarioId ?? null,
      stepId: parseFailureStepId(artifact.label),
      s3Url: artifact.s3Url,
    }));
}

function parseFailureStepId(label) {
  if (!label || typeof label !== 'string') return null;
  const match = label.match(/^failure:\s*(.+)$/i);
  return match?.[1] ?? null;
}

function completedAnalysisPageCount(summary, fallbackTotal) {
  const known = [
    summary.totalPagesAnalyzed,
    summary.totalPagesSkipped,
    summary.totalPagesFailed,
    summary.totalPagesOutOfScope,
    summary.totalManualVerificationRequired,
  ].reduce((sum, value) => sum + (Number(value) || 0), 0);
  return known || fallbackTotal || 0;
}

function buildProgress(scope, unit, current, total) {
  return {
    scope,
    unit,
    current,
    total,
    percent: percent(current, total),
  };
}

function percent(current, total) {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((current / total) * 100)));
}

function compactObject(value) {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null));
}
