import { Router } from 'express';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const router = Router();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..');
const OUTPUTS_DIR = path.join(PROJECT_ROOT, 'outputs');

router.get('/artifacts/:jobId', async (req, res) => {
  try {
    const index = await buildLocalArtifactIndex(req.params.jobId);
    res.json(index);
  } catch (error) {
    const status = error.statusCode ?? 500;
    res.status(status).json({ error: error.message });
  }
});

export async function buildLocalArtifactIndex(jobId) {
  if (!/^[a-zA-Z0-9._=-]+$/.test(String(jobId ?? ''))) {
    throw Object.assign(new Error('Invalid jobId'), { statusCode: 400 });
  }

  const location = await resolveJobLocation(jobId);
  if (!location) {
    throw Object.assign(new Error(`Artifacts not found for jobId: ${jobId}`), { statusCode: 404 });
  }

  const finalReport = await readJsonIfExists(path.join(location.absPath, 'final-report.json'));

  return {
    jobId,
    outputPath: `outputs/${location.relPath}`,
    summary: {
      crawlSummary: finalReport?.crawlSummary ?? null,
      nodeSummary: finalReport?.nodeSummary ?? null,
      elementSummary: finalReport?.elementSummary ?? null,
      pageCount: finalReport?.pages?.length ?? null,
    },
    artifacts: {
      finalReport: artifactRef(location, 'final-report.json'),
      siteSummary: artifactRef(location, 'site-summary.json'),
      analysisSummary: artifactRef(location, 'analysis-summary.json'),
    },
    pages: buildPageArtifacts(location, finalReport),
  };
}

async function resolveJobLocation(jobId) {
  const candidates = [
    { absPath: path.join(OUTPUTS_DIR, 'web', jobId), relPath: `web/${jobId}` },
    { absPath: path.join(OUTPUTS_DIR, jobId), relPath: jobId },
  ];

  for (const candidate of candidates) {
    if (await exists(path.join(candidate.absPath, 'final-report.json'))) {
      return candidate;
    }
  }
  return null;
}

function buildPageArtifacts(location, finalReport) {
  const pageMap = new Map();
  for (const page of finalReport?.pageReports ?? []) {
    if (!page?.artifactSafeName) continue;
    pageMap.set(page.artifactSafeName, {
      pageIndex: page.pageIndex ?? null,
      pageUrl: page.url ?? null,
      title: page.title ?? null,
      artifactSafeName: page.artifactSafeName,
      nodeCount: page.nodeCount ?? null,
      elementCount: page.elementCount ?? null,
    });
  }
  for (const page of finalReport?.pages ?? []) {
    if (!page?.artifactSafeName) continue;
    pageMap.set(page.artifactSafeName, {
      ...pageMap.get(page.artifactSafeName),
      pageIndex: page.pageIndex ?? pageMap.get(page.artifactSafeName)?.pageIndex ?? null,
      pageUrl: page.url ?? pageMap.get(page.artifactSafeName)?.pageUrl ?? null,
      artifactSafeName: page.artifactSafeName,
    });
  }

  if (!pageMap.size && finalReport?.page) {
    return [{
      pageIndex: 0,
      pageUrl: finalReport.page.finalUrl ?? null,
      title: finalReport.page.title ?? null,
      artifactSafeName: null,
      nodeCount: Array.isArray(finalReport.nodes) ? finalReport.nodes.length : null,
      elementCount: Array.isArray(finalReport.elements) ? finalReport.elements.length : null,
      artifacts: {
        finalReport: artifactRef(location, 'final-report.json'),
        analysisSummary: artifactRef(location, 'analysis-summary.json'),
        baselineAnnotated: artifactRef(location, 'baseline-annotated.png'),
      },
    }];
  }

  return [...pageMap.values()].map((page) => ({
    ...page,
    artifacts: {
      finalReport: artifactRef(location, `pages/${page.artifactSafeName}/final-report.json`),
      analysisSummary: artifactRef(location, `pages/${page.artifactSafeName}/analysis-summary.json`),
      baselineAnnotated: artifactRef(location, `pages/${page.artifactSafeName}/baseline-annotated.png`),
    },
  }));
}

function artifactRef(location, relativePath) {
  const normalized = relativePath.replace(/\\/g, '/');
  return {
    path: `outputs/${location.relPath}/${normalized}`,
    url: `/outputs/${location.relPath}/${normalized}`,
  };
}

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function exists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

export default router;