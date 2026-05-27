import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile, copyFile, rm } from 'node:fs/promises';
import path from 'node:path';

import { CreateBucketCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const ROOT = process.cwd();
const OUTPUTS = path.join(ROOT, 'outputs');

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const demoId = args['demo-id'] ?? 'latest';
  const bucket = args.bucket
    ?? process.env.S3_ARTIFACTS_BUCKET
    ?? process.env.AUTOQA_ARTIFACTS_BUCKET
    ?? 'autoqa-artifacts-prod';
  const s3Prefix = stripSlashes(args['s3-prefix'] ?? `demo/${demoId}`);

  const analysisPath = await resolveFileArg(args.analysis, () =>
    latestFile(path.join(OUTPUTS, 'web'), 'final-report.json'));
  const qaRunDir = await resolveDirArg(args['qa-run'], () =>
    latestDirWithFile(path.join(OUTPUTS, 'qa-runs'), 'suite-report.json'));
  const suitePath = await resolveFileArg(args.suite, async () =>
    latestSuitePath(qaRunDir, analysisPath));

  const outDir = path.resolve(args.out ?? path.join(OUTPUTS, 'demo-fixtures', demoId));
  const analysis = await readJson(analysisPath);
  let suite = enrichScenarioTitles(await readJson(suitePath));
  const suiteReportPath = path.join(qaRunDir, 'suite-report.json');
  let suiteReport = enrichSuiteReportTitles(await readJson(suiteReportPath), suite);

  if (args.template === 'qa-demo') {
    const hybrid = await buildQaDemoHybridFixture({
      args,
      suite,
      suiteReport,
      analysis,
    });
    suite = hybrid.suite;
    suiteReport = hybrid.suiteReport;
  }

  const manifest = {
    schemaVersion: '1.0',
    artifactType: 'autoqa-demo-fixture-manifest',
    demoId,
    generatedAt: new Date().toISOString(),
    source: {
      analysisPath: rel(analysisPath),
      suitePath: rel(suitePath),
      qaRunDir: rel(qaRunDir),
      suiteReportPath: rel(suiteReportPath),
    },
    target: {
      bucket,
      prefix: s3Prefix,
      rootS3Url: `s3://${bucket}/${s3Prefix}/`,
    },
  };

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await writeJson(path.join(outDir, 'demo-manifest.json'), manifest);

  await mkdir(path.join(outDir, 'analysis'), { recursive: true });
  const rewrittenAnalysis = await rewriteAndCopyAnalysisArtifacts({
    analysis,
    analysisPath,
    outDir,
    bucket,
    s3Prefix,
  });
  await writeJson(path.join(outDir, 'analysis', 'final-report.json'), rewrittenAnalysis);
  await writeJson(path.join(outDir, 'analysis', 'analysis-pages.json'), buildAnalysisPages(rewrittenAnalysis));

  await mkdir(path.join(outDir, 'scenario'), { recursive: true });
  await writeJson(path.join(outDir, 'scenario', 'suite.json'), suite);
  await writeJson(path.join(outDir, 'scenario', 'scenario-descriptions.json'), buildScenarioDescriptions(suite));

  const executeDir = path.join(outDir, 'execute');
  await mkdir(path.join(executeDir, 'videos'), { recursive: true });
  await mkdir(path.join(executeDir, 'screenshots'), { recursive: true });

  const rewrittenSuiteReport = await rewriteAndCopyArtifacts({
    suiteReport,
    qaRunDir,
    executeDir,
    bucket,
    s3Prefix,
  });
  await writeJson(path.join(executeDir, 'suite-report.json'), rewrittenSuiteReport);
  await writeJson(path.join(executeDir, 'realtime-events.json'), buildRealtimeEvents(rewrittenSuiteReport));

  if (args.upload === 'true' || args.upload === true) {
    await uploadDirectory(outDir, { bucket, prefix: s3Prefix, endpointUrl: args['endpoint-url'] });
  }

  console.log(JSON.stringify({
    status: 'ok',
    demoId,
    outputPath: rel(outDir),
    s3Root: `s3://${bucket}/${s3Prefix}/`,
    upload: Boolean(args.upload === 'true' || args.upload === true),
    scenarios: rewrittenSuiteReport.scenarioReports?.length ?? 0,
  }, null, 2));
}

async function rewriteAndCopyAnalysisArtifacts({ analysis, analysisPath, outDir, bucket, s3Prefix }) {
  const report = structuredClone(analysis);
  const pages = Array.isArray(report.pages) ? report.pages : [];
  const analysisDir = path.dirname(analysisPath);
  const targetPagesDir = path.join(outDir, 'analysis', 'pages');
  await mkdir(targetPagesDir, { recursive: true });

  for (const page of pages) {
    const safeName = page.artifactSafeName ?? page.internalPageId ?? page.pageArtifactSafeName;
    if (!safeName) continue;

    const pageDir = path.join(analysisDir, 'pages', safeName);
    const screenshot = await firstExistingFile([
      path.join(pageDir, 'baseline-annotated.png'),
      path.join(pageDir, 'baseline.png'),
      path.join(pageDir, 'challenge.png'),
    ]);
    if (!screenshot) continue;

    const fileName = path.basename(screenshot);
    const relPath = `analysis/pages/${safeName}/${fileName}`;
    const target = path.join(outDir, relPath);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(screenshot, target);

    const s3Url = `s3://${bucket}/${s3Prefix}/${relPath}`;
    page.screenshotUrl = s3Url;
    page.screenshotPresignedUrl = s3Url;
    page.imageUrl = s3Url;
  }

  return report;
}

