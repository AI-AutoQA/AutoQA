import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile, copyFile } from 'node:fs/promises';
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
  const suite = enrichScenarioTitles(await readJson(suitePath));
  const suiteReportPath = path.join(qaRunDir, 'suite-report.json');
  const suiteReport = enrichSuiteReportTitles(await readJson(suiteReportPath), suite);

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
    const videoSource = await findScenarioVideo(qaRunDir, scenario);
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
  const scenarioDir = path.join(qaRunDir, safeName(scenario.scenarioId ?? ''));
  const fromScenarioDir = await firstFileByExt(scenarioDir, ['.webm', '.mp4', '.mov']);
  if (fromScenarioDir) return fromScenarioDir;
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
  const client = new S3Client({
    region: process.env.AWS_REGION ?? 'ap-northeast-2',
    endpoint: endpointUrl ?? process.env.AWS_ENDPOINT_URL,
    forcePathStyle: Boolean(endpointUrl ?? process.env.AWS_ENDPOINT_URL),
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? 'test',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? 'test',
    },
  });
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
