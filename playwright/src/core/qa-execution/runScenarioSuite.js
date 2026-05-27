import { mkdir, writeFile, unlink, stat }      from 'node:fs/promises';
import { join }                  from 'node:path';
import { randomUUID }            from 'node:crypto';

import { validateSuite }         from '../qa/validator.js';
import { resolveDefaults, applySelection } from './defaultsResolver.js';
import { loadScenarios, loadAnalysisReport } from './scenarioLoader.js';
import { launchBrowser, createScenarioContext } from './buildExecutionContext.js';
import { runScenario }           from './runScenario.js';
import { buildSuiteReport }      from './report/buildRunReport.js';
import { processWithConcurrency } from '../shared/concurrencyPool.js';
import { prepareSuiteForExecution } from './suitePreprocessor.js';

const QA_RUNS_DIR = 'outputs/qa-runs';
const AUTH_MODE_ANONYMOUS = 'anonymous';
const AUTH_MODE_AUTHENTICATED = 'authenticated';

function resolveScenarioAuthMode(scenario) {
  const explicit = scenario?.authMode ?? scenario?.metadata?.authMode;
  if (explicit === AUTH_MODE_AUTHENTICATED) return AUTH_MODE_AUTHENTICATED;
  if (explicit === AUTH_MODE_ANONYMOUS) return AUTH_MODE_ANONYMOUS;
  if (scenario?.requiresAuth === true) return AUTH_MODE_AUTHENTICATED;
  return AUTH_MODE_ANONYMOUS;
}

function makeLogger() {
  const lines = [];
  const log = (msg) => {
    console.log(`[qa] ${msg}`);
    lines.push(msg);
  };
  return { log, lines };
}