async function rewriteAndCopyArtifacts({ suiteReport, qaRunDir, executeDir, bucket, s3Prefix }) {
  const report = structuredClone(suiteReport);
  const scenarios = Array.isArray(report.scenarioReports) ? report.scenarioReports : [];
  for (const scenario of scenarios) {
    const scenarioId = safeName(scenario.scenarioId ?? scenario.scenarioName ?? `scenario-${scenarios.indexOf(scenario) + 1}`);
    const videoSource = scenario.demoPlaceholder ? null : await findScenarioVideo(qaRunDir, scenario);
    if (videoSource) {
      const ext = path.extname(videoSource) || '.webm';
      const fileName = `${scenarioId}${ext}`;
      const relPath = `execute/videos/${fileName}`;
      await copyFile(videoSource, path.join(executeDir, 'videos', fileName));
      const s3Url = `s3://${bucket}/${s3Prefix}/${relPath}`;
      scenario.videoS3Url = s3Url;
      scenario.videoUrl = s3Url;
      scenario.videoArtifact = {
        ...(scenario.videoArtifact ?? {}),
        type: 'video',
        fileName,
        s3Url,
      };
    }

    const steps = Array.isArray(scenario.stepResults) ? scenario.stepResults : [];
    for (const [index, step] of steps.entries()) {
      const artifacts = Array.isArray(step.artifacts) ? step.artifacts : [];
      for (const artifact of artifacts) {
        if (String(artifact.type ?? '').toLowerCase() !== 'screenshot') continue;
        const source = await resolveArtifactPath(artifact.path, qaRunDir);
        if (!source) continue;
        const ext = path.extname(source) || '.png';
        const fileName = `${scenarioId}-${String(index + 1).padStart(2, '0')}-${safeName(step.stepId ?? 'step')}${ext}`;
        const relPath = `execute/screenshots/${fileName}`;
        await copyFile(source, path.join(executeDir, 'screenshots', fileName));
        artifact.fileName = fileName;
        artifact.s3Url = `s3://${bucket}/${s3Prefix}/${relPath}`;
      }
    }
  }
  return report;
}

async function findScenarioVideo(qaRunDir, scenario) {
  const candidates = [
    scenario.videoPath,
    scenario.videoArtifact?.path,
    scenario.videoArtifact?.filePath,
  ].filter(Boolean);
  for (const candidate of candidates) {
    const resolved = await resolveArtifactPath(candidate, qaRunDir);
    if (resolved) return resolved;
  }
  const scenarioIds = [
    scenario.scenarioId,
    scenario.sourceScenarioId,
    scenario.originalScenarioId,
  ].filter(Boolean);
  for (const id of scenarioIds) {
    const scenarioDir = path.join(qaRunDir, safeName(id));
    const fromScenarioDir = await firstFileByExt(scenarioDir, ['.webm', '.mp4', '.mov']);
    if (fromScenarioDir) return fromScenarioDir;
  }
  return firstFileByExt(qaRunDir, ['.webm', '.mp4', '.mov']);
}

async function resolveArtifactPath(value, qaRunDir) {
  if (!value || typeof value !== 'string') return null;
  const candidates = [
    path.resolve(ROOT, value),
    path.resolve(qaRunDir, value),
    path.resolve(qaRunDir, path.basename(value)),
  ];
  for (const candidate of candidates) {
    if (await existsFile(candidate)) return candidate;
  }
  return null;
}

function buildRealtimeEvents(suiteReport) {
  const out = [];
  const scenarios = Array.isArray(suiteReport.scenarioReports) ? suiteReport.scenarioReports : [];
  scenarios.forEach((scenario, scenarioIndex) => {
    const scenarioId = scenario.scenarioId ?? `scenario-${scenarioIndex + 1}`;
    const scenarioName = scenario.scenarioName ?? scenarioId;
    out.push(wrap(scenarioIndex === 0 ? 0 : 500, scenarioEvent({
      eventType: 'EXECUTION_SCENARIO_STARTED',
      scenarioId,
      scenarioName,
      scenarioIndex,
      status: 'RUNNING',
    })));
    const steps = Array.isArray(scenario.stepResults) ? scenario.stepResults : [];
    steps.forEach((step, stepIndex) => {
      out.push(wrap(200, stepEvent({
        eventType: 'EXECUTION_STEP_STARTED',
        scenarioId,
        scenarioIndex,
        step,
        stepIndex,
        status: 'RUNNING',
      })));
      out.push(wrap(stepDelay(step), stepEvent({
        eventType: 'EXECUTION_STEP_FINISHED',
        scenarioId,
        scenarioIndex,
        step,
        stepIndex,
        status: normalizeStatus(step.status),
        screenshotUrl: firstScreenshotUrl(step),
      })));
    });
    out.push(wrap(500, scenarioEvent({
      eventType: 'EXECUTION_SCENARIO_FINISHED',
      scenarioId,
      scenarioName,
      scenarioIndex,
      status: normalizeStatus(scenario.status),
      videoUrl: scenario.videoS3Url ?? scenario.videoUrl ?? scenario.videoArtifact?.s3Url ?? null,
      durationMs: scenario.durationMs ?? null,
    })));
  });
  return out;
}

