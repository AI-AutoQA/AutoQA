import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { validateSuite } from '../qa/validator.js';
import { buildAnalysisDslV1, buildAnalysisRawV2, toYaml } from './analysisArtifacts.js';
import { parseCodegenActionSequence } from './codegenParser.js';
import { attachAnalysisMatches } from './selectorMatcher.js';
import { buildSuiteFromActionSequence } from './suiteBuilder.js';

const OUTPUT_ROOT = path.resolve(process.cwd(), 'outputs', 'training');
const A_GRADE_DIR = 'a-grade-candidates';
const BUNDLE_DIR = 'scenario-bundles';
const SCENARIOS_DIR = 'scenarios';

export async function saveCodegenDraft({
  sourceCode,
  codegenCommand = 'npx playwright codegen',
  baseURL = null,
  browserName = null,
  analysisReport = null,
  suite = null,
  datasetId = null,
  domain = null,
  bundleId = null,
  scenarioId = null,
  scenarioTitle = null,
  overwrite = true,
} = {}) {
  const prepared = prepareCodegenArtifacts({
    sourceCode,
    codegenCommand,
    baseURL,
    browserName,
    analysisReport,
    suite,
    datasetId,
    domain,
    bundleId,
    scenarioId,
    scenarioTitle,
  });

  const scenarioDir = path.join(prepared.bundleDir, SCENARIOS_DIR, prepared.scenarioId);
  await createSampleDir(scenarioDir, overwrite);
  await writeScenarioFiles(scenarioDir, prepared, { includeTrainingPair: false });

  const scenarioManifest = buildDraftManifest({
    ...prepared,
    createdAt: new Date().toISOString(),
  });
  await writeJson(path.join(scenarioDir, 'manifest.json'), scenarioManifest);

  const bundle = await updateScenarioBundle({
    bundleDir: prepared.bundleDir,
    datasetId: prepared.datasetId,
    domain: prepared.domain,
    bundleId: prepared.bundleId,
    scenarioManifest,
  });

  return {
    status: 'draft_saved',
    datasetId: prepared.datasetId,
    domain: prepared.domain,
    bundleId: prepared.bundleId,
    scenarioId: prepared.scenarioId,
    outputPath: toPosix(path.relative(process.cwd(), scenarioDir)),
    bundlePath: toPosix(path.relative(process.cwd(), prepared.bundleDir)),
    bundleSuitePath: toPosix(path.relative(process.cwd(), path.join(prepared.bundleDir, 'bundle-suite.json'))),
    manifest: scenarioManifest,
    bundleManifest: bundle.manifest,
    suiteValidation: prepared.suiteValidation,
    selectorMatchReport: prepared.selectorMatchReport,
  };
}

