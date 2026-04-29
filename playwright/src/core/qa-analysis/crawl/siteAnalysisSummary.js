import fsp from 'fs/promises';
import path from 'path';

export async function buildSiteAnalysisSummary({ jobId, outputPath, finalReport }) {
  const pagesDir = path.join(outputPath, 'pages');
  const pageSummaries = [];
  const pageIndex = new Map((finalReport?.pages ?? []).map((page) => [page.artifactSafeName, page]));

  try {
    const entries = await fsp.readdir(pagesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const summaryPath = await findPageAnalysisSummaryPath(pagesDir, entry.name);
      if (!summaryPath) continue;

      try {
        const summary = JSON.parse(await fsp.readFile(summaryPath, 'utf8'));
        pageSummaries.push({
          artifactSafeName: entry.name,
          url: pageIndex.get(entry.name)?.url ?? summary?.page?.url ?? null,
          normalizedPath: summary?.page?.normalizedPath ?? null,
          title: summary?.page?.title ?? null,
          actionCandidates: qualifyActionCandidates(summary?.actionCandidates ?? [], entry.name),
          assertionHints: summary?.assertionHints ?? [],
          recommendedTestTypes: summary?.recommendedTestTypes ?? [],
          sourceSummary: `pages/${entry.name}/${path.basename(summaryPath)}`,
        });
      } catch {
        // Some pages can be skipped, out of scope, or degraded and may not have a page summary.
      }
    }
  } catch {
    // Keep the site-level handoff file present even if no page directory exists yet.
  }

  return {
    schemaVersion: '1.0',
    artifactType: 'site-analysis-summary',
    producer: 'playwright-worker',
    jobId: String(jobId),
    generatedAt: new Date().toISOString(),
    site: {
      rootUrl: finalReport?.rootUrl ?? finalReport?.originalUrl ?? null,
      rootHost: finalReport?.rootHost ?? null,
      crawlSummary: finalReport?.crawlSummary ?? null,
      graphStats: finalReport?.graphStats ?? null,
      siteSummary: finalReport?.siteSummary ?? null,
    },
    pageSummaryCount: pageSummaries.length,
    pageBriefCount: pageSummaries.length,
    pageSummaries,
    pageBriefs: pageSummaries,
  };
}

async function findPageAnalysisSummaryPath(pagesDir, artifactSafeName) {
  const preferred = path.join(pagesDir, artifactSafeName, 'analysis-summary.json');
  try {
    await fsp.access(preferred);
    return preferred;
  } catch {
    // Fall back to old local outputs so older runs remain inspectable.
  }

  const legacy = path.join(pagesDir, artifactSafeName, 'scenario-brief.json');
  try {
    await fsp.access(legacy);
    return legacy;
  } catch {
    return null;
  }
}

function qualifyActionCandidates(candidates, artifactSafeName) {
  return candidates.map((candidate) => {
    if (!candidate || typeof candidate !== 'object') return candidate;
    const sourceNodeId = candidate.sourceNodeId ?? candidate.nodeId ?? null;
    const normalizedSourceNodeId = sourceNodeId && String(sourceNodeId).startsWith(`${artifactSafeName}:`)
      ? String(sourceNodeId).slice(artifactSafeName.length + 1)
      : sourceNodeId;
    const qualifiedNodeId = normalizedSourceNodeId ? `${artifactSafeName}:${normalizedSourceNodeId}` : null;
    return {
      ...candidate,
      nodeId: qualifiedNodeId ?? candidate.nodeId,
      qualifiedNodeId,
      sourceNodeId: normalizedSourceNodeId,
      pageArtifactSafeName: artifactSafeName,
    };
  });
}