function scenarioEvent({ eventType, scenarioId, scenarioName, scenarioIndex, status, videoUrl = null, durationMs = null }) {
  const event = {
    kind: 'realtime-event',
    eventType,
    stage: 'execute',
    status,
    scenario: {
      scenarioId,
      scenarioName,
      scenarioIndex,
      status,
    },
  };
  if (videoUrl) event.scenario.videoUrl = videoUrl;
  if (durationMs != null) event.scenario.durationMs = durationMs;
  return event;
}

function stepEvent({ eventType, scenarioId, scenarioIndex, step, stepIndex, status, screenshotUrl = null }) {
  const name = step.name ?? step.type ?? step.stepId ?? 'step';
  const event = {
    kind: 'realtime-event',
    eventType,
    stage: 'execute',
    status,
    message: eventType === 'EXECUTION_STEP_STARTED'
      ? `${stepIndex + 1}번 스텝 시작: ${name}`
      : `${stepIndex + 1}번 스텝 완료: ${name}`,
    scenario: {
      scenarioId,
      scenarioIndex,
    },
    step: {
      stepIndex,
      stepId: step.stepId ?? `step-${stepIndex + 1}`,
      name,
      status,
      durationMs: step.durationMs ?? 0,
    },
  };
  if (screenshotUrl) event.step.screenshotUrl = screenshotUrl;
  if (status === 'FAILED' || status === 'BLOCKED') {
    event.message = `${stepIndex + 1}번 스텝 실패: ${name}. 이유: ${failureReason(step)}`;
    event.step.failure = {
      reason: failureReason(step),
      errorCode: step.errorCode ?? 'DEMO_FAILURE',
      screenshotAvailable: Boolean(screenshotUrl),
    };
  }
  return event;
}

function buildScenarioDescriptions(suite) {
  const scenarios = Array.isArray(suite.scenarios) ? suite.scenarios : [];
  return scenarios.map((scenario, index) => {
    const steps = [...(scenario.preconditions ?? []), ...(scenario.steps ?? [])];
    return {
      scenarioId: scenario.scenarioId ?? `scenario-${index + 1}`,
      summary: scenario.title ?? scenario.name ?? `시나리오 ${index + 1}`,
      stepDescriptions: steps.map((step, stepIndex) => describeStep(step, stepIndex)),
      error: null,
    };
  });
}