export async function runScenarioSuite({ suite, analysisReport, scenarioIds, credentials, storageStatePath = null, headless, stopOnFailure, maxParallelScenarios, artifactSize, record = true, runType, selection, onEvent = null, artifactUploader = null } = {}) {
  const { log, lines: executionLog } = makeLogger();
  const emit = async (event) => {
    if (typeof onEvent !== 'function') return;
    await onEvent(event).catch(() => {});
  };

  // 1. Load analysis report before validation so targetRef/page consistency can be checked.
  log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  log(`Suite: ${suite?.suiteId ?? '(unknown)'}  ${suite?.title ?? ''}`);

  const prepared = prepareSuiteForExecution(suite);
  const executableSuite = prepared.suite;
  if (prepared.stats.flowExpansionCount > 0 || prepared.stats.dataDrivenScenarioCount > 0) {
    log(`전처리: flows=${prepared.stats.flowExpansionCount}, data-driven scenarios=${prepared.stats.dataDrivenScenarioCount}, executable=${prepared.stats.executableScenarioCount}`);
  }
  for (const warning of prepared.warnings) log(`   ⚠ ${warning}`);

  let analysis = analysisReport ?? null;
  let reportSource = '직접 제공';
  if (!analysis) {
    analysis = await loadAnalysisReport(executableSuite);
    const jobId = executableSuite?.analysisContext?.analysisJobId ?? executableSuite?.analysisJobId;
    reportSource = analysis ? `자동 로드 (jobId=${jobId})` : '없음';
  }
  log(`분석 리포트: ${analysis ? `로드 완료 [${reportSource}]  요소 수=${analysis.elements?.length ?? 0}` : '없음 — locatorFallback 전용으로 실행'}`);

  // 2. Validate
  const validation = await validateSuite(executableSuite, { analysisReport: analysis });
  if (!validation.valid) {
    log(`❌ 유효성 검사 실패 (${validation.errors.length}개 오류):`);
    validation.errors.forEach(e => log(`   • ${e}`));
    const err = new Error(`스위트 유효성 검사 실패:\n${validation.errors.join('\n')}`);
    err.validationErrors = validation.errors;
    err.validationWarnings = validation.warnings ?? [];
    throw err;
  }
  if (validation.warnings?.length) {
    validation.warnings.forEach(w => log(`   ⚠ ${w}`));
  }
  log(`✔ 유효성 검사 통과`);

  // 3. Load defaults + scenarios
  const suiteDefaults = resolveDefaults(executableSuite, {
    headless:             headless             ?? undefined,
    stopOnFailure:        stopOnFailure        ?? undefined,
    maxParallelScenarios: maxParallelScenarios ?? undefined,
    artifactSize:         artifactSize         ?? undefined,
    runType:              runType              ?? undefined,
  });
  const hasExplicitParallel = hasExplicitParallelConfig(executableSuite, maxParallelScenarios, suiteDefaults.runType);
  // M3: scenarioIds 명시 → 그것만, 아니면 selection / runType 기반 필터
  let scenarios;
  if (Array.isArray(scenarioIds) && scenarioIds.length > 0) {
    scenarios = loadScenarios(executableSuite, scenarioIds);
  } else {
    const all = loadScenarios(executableSuite, null);
    scenarios = applySelection(all, selection ?? executableSuite?.selection ?? {}, suiteDefaults.runType);
  }
  if (scenarios.length === 0) throw new Error('스위트에서 매칭되는 시나리오를 찾을 수 없습니다.');
  log(`runType=${suiteDefaults.runType ?? '-'}  실행할 시나리오: ${scenarios.length}개  [${scenarios.map(s => s.scenarioId).join(', ')}]`);
  const suiteStartedLog = `QA 실행을 시작합니다. 총 ${scenarios.length}개 시나리오를 실행합니다.`;
  await emit({
    eventType: 'EXECUTION_SUITE_STARTED',
    stage: 'execute',
    status: 'RUNNING',
    log: suiteStartedLog,
    message: suiteStartedLog,
    progress: { scope: 'execute', unit: 'scenario', current: 0, total: scenarios.length, percent: 0 },
    execution: {
      suiteId: executableSuite?.suiteId ?? null,
      suiteName: executableSuite?.name ?? executableSuite?.title ?? null,
      scenarioCount: scenarios.length,
    },
  });

  // 4. Prepare output dirs (runId assigned now so video dirs exist before context opens)
  // Use timestamp-prefixed ID so directories sort chronologically on the filesystem.
  const ts    = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runId = `${ts}_${randomUUID().slice(0, 8)}`;
  const runDir   = join(QA_RUNS_DIR, runId);
  await mkdir(runDir, { recursive: true });

  // 5. Launch browser (reused, one context per scenario for video isolation)
  log(`브라우저: headless=${suiteDefaults.headless}  baseURL=${suiteDefaults.baseURL}`);
  if (storageStatePath) log('인증 세션: authMode=authenticated 시나리오에서만 분석 단계 storageState 재사용');
  const browser = await launchBrowser(suiteDefaults);
  const parallelBudget = resolveParallelBudget(suiteDefaults, { record, hasExplicitParallel });
  log(`브라우저 실행 완료  (record=${record}, 병렬 시나리오=${parallelBudget})`);

  const startedAt        = new Date().toISOString();
  let   abortRequested   = false;  // set when stopOnFailure triggers a fail
  let   completedScenarios = 0;

  // ── Per-scenario worker (must NOT throw — return result object) ─────────────
  async function runOneScenario(scenario, indexInBatch) {
    const safeId      = (scenario.scenarioId ?? 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
    const scenarioDir = join(runDir, safeId);
    await mkdir(scenarioDir, { recursive: true });

    const scenarioDefaults = resolveDefaults(executableSuite, {
      ...(artifactSize !== undefined ? { artifactSize } : {}),
      ...(scenario.overrides ?? {}),
      headless,
      stopOnFailure,
    });
    const scenarioAuthMode = resolveScenarioAuthMode(scenario);
    const shouldUseStorageState = scenarioAuthMode === AUTH_MODE_AUTHENTICATED && !!storageStatePath;
    const baseContextDefaults = scenarioAuthMode === AUTH_MODE_AUTHENTICATED
      ? scenarioDefaults
      : { ...scenarioDefaults, credentials: undefined };
    const contextDefaults = shouldUseStorageState
      ? { ...baseContextDefaults, storageStatePath }
      : baseContextDefaults;
    const scenarioCredentials = scenarioAuthMode === AUTH_MODE_AUTHENTICATED
      ? (credentials ?? executableSuite.credentials ?? {})
      : {};

    const videoDir         = record ? scenarioDir : null;
    const traceOutputPath  = contextDefaults.saveTrace ? join(scenarioDir, 'trace.zip') : null;

    log(`\n[${indexInBatch + 1}/${scenarios.length}] 시나리오: ${scenario.scenarioId}  authMode=${scenarioAuthMode}  dir=${safeId}  (parallel)`);
    if (scenarioAuthMode === AUTH_MODE_AUTHENTICATED && !storageStatePath) {
      log(`┃  ⚠ authenticated 시나리오지만 재사용 가능한 분석 세션이 없어 비로그인 컨텍스트로 실행합니다.`);
    }
    const scenarioStartedLog = `${indexInBatch + 1}/${scenarios.length}번째 시나리오를 시작합니다: ${scenario.name ?? scenario.title ?? scenario.scenarioId}`;
    await emit({
      eventType: 'EXECUTION_SCENARIO_STARTED',
      stage: 'execute',
      status: 'RUNNING',
      log: scenarioStartedLog,
      message: scenarioStartedLog,
      progress: { scope: 'execute', unit: 'scenario', current: completedScenarios, total: scenarios.length, percent: percent(completedScenarios, scenarios.length) },
      scenario: {
        scenarioId: scenario.scenarioId ?? null,
        scenarioName: scenario.name ?? scenario.title ?? null,
        scenarioIndex: indexInBatch + 1,
        authMode: scenarioAuthMode,
      },
    });

    let report;
    try {
      const ctx = await createScenarioContext(browser, contextDefaults, {
        videoDir,
        traceOutputPath,
      });
      try {
        const result = await runScenario({
          suite: executableSuite,
          scenario,
          analysisReport:     analysis,
          defaults:           contextDefaults,
          credentials:        scenarioCredentials,
          page:               ctx.page,
          validationWarnings: validation.warnings ?? [],
          outputDir:          scenarioDir,
          telemetry:          ctx.telemetry,
          onEvent:            emit,
          scenarioIndex:      indexInBatch + 1,
          artifactUploader,
        });
        report = result.report;
      } finally {
        const { videoPath } = await ctx.closeContext();
        if (videoPath) {
          log(`┃  🎬 영상 저장 완료 → ${videoPath}`);
          report = report ?? {};
          report.videoPath = videoPath.replace(/\\/g, '/');
          scheduleScenarioVideoArtifact({
            artifactUploader,
            scenarioId: scenario.scenarioId,
            scenarioIndex: indexInBatch + 1,
            videoPath: report.videoPath,
            isFailureArtifact: report.status === 'failed',
            report,
          });
        }
        if (traceOutputPath) {
          try {
            await stat(traceOutputPath).then(async () => {
              await unlink(traceOutputPath).catch(() => {});
              log(`┃  trace.zip removed → ${traceOutputPath}`);
            }).catch(() => {});
          } catch { /* non-fatal */ }
        }
        if (ctx.telemetry) {
          report = report ?? {};
          report.telemetry = ctx.telemetry.summary();
        }
      }
    } catch (err) {
      log(`┃  ❌ 시나리오 [${scenario.scenarioId}] 실행 중 예외: ${err.message}`);
      report = {
        scenarioId: scenario.scenarioId,
        status:     'failed',
        error:      { message: err.message, stack: err.stack },
        outputDir:  scenarioDir.replace(/\\/g, '/'),
      };
    }

    report.authMode = report.authMode ?? scenarioAuthMode;
    report.storageStateApplied = shouldUseStorageState;
    report.outputDir = scenarioDir.replace(/\\/g, '/');
    await writeFile(join(scenarioDir, 'result.json'), JSON.stringify(report, null, 2));
    completedScenarios++;
    const scenarioStatusLabel = scenarioStatusLabelKo(report.status);
    const scenarioFinishedLog = `${indexInBatch + 1}/${scenarios.length}번째 시나리오 ${scenarioStatusLabel}: ${report.scenarioName ?? scenario.name ?? scenario.title ?? scenario.scenarioId}`;
    await emit({
      eventType: 'EXECUTION_SCENARIO_FINISHED',
      stage: 'execute',
      status: normalizeRealtimeStatus(report.status),
      log: scenarioFinishedLog,
      message: scenarioFinishedLog,
      progress: { scope: 'execute', unit: 'scenario', current: completedScenarios, total: scenarios.length, percent: percent(completedScenarios, scenarios.length) },
      scenario: {
        scenarioId: report.scenarioId ?? scenario.scenarioId ?? null,
        scenarioName: report.scenarioName ?? scenario.name ?? scenario.title ?? null,
        scenarioIndex: indexInBatch + 1,
        authMode: scenarioAuthMode,
        status: report.status ?? null,
        durationMs: report.durationMs ?? null,
      },
    });

    if (report.status === 'failed' && scenarioDefaults.stopOnFailure && !abortRequested) {
      abortRequested = true;
      log(`⛔ stopOnFailure 조건 충족 — [${scenario.scenarioId}] 실패. 진행 중인 시나리오는 완료 후 새 시나리오 디스패치 중단.`);
    }

    return report;
  }

  let scenarioReports;
  try {
    // Bounded-concurrency dispatch.  When stopOnFailure triggers, NEW scenarios
    // are skipped (in-flight ones still finish — JS has no preemptive cancel).
    const poolResults = await processWithConcurrency(
      scenarios,
      parallelBudget,
      async (scenario, i) => runOneScenario(scenario, i),
      { shouldAbort: () => abortRequested },
    );

    scenarioReports = poolResults
      .filter(r => !(r && r.skipped))           // drop scenarios skipped by abort
      .filter(Boolean);

    const skippedCount = poolResults.filter(r => r && r.skipped).length;
    if (skippedCount > 0) log(`⏭ stopOnFailure로 ${skippedCount}개 시나리오 건너띄`);
  } finally {
    await browser.close().catch(() => {});
    log(`브라우저 종료`);
  }

  if (typeof artifactUploader?.waitForIdle === 'function') {
    log('QA artifact upload queue drain start');
    await artifactUploader.waitForIdle();
    log('QA artifact upload queue drain complete');
  }

  // 6. Build + write suite report
  const suiteReport = buildSuiteReport(executableSuite, scenarioReports, startedAt);
  suiteReport.runId = runId;   // override with our pre-assigned runId

  await writeFile(join(runDir, 'suite-report.json'), JSON.stringify(suiteReport, null, 2));
  // NOTE: do not write duplicate per-scenario JSONs at run root to avoid
  // duplication — per-scenario `result.json` is written inside each scenario dir.

  const passed = scenarioReports.filter(r => r.status === 'passed').length;
  const failed = scenarioReports.filter(r => r.status === 'failed').length;
  log(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  log(`스위트 완료: 통과 ${passed} / 실패 ${failed}  →  ${runDir}`);

  return { suiteReport, runId, outputDir: runDir, executionLog };
}

function normalizeRealtimeStatus(status) {
  switch (String(status ?? '').toLowerCase()) {
    case 'passed':
      return 'PASSED';
    case 'partial':
      return 'PARTIAL';
    case 'skipped':
      return 'SKIPPED';
    case 'blocked':
      return 'BLOCKED';
    default:
      return 'FAILED';
  }
}

function scheduleScenarioVideoArtifact({ artifactUploader, scenarioId, scenarioIndex, videoPath, isFailureArtifact, report }) {
  if (typeof artifactUploader !== 'function') return null;

  const applyUploadedVideo = (uploaded) => {
    if (!uploaded?.s3Url || !report) return;
    report.videoS3Url = uploaded.s3Url;
    report.videoArtifact = {
      type: uploaded.type,
      scenarioId: uploaded.scenarioId,
      fileName: uploaded.fileName,
      label: uploaded.label,
      localPath: uploaded.localPath,
      s3Url: uploaded.s3Url,
      contentType: uploaded.contentType,
      isFailureArtifact: uploaded.isFailureArtifact,
    };
  };

  try {
    const handle = artifactUploader({
      scenarioId,
      filePath: videoPath,
      type: 'video',
      label: 'scenario recording',
      isFailureArtifact,
      realtime: {
        scenarioIndex,
      },
      onUploaded: applyUploadedVideo,
    });

    if (typeof handle?.then === 'function') {
      handle
        .then(applyUploadedVideo)
        .catch((err) => {
          const message = String(err?.message ?? err ?? 'unknown artifact upload error');
          console.warn(`[qa] video upload failed (${scenarioId ?? 'scenario'}): ${message}`);
        });
    }

    return handle;
  } catch (err) {
    const message = String(err?.message ?? err ?? 'unknown artifact upload error');
    console.warn(`[qa] video upload enqueue failed (${scenarioId ?? 'scenario'}): ${message}`);
    return null;
  }
}

function resolveParallelBudget(defaults, { record, hasExplicitParallel }) {
  const raw = Math.max(1, Number(defaults?.maxParallelScenarios) || 1);
  if (hasExplicitParallel) return raw;
  if (record && defaults?.captureOnSuccess === true) return Math.min(raw, 2);
  return raw;
}

function hasExplicitParallelConfig(suite, runtimeMaxParallel, runType) {
  if (runtimeMaxParallel != null) return true;
  const suiteDefaults = suite?.defaults ?? {};
  const policy = suiteDefaults.executionPolicy ?? suiteDefaults;
  if (policy.maxParallelScenarios != null || suiteDefaults.maxParallelScenarios != null) return true;
  if (process.env.QA_MAX_PARALLEL_SCENARIOS != null) return true;

  const normalizedRunType = String(runType ?? '').toLowerCase();
  if (normalizedRunType === 'smoke' && process.env.QA_PARALLEL_SMOKE != null) return true;
  if (normalizedRunType === 'regression' && process.env.QA_PARALLEL_REGRESSION != null) return true;
  if (normalizedRunType === 'full' && process.env.QA_PARALLEL_FULL != null) return true;
  return false;
}

function percent(current, total) {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((current / total) * 100)));
}

function scenarioStatusLabelKo(status) {
  switch (String(status ?? '').toLowerCase()) {
    case 'passed':
      return '통과';
    case 'partial':
      return '부분 성공';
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