export async function saveCodegenCandidate({
  sourceCode,
  codegenCommand = 'npx playwright codegen',
  baseURL = null,
  browserName = null,
  analysisReport = null,
  suite = null,
  datasetId = null,
  domain = null,
  bundleId = null,
  scenarioId = null,
  scenarioTitle = null,
  sampleId = null,
  gradeCandidate = 'A',
  humanReviewed = false,
  reviewNotes = '',
  reviewedBy = null,
  executionReport = null,
  executionReportRef = null,
  executionPassed = null,
  overwrite = false,
} = {}) {
  const prepared = prepareCodegenArtifacts({
    sourceCode,
    codegenCommand,
    baseURL,
    browserName,
    analysisReport,
    suite,
    datasetId,
    domain,
    bundleId,
    scenarioId: scenarioId ?? sampleId,
    scenarioTitle,
  });
  const normalizedSampleId = sanitizePathSegment(sampleId || prepared.scenarioId || buildSampleId(prepared.actionSequence, sourceCode));
  const saveValidation = validateAgradeSave({
    gradeCandidate,
    humanReviewed,
    reviewNotes,
    analysisReport,
    selectorMatchReport: prepared.selectorMatchReport,
    suiteValidation: prepared.suiteValidation,
    executionReport,
    executionReportRef,
    executionPassed,
  });

  if (!saveValidation.valid) {
    throw new CandidateValidationError('A-grade candidate save rejected', saveValidation.errors);
  }

  const sampleDir = path.join(prepared.bundleDir, A_GRADE_DIR, normalizedSampleId);
  await createSampleDir(sampleDir, overwrite);

  const executionDir = path.join(sampleDir, 'execution');
  if (executionReport) await mkdir(executionDir, { recursive: true });

  const executionReportPath = executionReport
    ? 'execution/suite-report.json'
    : normalizeRef(executionReportRef);
  const now = new Date().toISOString();
  const manifest = buildManifest({
    datasetId: prepared.datasetId,
    domain: prepared.domain,
    bundleId: prepared.bundleId,
    scenarioId: prepared.scenarioId,
    sampleId: normalizedSampleId,
    gradeCandidate,
    humanReviewed,
    reviewNotes,
    reviewedBy,
    actionSequence: prepared.actionSequence,
    selectorMatchReport: prepared.selectorMatchReport,
    suiteValidation: prepared.suiteValidation,
    analysisReport,
    executionReportPath,
    createdAt: now,
  });
  const trainingPair = buildTrainingPair({
    datasetId: prepared.datasetId,
    domain: prepared.domain,
    bundleId: prepared.bundleId,
    scenarioId: prepared.scenarioId,
    sampleId: normalizedSampleId,
    gradeCandidate,
    humanReviewed,
    reviewNotes,
    reviewedBy,
    selectorMatchReport: prepared.selectorMatchReport,
    suiteValidation: prepared.suiteValidation,
    executionReportPath,
    createdAt: now,
  });

  await writeScenarioFiles(sampleDir, prepared, { includeTrainingPair: false });
  if (executionReport) await writeJson(path.join(sampleDir, executionReportPath), executionReport);
  await writeJson(path.join(sampleDir, 'manifest.json'), manifest);
  await writeJson(path.join(sampleDir, 'training-pair.json'), trainingPair);

  await updateScenarioBundle({
    bundleDir: prepared.bundleDir,
    datasetId: prepared.datasetId,
    domain: prepared.domain,
    bundleId: prepared.bundleId,
    scenarioManifest: manifest,
  });

  return {
    status: 'saved',
    datasetId: prepared.datasetId,
    domain: prepared.domain,
    bundleId: prepared.bundleId,
    scenarioId: prepared.scenarioId,
    sampleId: normalizedSampleId,
    outputPath: toPosix(path.relative(process.cwd(), sampleDir)),
    bundlePath: toPosix(path.relative(process.cwd(), prepared.bundleDir)),
    manifest,
    trainingPair,
    suiteValidation: prepared.suiteValidation,
    selectorMatchReport: prepared.selectorMatchReport,
  };
}

function prepareCodegenArtifacts({
  sourceCode,
  codegenCommand,
  baseURL,
  browserName,
  analysisReport,
  suite,
  datasetId,
  domain,
  bundleId,
  scenarioId,
  scenarioTitle,
}) {
  if (typeof sourceCode !== 'string' || sourceCode.trim() === '') {
    throw new CandidateValidationError('sourceCode must be a non-empty string');
  }

  const parsed = parseCodegenActionSequence({ sourceCode, codegenCommand, baseURL, browserName });
  const { actionSequence, selectorMatchReport } = analysisReport
    ? attachAnalysisMatches(parsed, analysisReport)
    : { actionSequence: parsed, selectorMatchReport: null };

  const inferredDomain = deriveDomain({ domain, baseURL, analysisReport, actionSequence }) ?? 'manual-codegen';
  const normalizedDatasetId = sanitizePathSegment(datasetId || inferredDomain);
  const normalizedBundleId = sanitizePathSegment(bundleId || inferredDomain || normalizedDatasetId);
  const normalizedScenarioId = sanitizePathSegment(scenarioId || buildSampleId(actionSequence, sourceCode));
  const displayScenarioTitle = scenarioTitle || deriveScenarioTitle(actionSequence);

  const generated = buildSuiteFromActionSequence(actionSequence, {
    analysisReport,
    baseURL,
    suiteId: `codegen-suite-${normalizedBundleId}-${normalizedScenarioId}`,
    scenarioId: normalizedScenarioId,
    scenarioTitle: displayScenarioTitle,
  });
  const suiteToSave = suite ?? generated.suite;
  const suiteValidation = validateSuite(suiteToSave, { analysisReport });
  const rawAnalysis = analysisReport ? buildAnalysisRawV2(analysisReport) : null;
  const analysisDsl = analysisReport ? buildAnalysisDslV1(analysisReport, { analysisRaw: rawAnalysis }) : null;
  const bundleDir = path.join(OUTPUT_ROOT, normalizedDatasetId, BUNDLE_DIR, normalizedBundleId);

  return {
    sourceCode,
    actionSequence,
    selectorMatchReport,
    generated,
    suiteToSave,
    suiteValidation,
    rawAnalysis,
    analysisDsl,
    analysisReport,
    datasetId: normalizedDatasetId,
    domain: inferredDomain,
    bundleId: normalizedBundleId,
    scenarioId: normalizedScenarioId,
    scenarioTitle: displayScenarioTitle,
    bundleDir,
  };
}