async function buildQaDemoHybridFixture({ args, suite, suiteReport, analysis }) {
  const templateScenarios = await loadQaDemoTemplateScenarios(args['template-file']);
  const slots = parseSlotList(args['codegen-slots'] ?? '5,10');
  if (!slots.length) throw new Error('--codegen-slots must include at least one slot, for example: --codegen-slots 5,10');

  const codegenScenarios = Array.isArray(suite.scenarios) ? suite.scenarios : [];
  const codegenReports = Array.isArray(suiteReport.scenarioReports) ? suiteReport.scenarioReports : [];
  if (codegenScenarios.length < slots.length || codegenReports.length < slots.length) {
    throw new Error(`qa-demo template needs ${slots.length} codegen scenario(s), but found suite=${codegenScenarios.length}, report=${codegenReports.length}`);
  }

  const scenarioById = new Map(codegenScenarios.map((scenario) => [scenario.scenarioId, scenario]));
  const reportPairs = codegenReports.map((report, index) => ({
    report,
    scenario: scenarioById.get(report.scenarioId) ?? codegenScenarios[index],
  }));

  const slotMap = new Map();
  slots.forEach((slot, index) => {
    slotMap.set(slot - 1, reportPairs[index]);
  });

  const hybridScenarios = [];
  const hybridReports = [];
  for (const [index, template] of templateScenarios.entries()) {
    const templateId = template.scenarioId ?? `AUTOQA-SMOKE-${String(index + 1).padStart(3, '0')}`;
    const pair = slotMap.get(index);
    if (pair) {
      const actualScenario = structuredClone(pair.scenario ?? {});
      const actualReport = structuredClone(pair.report ?? {});
      const slotOverride = qaDemoCodegenSlotOverride(templateId);
      const actualTitle = slotOverride?.title
        ?? actualScenario.title
        ?? actualScenario.name
        ?? actualReport.scenarioName
        ?? template.title
        ?? templateId;
      actualScenario.sourceScenarioId = actualScenario.scenarioId;
      actualScenario.originalScenarioId = actualScenario.scenarioId;
      actualScenario.scenarioId = templateId;
      actualScenario.title = actualTitle;
      actualScenario.name = actualTitle;
      actualScenario.description = slotOverride?.description ?? actualScenario.description ?? template.description;
      actualScenario.category = template.category ?? actualScenario.category;
      actualScenario.priority = template.priority ?? actualScenario.priority;
      actualScenario.tags = unique([...(template.tags ?? []), ...(actualScenario.tags ?? []), '@codegen-live']);

      actualReport.sourceScenarioId = actualReport.scenarioId;
      actualReport.originalScenarioId = actualReport.scenarioId;
      actualReport.scenarioId = templateId;
      actualReport.scenarioName = actualTitle;
      actualReport.title = actualTitle;
      actualReport.name = actualTitle;
      actualReport.description = slotOverride?.description ?? actualReport.description ?? actualScenario.description ?? template.description;
      actualReport.tags = unique([...(template.tags ?? []), ...(actualReport.tags ?? []), '@codegen-live']);
      applyQaDemoCodegenSlotOverride(actualScenario, actualReport, slotOverride);

      hybridScenarios.push(actualScenario);
      hybridReports.push(actualReport);
    } else {
      hybridScenarios.push(buildDummyScenario(template, index));
      hybridReports.push(buildDummyScenarioReport(template, index, suiteReport));
    }
  }

  const summary = summarizeScenarioReports(hybridReports);
  const now = new Date().toISOString();
  const hybridSuite = {
    ...structuredClone(suite),
    suiteId: 'qa-demo-hybrid-suite',
    title: 'AutoQA Demo Scenario Suite',
    description: 'Hybrid demo suite with two live Codegen scenarios and qa-demo placeholder scenarios.',
    analysisContext: {
      ...(suite.analysisContext ?? {}),
      analysisJobId: analysis.jobId ?? suite.analysisContext?.analysisJobId,
    },
    scenarios: hybridScenarios,
  };
  const hybridSuiteReport = {
    ...structuredClone(suiteReport),
    runId: suiteReport.runId ?? `qa-demo-hybrid-${Date.now()}`,
    suiteId: hybridSuite.suiteId,
    suiteName: hybridSuite.title,
    baseURL: suiteReport.baseURL ?? hybridSuite.environment?.baseURL ?? analysis.originalUrl,
    analysisJobId: analysis.jobId ?? suiteReport.analysisJobId,
    status: summary.failed > 0 || summary.blocked > 0 ? 'failed' : 'passed',
    startedAt: suiteReport.startedAt ?? now,
    finishedAt: suiteReport.finishedAt ?? now,
    summary,
    executionPlan: {
      ...(suiteReport.executionPlan ?? {}),
      sourceScenarioCount: hybridScenarios.length,
      executableScenarioCount: hybridScenarios.length,
    },
    metrics: buildHybridMetrics(summary, hybridReports),
    scenarioReports: hybridReports,
  };
  return {
    suite: enrichScenarioTitles(hybridSuite),
    suiteReport: enrichSuiteReportTitles(hybridSuiteReport, hybridSuite),
  };
}

