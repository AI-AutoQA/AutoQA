import { readdir, readFile } from 'node:fs/promises';
import { join }              from 'node:path';

const OUTPUTS_DIR = 'outputs';

export function loadScenarios(suite, scenarioIds) {
  const all = suite?.scenarios ?? [];
  if (!scenarioIds?.length) return all;           // ← 이 줄이 없으면 항상 빈 배열 반환
  const idSet = new Set(scenarioIds);
  return all.filter(s => idSet.has(s.scenarioId) || idSet.has(s.dataDriven?.sourceScenarioId));
}

export async function loadAnalysisReport(suite) {
  const jobId = suite?.analysisJobId ?? suite?.analysisContext?.analysisJobId;
  if (!jobId) return null;

  const candidateJobDirs = [
    join(OUTPUTS_DIR, 'web', jobId),
    join(OUTPUTS_DIR, jobId),
  ];

  for (const jobDir of candidateJobDirs) {
    const rootCandidate = join(jobDir, 'final-report.json');
    const rootReport = await tryReadJson(rootCandidate);
    if (rootReport) return rootReport;

    const pageReport = await tryReadFirstPageReport(jobDir);
    if (pageReport) return pageReport;
  }

  const dataReport = await tryReadDataReport(jobId);
  if (dataReport) return dataReport;

  return null;
}

async function tryReadDataReport(jobId) {
  const dataDir = join(OUTPUTS_DIR, 'data');
  const candidates = await findFinalReports(dataDir, 3);
  for (const candidate of candidates) {
    const report = await tryReadJson(candidate);
    if (report?.jobId === jobId) return report;
  }
  return null;
}

async function findFinalReports(dir, depth) {
  if (depth < 0) return [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const found = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isFile() && entry.name === 'final-report.json') {
      found.push(fullPath);
    } else if (entry.isDirectory()) {
      found.push(...await findFinalReports(fullPath, depth - 1));
    }
  }
  return found;
}

async function tryReadFirstPageReport(jobDir) {
  try {
    const pagesDir = join(jobDir, 'pages');
    const entries = await readdir(pagesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = join(pagesDir, entry.name, 'final-report.json');
      const report = await tryReadJson(candidate);
      if (report) return report;
    }
  } catch { /* pages dir may not exist */ }
  return null;
}

async function tryReadJson(p) {
  try {
    const raw = await readFile(p, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