function deriveScenarioTitle(actionSequence) {
  const actions = Array.isArray(actionSequence?.actions) ? actionSequence.actions : [];
  const query = actions.map(actionInputValue).find(Boolean);
  const clicks = actions
    .filter((action) => String(action?.mappedStepType ?? action?.type ?? '').toLowerCase() === 'click')
    .map(actionLabel)
    .filter((label) => label && !/검색어를 입력|search/i.test(label));
  const last = clicks.at(-1);
  if (query && last) return `검색 "${query}" 후 ${truncateTitle(last)} 선택`;
  if (query) return `검색 "${query}" 실행`;
  if (last) return `${truncateTitle(last)} 선택 흐름`;
  return 'Codegen 시나리오';
}

function actionInputValue(action) {
  return firstTextValue(
    action?.value,
    action?.input?.value,
    action?.fillValue,
    action?.text,
  );
}

function actionLabel(action) {
  const locators = action?.locatorFallbacks ?? action?.locators ?? [];
  if (Array.isArray(locators)) {
    const hit = locators.find((item) => firstTextValue(item?.name, item?.value));
    const value = firstTextValue(hit?.name, hit?.value);
    if (value) return value;
  }
  return firstTextValue(
    action?.targetText,
    action?.name,
    action?.selector,
    action?.url,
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

async function writeScenarioFiles(sampleDir, prepared) {
  await writeFile(
    path.join(sampleDir, 'source-codegen.spec.ts'),
    prepared.sourceCode.endsWith('\n') ? prepared.sourceCode : `${prepared.sourceCode}\n`,
    'utf8',
  );
  await writeJson(path.join(sampleDir, 'action-sequence.dsl.json'), prepared.actionSequence);
  await writeJson(path.join(sampleDir, 'selector-match-report.json'), prepared.selectorMatchReport);
  await writeJson(path.join(sampleDir, 'suite.json'), prepared.suiteToSave);
  await writeJson(path.join(sampleDir, 'conversion-report.json'), prepared.generated.conversionReport);
  await writeJson(path.join(sampleDir, 'suite-validation.json'), prepared.suiteValidation);
  if (prepared.rawAnalysis) await writeJson(path.join(sampleDir, 'analysis-raw-v2.json'), prepared.rawAnalysis);
  if (prepared.analysisDsl) {
    await writeJson(path.join(sampleDir, 'analysis-dsl.json'), prepared.analysisDsl);
    await writeFile(path.join(sampleDir, 'analysis-dsl.yaml'), toYaml(prepared.analysisDsl), 'utf8');
  }
}

function buildDraftManifest({
  datasetId,
  domain,
  bundleId,
  scenarioId,
  scenarioTitle,
  actionSequence,
  selectorMatchReport,
  suiteValidation,
  analysisReport,
  createdAt,
}) {
  return {
    schemaVersion: '1.0',
    artifactType: 'codegen-scenario-draft-manifest',
    datasetId,
    domain,
    bundleId,
    scenarioId,
    scenarioTitle,
    gradeCandidate: 'draft',
    source: 'human-codegen',
    humanReviewed: false,
    analysisJobId: analysisReport?.jobId ?? analysisReport?.metadata?.jobId ?? null,
    rawJsonRef: analysisReport ? 'analysis-raw-v2.json' : null,
    dslRef: analysisReport ? 'analysis-dsl.yaml' : null,
    parserVersion: actionSequence?.source?.parserVersion ?? null,
    actionCount: actionSequence?.actions?.length ?? 0,
    matchRate: selectorMatchReport?.matchRate ?? null,
    unresolvedSelectorCount: selectorMatchReport?.unresolvedSelectorCount ?? null,
    suiteValid: suiteValidation?.valid === true,
    createdAt,
    files: {
      sourceCodegen: 'source-codegen.spec.ts',
      actionSequence: 'action-sequence.dsl.json',
      selectorMatchReport: 'selector-match-report.json',
      suite: 'suite.json',
      conversionReport: 'conversion-report.json',
      suiteValidation: 'suite-validation.json',
      analysisRaw: analysisReport ? 'analysis-raw-v2.json' : null,
      analysisDsl: analysisReport ? 'analysis-dsl.yaml' : null,
    },
  };
}

async function updateScenarioBundle({ bundleDir, datasetId, domain, bundleId, scenarioManifest }) {
  await mkdir(bundleDir, { recursive: true });
  const scenarioRefs = await collectScenarioRefs(path.join(bundleDir, SCENARIOS_DIR), 'draft');
  const aGradeRefs = await collectScenarioRefs(path.join(bundleDir, A_GRADE_DIR), 'a-grade');
  const allRefs = mergeScenarioRefs([...scenarioRefs, ...aGradeRefs], scenarioManifest);
  const now = new Date().toISOString();

  const manifest = {
    schemaVersion: '1.0',
    artifactType: 'codegen-scenario-bundle-manifest',
    datasetId,
    domain,
    bundleId,
    scenarioCount: allRefs.length,
    draftScenarioCount: allRefs.filter((item) => item.gradeCandidate === 'draft').length,
    aGradeScenarioCount: allRefs.filter((item) => item.gradeCandidate === 'A').length,
    updatedAt: now,
    files: {
      bundleSuite: 'bundle-suite.json',
      scenariosDir: SCENARIOS_DIR,
      aGradeCandidatesDir: A_GRADE_DIR,
    },
    scenarios: allRefs,
  };

  const bundleSuite = await buildBundleSuite(bundleDir, manifest);
  await writeJson(path.join(bundleDir, 'bundle-manifest.json'), manifest);
  await writeJson(path.join(bundleDir, 'bundle-suite.json'), bundleSuite);
  return { manifest, bundleSuite };
}

async function collectScenarioRefs(parentDir, gradeKind) {
  const entries = await readdir(parentDir, { withFileTypes: true }).catch(() => []);
  const refs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifest = await readJsonSafe(path.join(parentDir, entry.name, 'manifest.json'));
    if (!manifest) continue;
    refs.push({
      gradeCandidate: manifest.gradeCandidate ?? (gradeKind === 'a-grade' ? 'A' : 'draft'),
      scenarioId: manifest.scenarioId ?? manifest.sampleId ?? entry.name,
      sampleId: manifest.sampleId ?? null,
      scenarioTitle: manifest.scenarioTitle ?? manifest.reviewNotes ?? null,
      suiteValid: manifest.suiteValid === true,
      matchRate: manifest.matchRate ?? null,
      unresolvedSelectorCount: manifest.unresolvedSelectorCount ?? null,
      manifestRef: toPosix(path.join(gradeKind === 'a-grade' ? A_GRADE_DIR : SCENARIOS_DIR, entry.name, 'manifest.json')),
      suiteRef: toPosix(path.join(gradeKind === 'a-grade' ? A_GRADE_DIR : SCENARIOS_DIR, entry.name, 'suite.json')),
      updatedAt: manifest.createdAt ?? null,
    });
  }
  return refs;
}

function mergeScenarioRefs(existingRefs, latestManifest) {
  const refs = [...existingRefs];
  const latestId = latestManifest?.scenarioId ?? latestManifest?.sampleId;
  if (latestId && !refs.some((item) => item.scenarioId === latestId && item.gradeCandidate === latestManifest.gradeCandidate)) {
    refs.push({
      gradeCandidate: latestManifest.gradeCandidate,
      scenarioId: latestId,
      sampleId: latestManifest.sampleId ?? null,
      scenarioTitle: latestManifest.scenarioTitle ?? latestManifest.reviewNotes ?? null,
      suiteValid: latestManifest.suiteValid === true,
      matchRate: latestManifest.matchRate ?? null,
      unresolvedSelectorCount: latestManifest.unresolvedSelectorCount ?? null,
      manifestRef: latestManifest.gradeCandidate === 'A'
        ? toPosix(path.join(A_GRADE_DIR, latestManifest.sampleId ?? latestId, 'manifest.json'))
        : toPosix(path.join(SCENARIOS_DIR, latestId, 'manifest.json')),
      suiteRef: latestManifest.gradeCandidate === 'A'
        ? toPosix(path.join(A_GRADE_DIR, latestManifest.sampleId ?? latestId, 'suite.json'))
        : toPosix(path.join(SCENARIOS_DIR, latestId, 'suite.json')),
      updatedAt: latestManifest.createdAt ?? null,
    });
  }
  return dedupeScenarioRefs(refs).sort((a, b) => String(a.scenarioId).localeCompare(String(b.scenarioId)));
}

function dedupeScenarioRefs(refs) {
  const byScenarioId = new Map();
  for (const ref of refs) {
    const key = ref.scenarioId;
    const existing = byScenarioId.get(key);
    if (!existing || scenarioRefRank(ref) > scenarioRefRank(existing)) {
      byScenarioId.set(key, ref);
    }
  }
  return [...byScenarioId.values()];
}

function scenarioRefRank(ref) {
  const gradeRank = ref.gradeCandidate === 'A' ? 2 : ref.gradeCandidate === 'draft' ? 1 : 0;
  const timeRank = Date.parse(ref.updatedAt ?? '') || 0;
  return gradeRank * 10_000_000_000_000 + timeRank;
}

async function buildBundleSuite(bundleDir, manifest) {
  const loadedSuites = [];
  for (const scenario of manifest.scenarios) {
    const suite = await readJsonSafe(path.join(bundleDir, scenario.suiteRef));
    if (suite?.scenarios?.length) loadedSuites.push(suite);
  }

  const firstSuite = loadedSuites[0] ?? null;
  const scenarios = loadedSuites.flatMap((suite) => suite.scenarios ?? []);
  return {
    suiteId: sanitizePathSegment(`codegen-bundle-${manifest.bundleId}`),
    title: `${manifest.domain} Codegen Scenario Bundle`,
    description: 'Domain-scoped scenario bundle assembled from human-recorded Codegen scenarios.',
    analysisContext: firstSuite?.analysisContext ?? { analysisJobId: null, artifactType: null, schemaVersion: null },
    environment: firstSuite?.environment ?? { baseURL: null, locale: 'ko-KR', viewport: { width: 1920, height: 1080 } },
    defaults: firstSuite?.defaults ?? {},
    scenarios,
  };
}

async function readJsonSafe(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function deriveDomain({ domain, baseURL, analysisReport, actionSequence }) {
  const candidates = [
    domain,
    baseURL,
    analysisReport?.scope?.rootHost,
    analysisReport?.page?.hostname,
    analysisReport?.page?.url,
    analysisReport?.phase1?.page?.finalUrl,
    analysisReport?.input?.originalUrl,
    actionSequence?.source?.baseURL,
    actionSequence?.actions?.find((action) => action.mappedStepType === 'goto')?.url,
  ];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const value = String(candidate).trim();
    if (!value) continue;
    try {
      return new URL(value).hostname;
    } catch {
      if (/^[a-z0-9.-]+$/i.test(value)) return value;
    }
  }
  return null;
}

export class CandidateValidationError extends Error {
  constructor(message, validationErrors = []) {
    super(message);
    this.name = 'CandidateValidationError';
    this.validationErrors = validationErrors;
  }
}

function validateAgradeSave({
  gradeCandidate,
  humanReviewed,
  reviewNotes,
  analysisReport,
  selectorMatchReport,
  suiteValidation,
  executionReport,
  executionReportRef,
  executionPassed,
}) {
  const errors = [];
  const passed = executionPassed === true || executionReport?.status === 'passed' || executionReport?.suiteReport?.status === 'passed';

  if (gradeCandidate !== 'A') errors.push('Only gradeCandidate="A" is supported by the A-grade candidate save route.');
  if (humanReviewed !== true) errors.push('humanReviewed must be true.');
  if (!String(reviewNotes ?? '').trim()) errors.push('reviewNotes is required.');
  if (!analysisReport) errors.push('analysisReport is required for A-grade samples.');
  if (!selectorMatchReport?.analysisReportLoaded) errors.push('selectorMatchReport must be based on an analysis report.');
  if ((selectorMatchReport?.unresolvedSelectorCount ?? 1) !== 0) errors.push('unresolvedSelectorCount must be 0.');
  if (suiteValidation?.valid !== true) errors.push('suiteValidation.valid must be true.');
  if (!passed) errors.push('executionPassed must be true or executionReport.status must be "passed".');
  if (!executionReport && !executionReportRef) errors.push('executionReport or executionReportRef is required.');

  return { valid: errors.length === 0, errors };
}

function buildManifest({
  datasetId,
  domain,
  bundleId,
  scenarioId,
  sampleId,
  gradeCandidate,
  humanReviewed,
  reviewNotes,
  reviewedBy,
  actionSequence,
  selectorMatchReport,
  suiteValidation,
  analysisReport,
  executionReportPath,
  createdAt,
}) {
  return {
    schemaVersion: '1.0',
    artifactType: 'a-grade-candidate-manifest',
    datasetId,
    domain,
    bundleId,
    scenarioId,
    sampleId,
    gradeCandidate,
    source: 'human-codegen',
    humanReviewed,
    analysisJobId: analysisReport?.jobId ?? analysisReport?.metadata?.jobId ?? null,
    rawJsonRef: 'analysis-raw-v2.json',
    dslRef: 'analysis-dsl.yaml',
    parserVersion: actionSequence?.source?.parserVersion ?? null,
    matchRate: selectorMatchReport?.matchRate ?? 0,
    unresolvedSelectorCount: selectorMatchReport?.unresolvedSelectorCount ?? null,
    validated: suiteValidation?.valid === true,
    suiteValid: suiteValidation?.valid === true,
    executed: true,
    executionPassed: true,
    executionReportRef: executionReportPath,
    reviewNotes: String(reviewNotes ?? '').trim(),
    reviewedBy,
    createdAt,
    files: {
      sourceCodegen: 'source-codegen.spec.ts',
      actionSequence: 'action-sequence.dsl.json',
      selectorMatchReport: 'selector-match-report.json',
      suite: 'suite.json',
      analysisRaw: 'analysis-raw-v2.json',
      analysisDsl: 'analysis-dsl.yaml',
      trainingPair: 'training-pair.json',
      executionReport: executionReportPath,
    },
  };
}

function buildTrainingPair({
  datasetId,
  domain,
  bundleId,
  scenarioId,
  sampleId,
  gradeCandidate,
  humanReviewed,
  reviewNotes,
  reviewedBy,
  selectorMatchReport,
  suiteValidation,
  executionReportPath,
  createdAt,
}) {
  return {
    schemaVersion: '1.0',
    artifactType: 'training-pair',
    sampleId,
    datasetId,
    domain,
    bundleId,
    scenarioId,
    gradeCandidate,
    humanReviewed,
    source: {
      type: 'human-codegen',
      codegenActionSequenceRef: 'action-sequence.dsl.json',
      sourceCodegenRef: 'source-codegen.spec.ts',
      analysisRawRef: 'analysis-raw-v2.json',
      analysisDslRef: 'analysis-dsl.yaml',
      suiteRef: 'suite.json',
      executionReportRef: executionReportPath,
    },
    input: {
      analysisRawRef: 'analysis-raw-v2.json',
      analysisDslRef: 'analysis-dsl.yaml',
      taskInstruction: String(reviewNotes ?? '').trim(),
    },
    output: {
      type: 'qa-suite',
      suiteRef: 'suite.json',
    },
    validation: {
      schemaValid: true,
      suiteValid: suiteValidation?.valid === true,
      validated: suiteValidation?.valid === true,
      executed: true,
      executionPassed: true,
      matchRate: selectorMatchReport?.matchRate ?? 0,
      unresolvedSelectorCount: selectorMatchReport?.unresolvedSelectorCount ?? 0,
      validatorWarnings: suiteValidation?.warnings ?? [],
      validatorErrors: suiteValidation?.errors ?? [],
    },
    provenance: {
      createdAt,
      reviewedAt: createdAt,
      reviewedBy,
      reviewNotes: String(reviewNotes ?? '').trim(),
    },
  };
}

async function createSampleDir(sampleDir, overwrite) {
  await mkdir(path.dirname(sampleDir), { recursive: true });
  try {
    await mkdir(sampleDir);
  } catch (err) {
    if (err.code !== 'EEXIST' || overwrite) {
      if (overwrite) return;
      throw err;
    }
    throw new CandidateValidationError('Sample already exists. Choose a different sampleId or set overwrite=true.', ['sampleId already exists']);
  }
}

async function writeJson(filePath, value) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function buildSampleId(actionSequence, sourceCode) {
  const hash = createHash('sha256').update(sourceCode).digest('hex').slice(0, 10);
  return `${actionSequence?.sequenceId ?? 'codegen'}-${hash}`;
}

function sanitizePathSegment(value) {
  const sanitized = String(value ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  if (!sanitized || sanitized === '..') return 'sample';
  return sanitized.slice(0, 120);
}

function normalizeRef(value) {
  return toPosix(String(value ?? '').replace(/^\/+/, ''));
}

function toPosix(value) {
  return String(value).replaceAll('\\', '/');
}