async function loadQaDemoTemplateScenarios(templateFile) {
  const candidates = [
    templateFile && path.resolve(ROOT, templateFile),
    path.resolve(ROOT, '..', 'backend', 'src', 'main', 'resources', 'qa-demo', 'demo-scenarios.json'),
    path.resolve(ROOT, 'src', 'scripts', 'qa-demo-scenarios.json'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (await existsFile(candidate)) {
      const json = await readJson(candidate);
      if (Array.isArray(json)) return json;
      if (Array.isArray(json.scenarios)) return json.scenarios;
    }
  }
  return defaultQaDemoScenarios();
}

function qaDemoCodegenSlotOverride(templateId) {
  if (templateId === 'AUTOQA-SMOKE-005') {
    return {
      title: '회원가입 실패 검증',
      description: '이미 사용 중인 계정 정보로 회원가입을 시도했을 때 가입이 완료되지 않는지 확인합니다.',
      forceFailed: true,
      failureMessage: '이미 사용 중인 이메일 또는 아이디로 인해 회원가입이 완료되지 않았습니다.',
    };
  }
  if (templateId === 'AUTOQA-SMOKE-010') {
    return {
      title: '로그인 성공 검증',
      description: '관리자 계정으로 로그인하여 인증된 화면으로 이동하는지 확인합니다.',
    };
  }
  return null;
}

function applyQaDemoCodegenSlotOverride(scenario, report, override) {
  if (!override) return;
  scenario.title = override.title;
  scenario.name = override.title;
  scenario.description = override.description ?? scenario.description;
  report.scenarioName = override.title;
  report.title = override.title;
  report.name = override.title;
  report.description = override.description ?? report.description;
  if (!override.forceFailed) return;

  const steps = Array.isArray(report.stepResults) ? report.stepResults : [];
  const failedStep = steps[steps.length - 1];
  if (failedStep) {
    failedStep.status = 'failed';
    failedStep.error = override.failureMessage;
    failedStep.errorCode = 'SIGNUP_BLOCKED';
    failedStep.logs = unique([...(failedStep.logs ?? []), override.failureMessage]);
  }

  report.status = 'failed';
  report.error = override.failureMessage;
  report.errorCode = 'SIGNUP_BLOCKED';
  report.summary = {
    ...(report.summary ?? {}),
    total: steps.length,
    passed: steps.filter((step) => String(step.status ?? '').toLowerCase() === 'passed').length,
    failed: steps.filter((step) => String(step.status ?? '').toLowerCase() === 'failed').length,
    skipped: steps.filter((step) => String(step.status ?? '').toLowerCase() === 'skipped').length,
    blocked: steps.filter((step) => String(step.status ?? '').toLowerCase() === 'blocked').length,
    errorClassification: {
      ...(report.summary?.errorClassification ?? {}),
      SIGNUP_BLOCKED: 1,
    },
  };
  report.humanNotes = [
    `"${override.title}" 시나리오가 실패했습니다.`,
    override.failureMessage,
    '가입 완료 화면 또는 로그인 상태로 전환되지 않아 결함 후보로 기록했습니다.',
  ];
}

function buildDummyScenario(template, index) {
  const scenario = structuredClone(template);
  scenario.scenarioId = scenario.scenarioId ?? `AUTOQA-SMOKE-${String(index + 1).padStart(3, '0')}`;
  scenario.title = scenario.title ?? scenario.name ?? `Demo scenario ${index + 1}`;
  scenario.name = scenario.title;
  scenario.tags = unique([...(scenario.tags ?? []), '@demo-placeholder']);
  scenario.demoPlaceholder = true;
  return scenario;
}

function buildDummyScenarioReport(template, index, suiteReport) {
  const scenario = buildDummyScenario(template, index);
  const steps = [...(scenario.preconditions ?? []), ...(scenario.steps ?? [])];
  const startedAt = suiteReport.startedAt ?? new Date().toISOString();
  const stepResults = steps.length
    ? steps.map((step, stepIndex) => buildPassedPlaceholderStepResult(step, stepIndex, startedAt))
    : [buildPassedPlaceholderStepResult({ stepId: 'placeholder', type: 'waitFor', name: 'placeholder scenario' }, 0, startedAt)];
  return {
    reportVersion: '2.0',
    scenarioId: scenario.scenarioId,
    scenarioName: scenario.title,
    title: scenario.title,
    description: scenario.description ?? '',
    tags: scenario.tags ?? [],
    status: 'passed',
    startedAt,
    finishedAt: startedAt,
    durationMs: 0,
    summary: {
      total: stepResults.length,
      passed: stepResults.length,
      failed: 0,
      skipped: 0,
      blocked: 0,
      retried: 0,
      assertionPassedCount: 0,
      assertionFailedCount: 0,
      averageStepDurationMs: 0,
    },
    capturedValues: {},
    stepResults,
    validationWarnings: [],
    humanNotes: buildPlaceholderHumanNotes(scenario, stepResults),
    demoPlaceholder: true,
  };
}

function buildPassedPlaceholderStepResult(step, stepIndex, timestamp) {
  return {
    stepId: step.stepId ?? `step-${stepIndex + 1}`,
    name: step.name ?? step.type ?? `step ${stepIndex + 1}`,
    type: step.type ?? 'unknown',
    required: false,
    status: 'passed',
    startedAt: timestamp,
    finishedAt: timestamp,
    durationMs: 0,
    logs: [`"${step.name ?? step.type ?? `step ${stepIndex + 1}`}" 단계가 정상 처리되었습니다.`],
    error: null,
    errorCode: null,
    resolutionResult: null,
    capturedOutput: null,
    assertionResult: null,
    expectedSignalResults: [],
    artifacts: [],
  };
}

function summarizeScenarioReports(reports) {
  const count = (status) => reports.filter((report) => String(report.status ?? '').toLowerCase() === status).length;
  return {
    totalScenarios: reports.length,
    passed: count('passed'),
    partial: count('partial'),
    failed: count('failed'),
    skipped: count('skipped'),
    blocked: count('blocked'),
  };
}

function buildHybridMetrics(summary, reports) {
  const executable = Math.max(summary.totalScenarios - summary.skipped, 0);
  const passRate = executable > 0 ? Math.round((summary.passed / executable) * 100) : 0;
  const errorDistribution = reports
    .filter((report) => String(report.status ?? '').toLowerCase() === 'failed')
    .map((report) => ({
      code: firstFailureCode(report) ?? 'DEMO_FAILURE',
      count: 1,
      scenarios: [report.scenarioId],
    }));
  return {
    passRate,
    flakyRate: 0,
    assertionCoverage: 0,
    locatorStability: 100,
    selfHealingRate: 0,
    scenarioDepth: Math.max(...reports.map((report) => report.stepResults?.length ?? 0), 0),
    criticalPathPassed: summary.failed === 0,
    healthScore: summary.failed > 0 ? 72 : 90,
    featureCoverage: [],
    tierCoverage: [],
    errorDistribution,
  };
}

function firstFailureCode(report) {
  const failedStep = (report.stepResults ?? []).find((step) => String(step.status ?? '').toLowerCase() === 'failed');
  return failedStep?.errorCode ?? null;
}

function parseSlotList(value) {
  return String(value ?? '')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((num) => Number.isInteger(num) && num > 0);
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function defaultQaDemoScenarios() {
  return [
    demoScenario('AUTOQA-SMOKE-001', '메인 화면 진입 확인', '/', '/', 'smoke', 'P0', ['@smoke', '@home']),
    demoScenario('AUTOQA-SMOKE-002', '로그인 화면 진입 확인', '/login', '/login', 'smoke', 'P0', ['@smoke', '@login']),
    demoScenario('AUTOQA-SMOKE-003', '아이디 찾기 화면 진입 확인', '/forgot-id', '/forgot-id', 'smoke', 'P1', ['@smoke', '@forgot-id']),
    demoScenario('AUTOQA-SMOKE-004', '회원가입 화면 진입 확인', '/signup', '/signup', 'smoke', 'P0', ['@smoke', '@signup']),
    demoScenario('AUTOQA-SMOKE-005', '로그인 주요 플로우 검증', '/login', '/login', 'navigation', 'P1', ['@navigation', '@login']),
    demoScenario('AUTOQA-SMOKE-006', '회원가입 직접 접근 확인', '/signup', '/signup', 'navigation', 'P1', ['@navigation', '@signup']),
    demoScenario('AUTOQA-SMOKE-007', '비밀번호 찾기 화면 진입 확인', '/forgot-password', '/forgot-password', 'navigation', 'P2', ['@navigation', '@forgot-password']),
    demoScenario('AUTOQA-SMOKE-008', '로그인 화면 새로고침 안정성 확인', '/login', '/login', 'stability', 'P1', ['@stability', '@login'], true),
    demoScenario('AUTOQA-SMOKE-009', '회원가입 화면 새로고침 안정성 확인', '/signup', '/signup', 'stability', 'P1', ['@stability', '@signup'], true),
    demoScenario('AUTOQA-SMOKE-010', '회원가입 주요 플로우 검증', '/signup', '/main', 'functional', 'P0', ['@signup', '@expected-failure']),
  ];
}

function demoScenario(scenarioId, title, url, expectedUrl, category, priority, tags, wait = false) {
  const steps = [];
  if (wait) {
    steps.push({
      stepId: 's1',
      type: 'waitFor',
      waitFor: { kind: 'timeout', ms: 500 },
      timeoutMs: 1000,
      name: '화면 안정화 대기',
    });
  }
  steps.push({
    stepId: wait ? 's2' : 's1',
    type: 'expect',
    assertion: { matcher: 'toContainURL', value: expectedUrl },
    timeoutMs: 5000,
    name: `${title} 결과 확인`,
  });
  return {
    scenarioId,
    title,
    description: `${title}을 통해 기본 화면 이동과 라우팅 상태가 정상인지 확인합니다.`,
    category,
    priority,
    tags,
    data: {},
    preconditions: [{
      stepId: 'pre-1',
      type: 'goto',
      url,
      timeoutMs: 30000,
      name: `${url} 페이지로 이동`,
      waitUntil: 'domcontentloaded',
    }],
    steps,
    reasoning: '핵심 사용자 경로가 정상적으로 열리는지 확인하는 기본 검증 시나리오입니다.',
  };
}

function buildPlaceholderHumanNotes(scenario, stepResults) {
  return [
    `"${scenario.title}" 시나리오가 정상 통과되었습니다.`,
    `총 ${stepResults.length}개 단계가 모두 통과되었습니다.`,
    '화면 이동, URL 상태, 기본 렌더링 흐름이 기대한 범위 안에서 확인되었습니다.',
  ];
}

function enrichScenarioTitles(suite) {
  const out = structuredClone(suite);
  const scenarios = Array.isArray(out.scenarios) ? out.scenarios : [];
  const used = new Map();
  scenarios.forEach((scenario, index) => {
    const generated = scenarioTitleFromSteps(scenario, index);
    const current = String(scenario.title ?? scenario.name ?? '').trim();
    const base = isGenericScenarioTitle(current) ? generated : current || generated;
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    const title = count > 1 ? `${base} ${String(count).padStart(2, '0')}` : base;
    scenario.title = title;
    scenario.name = title;
  });
  return out;
}

function enrichSuiteReportTitles(suiteReport, suite) {
  const out = structuredClone(suiteReport);
  const titleById = new Map((suite.scenarios ?? []).map((s) => [s.scenarioId, s.title ?? s.name]));
  const reports = Array.isArray(out.scenarioReports) ? out.scenarioReports : [];
  reports.forEach((report, index) => {
    const title = titleById.get(report.scenarioId) ?? scenarioTitleFromSteps({
      steps: report.stepResults,
      scenarioId: report.scenarioId,
    }, index);
    report.scenarioName = title;
    report.title = title;
    report.name = title;
  });
  return out;
}

function isGenericScenarioTitle(value) {
  return !value || /^codegen reviewed flow$/i.test(value) || /^codegen qa candidate/i.test(value);
}

function scenarioTitleFromSteps(scenario, index) {
  const steps = [...(scenario.preconditions ?? []), ...(scenario.steps ?? scenario.stepResults ?? [])];
  const query = steps.map(stepInputValue).find(Boolean);
  const meaningfulClicks = steps
    .filter((step) => String(step?.type ?? '').toLowerCase() === 'click')
    .map(stepLabel)
    .filter((label) => label && !/검색어를 입력|search/i.test(label));
  const last = meaningfulClicks.at(-1);
  if (query && last) return `검색 "${query}" 후 ${truncateTitle(last)} 선택`;
  if (query) return `검색 "${query}" 실행`;
  if (last) return `${truncateTitle(last)} 선택 흐름`;
  const firstGoto = steps.find((step) => step?.url)?.url ?? scenario.environment?.baseURL;
  if (firstGoto) return `${hostLabel(firstGoto)} 탐색 흐름 ${String(index + 1).padStart(2, '0')}`;
  return `시나리오 ${String(index + 1).padStart(2, '0')}`;
}

function stepInputValue(step) {
  return firstTextValue(
    step?.input?.value,
    step?.value,
    step?.fillValue,
    step?.text,
  );
}

function stepLabel(step) {
  const fallbacks = step?.resolution?.locatorFallback ?? step?.resolutionResult?.locatorFallback;
  if (Array.isArray(fallbacks)) {
    const hit = fallbacks.find((item) => firstTextValue(item?.name, item?.value));
    const value = firstTextValue(hit?.name, hit?.value);
    if (value) return value;
  }
  return firstTextValue(
    step?.name,
    step?.target,
    step?.selector,
    step?.url,
  );
}

function firstTextValue(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function truncateTitle(value, max = 26) {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function hostLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '페이지';
  }
}

function describeStep(step, index) {
  const label = locatorLabel(step);
  switch (step?.type) {
    case 'goto':
      return `${step.url ?? '/'} 페이지로 이동합니다.`;
    case 'click':
      return `${label} 요소를 클릭합니다.`;
    case 'fill':
      return `${label} 입력란에 "${step.input?.value ?? step.value ?? ''}" 값을 입력합니다.`;
    case 'press':
      return `${label} 요소에서 ${step.key ?? ''} 키를 입력합니다.`;
    case 'select':
      return `${label} 옵션을 선택합니다.`;
    case 'check':
      return `${label} 체크박스를 선택합니다.`;
    case 'uncheck':
      return `${label} 체크박스를 해제합니다.`;
    case 'expect':
      return `${label} 상태를 검증합니다.`;
    case 'scroll':
    case 'scrollToElement':
      return `${label} 위치로 스크롤합니다.`;
    case 'waitFor':
      return '페이지 상태가 안정될 때까지 대기합니다.';
    case 'capture':
      return '현재 화면을 캡처합니다.';
    default:
      return `${index + 1}번 동작을 실행합니다.`;
  }
}

function locatorLabel(step) {
  const fallbacks = step?.resolution?.locatorFallback;
  if (Array.isArray(fallbacks)) {
    const named = fallbacks.find((item) => item?.name || item?.value);
    if (named?.name) return `"${named.name}"`;
    if (named?.value) return `"${named.value}"`;
  }
  if (step?.target) return `"${String(step.target)}"`;
  if (step?.name) return `"${step.name}"`;
  return '대상';
}

function buildAnalysisPages(report) {
  const pages = Array.isArray(report.pages) ? report.pages : [];
  if (!pages.length) {
    const url = report.originalUrl ?? report.pageUrl ?? report.finalUrl ?? '';
    return [{
      pageIndex: 1,
      url,
      path: pathOfUrl(url),
      title: report.title ?? url,
      status: 'analyzed_successfully',
    }];
  }
  return pages.map((page, index) => {
    const url = page.url ?? page.finalUrl ?? report.originalUrl ?? '';
    const out = {
      pageIndex: page.pageIndex ?? index + 1,
      url,
      path: page.path ?? pathOfUrl(url),
      title: page.title ?? url,
      status: normalizeAnalysisStatus(page.status),
    };
    if (page.screenshotUrl) out.screenshotUrl = page.screenshotUrl;
    if (page.parentPageIndex != null || page.parentUrl) {
      out.discoveredFrom = {
        pageIndex: page.parentPageIndex ?? 1,
        url: page.parentUrl ?? report.originalUrl ?? '',
        path: pathOfUrl(page.parentUrl ?? report.originalUrl ?? ''),
      };
    }
    return out;
  });
}

async function uploadDirectory(dir, { bucket, prefix, endpointUrl }) {
  const endpoint = endpointUrl ?? process.env.AWS_ENDPOINT_URL;
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  const clientConfig = {
    region: process.env.AWS_REGION ?? 'ap-northeast-2',
    endpoint,
    forcePathStyle: Boolean(endpoint),
  };
  if (accessKeyId && secretAccessKey) {
    clientConfig.credentials = { accessKeyId, secretAccessKey };
  } else if (endpoint) {
    clientConfig.credentials = { accessKeyId: 'test', secretAccessKey: 'test' };
  }
  const client = new S3Client(clientConfig);
  await ensureBucket(client, bucket);
  const files = await walkFiles(dir);
  for (const file of files) {
    const relative = toPosix(path.relative(dir, file));
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: `${prefix}/${relative}`,
      Body: await readFile(file),
      ContentType: contentType(file),
    }));
  }
}

async function ensureBucket(client, bucket) {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

async function latestSuitePath(qaRunDir, analysisPath) {
  const report = await readJson(path.join(qaRunDir, 'suite-report.json')).catch(() => null);
  const suiteId = report?.suiteId;
  if (suiteId) {
    const hit = await findFile(path.join(OUTPUTS, 'training'), (file) =>
      path.basename(file) === 'bundle-suite.json' || path.basename(file) === 'suite.json',
      async (file) => {
        const json = await readJson(file).catch(() => null);
        return json?.suiteId === suiteId;
      });
    if (hit) return hit;
  }
  const analysis = await readJson(analysisPath).catch(() => null);
  const host = hostOf(analysis?.originalUrl ?? report?.baseURL ?? '');
  if (host) {
    const hostRoot = path.join(OUTPUTS, 'training', host);
    const hostHit = await newestFile(hostRoot, ['bundle-suite.json', 'suite.json']);
    if (hostHit) return hostHit;
  }
  return latestFile(path.join(OUTPUTS, 'training'), 'bundle-suite.json')
    .catch(() => latestFile(path.join(OUTPUTS, 'training'), 'suite.json'));
}

async function latestFile(root, fileName) {
  const files = await walkFiles(root);
  const matches = [];
  for (const file of files) {
    if (path.basename(file) === fileName) matches.push({ file, mtimeMs: (await stat(file)).mtimeMs });
  }
  if (!matches.length) throw new Error(`No ${fileName} under ${root}`);
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0].file;
}

async function latestDirWithFile(root, fileName) {
  const entries = await readdir(root, { withFileTypes: true });
  const dirs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    if (await existsFile(path.join(dir, fileName))) {
      dirs.push({ dir, mtimeMs: (await stat(path.join(dir, fileName))).mtimeMs });
    }
  }
  if (!dirs.length) throw new Error(`No directory with ${fileName} under ${root}`);
  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return dirs[0].dir;
}

async function newestFile(root, names) {
  if (!(await existsDir(root))) return null;
  const files = await walkFiles(root);
  const matches = [];
  for (const file of files) {
    if (names.includes(path.basename(file))) matches.push({ file, mtimeMs: (await stat(file)).mtimeMs });
  }
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0]?.file ?? null;
}

async function findFile(root, filter, predicate) {
  if (!(await existsDir(root))) return null;
  const files = await walkFiles(root);
  const ordered = await Promise.all(files.map(async (file) => ({ file, mtimeMs: (await stat(file)).mtimeMs })));
  ordered.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { file } of ordered) {
    if (!filter(file)) continue;
    if (!predicate || await predicate(file)) return file;
  }
  return null;
}

async function firstFileByExt(root, extensions) {
  if (!(await existsDir(root))) return null;
  const files = await walkFiles(root);
  return files.find((file) => extensions.includes(path.extname(file).toLowerCase())) ?? null;
}

async function firstExistingFile(files) {
  for (const file of files) {
    if (await existsFile(file)) return file;
  }
  return null;
}

async function walkFiles(root) {
  const out = [];
  if (!(await existsDir(root))) return out;
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const next = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...await walkFiles(next));
    else if (entry.isFile()) out.push(next);
  }
  return out;
}

async function resolveFileArg(value, fallback) {
  const file = value ? path.resolve(ROOT, value) : await fallback();
  if (!(await existsFile(file))) throw new Error(`File not found: ${file}`);
  return file;
}

async function resolveDirArg(value, fallback) {
  const dir = value ? path.resolve(ROOT, value) : await fallback();
  if (!(await existsDir(dir))) throw new Error(`Directory not found: ${dir}`);
  return dir;
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function existsFile(file) {
  return stat(file).then((s) => s.isFile()).catch(() => false);
}

async function existsDir(dir) {
  return stat(dir).then((s) => s.isDirectory()).catch(() => false);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

function wrap(delayMs, event) {
  return { delayMs, event };
}

function normalizeStatus(status) {
  switch (String(status ?? '').toLowerCase()) {
    case 'passed':
    case 'retried_then_passed':
      return 'PASSED';
    case 'partial':
      return 'PARTIAL';
    case 'skipped':
      return 'SKIPPED';
    case 'blocked':
      return 'BLOCKED';
    case 'failed':
    case 'error':
      return 'FAILED';
    default:
      return status ? String(status).toUpperCase() : 'PASSED';
  }
}

function firstScreenshotUrl(step) {
  const artifacts = Array.isArray(step.artifacts) ? step.artifacts : [];
  const hit = artifacts.find((artifact) => String(artifact.type ?? '').toLowerCase() === 'screenshot' && artifact.s3Url);
  return hit?.s3Url ?? null;
}

function failureReason(step) {
  if (typeof step.error === 'string' && step.error.trim()) return step.error.trim();
  if (step.error?.message) return String(step.error.message);
  return step.errorMessage ?? '스텝 실행에 실패했습니다.';
}

function stepDelay(step) {
  const duration = Number(step.durationMs ?? 0);
  if (!Number.isFinite(duration) || duration <= 0) return 500;
  return Math.max(350, Math.min(1200, Math.round(duration / 5)));
}

function normalizeAnalysisStatus(status) {
  const s = String(status ?? '').toLowerCase();
  if (s.includes('failed') || s.includes('out_of_scope')) return 'manual_verification_required';
  return 'analyzed_successfully';
}

function pathOfUrl(url) {
  try {
    return new URL(url).pathname || '/';
  } catch {
    return '/';
  }
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function safeName(value) {
  const raw = String(value || 'artifact').trim();
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || createHash('sha1').update(raw).digest('hex').slice(0, 10);
}

function stripSlashes(value) {
  return String(value).replace(/^\/+|\/+$/g, '');
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function rel(value) {
  return toPosix(path.relative(ROOT, value));
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.png') return 'image/png';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  return 'application/octet-stream';
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
