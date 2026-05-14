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
        const pageMeta = pageIndex.get(entry.name) ?? {};
        const authMode = normalizeAuthMode(pageMeta.authMode ?? summary?.page?.authMode);
        const storageStateApplied = pageMeta.storageStateApplied ?? summary?.page?.storageStateApplied ?? authMode === 'authenticated';
        pageSummaries.push({
          artifactSafeName: entry.name,
          url: pageMeta.url ?? summary?.page?.url ?? null,
          normalizedPath: summary?.page?.normalizedPath ?? null,
          title: summary?.page?.title ?? null,
          page: {
            url: pageMeta.url ?? summary?.page?.url ?? null,
            title: summary?.page?.title ?? null,
            hostname: summary?.page?.hostname ?? null,
            normalizedPath: summary?.page?.normalizedPath ?? null,
            authMode,
            storageStateApplied,
          },
          authMode,
          storageStateApplied,
          actionCandidates: qualifyActionCandidates(summary?.actionCandidates ?? [], entry.name, { authMode, storageStateApplied }),
          assertionTargets: qualifyNodeRefs(summary?.assertionTargets ?? [], entry.name, { authMode, storageStateApplied }),
          elements: qualifyNodeRefs(summary?.elements ?? [], entry.name, { authMode, storageStateApplied }),
          functionalPaths: qualifyFunctionalPaths(summary?.functionalPaths ?? [], entry.name, { authMode, storageStateApplied }),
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
    schemaVersion: '1.1',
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

function normalizeAuthMode(value) {
  return value === 'authenticated' ? 'authenticated' : 'anonymous';
}

function qualifyActionCandidates(candidates, artifactSafeName, authContext = {}) {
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
      authMode: candidate.authMode ?? authContext.authMode,
      storageStateApplied: candidate.storageStateApplied ?? authContext.storageStateApplied,
    };
  });
}

function qualifyNodeRefs(items, artifactSafeName, authContext = {}) {
  return items.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const sourceNodeId = item.sourceNodeId ?? item.nodeId ?? null;
    const normalizedSourceNodeId = sourceNodeId && String(sourceNodeId).startsWith(`${artifactSafeName}:`)
      ? String(sourceNodeId).slice(artifactSafeName.length + 1)
      : sourceNodeId;
    const qualifiedNodeId = normalizedSourceNodeId ? `${artifactSafeName}:${normalizedSourceNodeId}` : null;
    return {
      ...item,
      nodeId: qualifiedNodeId ?? item.nodeId,
      qualifiedNodeId,
      sourceNodeId: normalizedSourceNodeId,
      pageArtifactSafeName: artifactSafeName,
      authMode: item.authMode ?? authContext.authMode,
      storageStateApplied: item.storageStateApplied ?? authContext.storageStateApplied,
    };
  });
}

function qualifyFunctionalPaths(paths, artifactSafeName, authContext = {}) {
  return paths.map((functionalPath) => {
    if (!functionalPath || typeof functionalPath !== 'object') return functionalPath;
    const sourceNodeId = functionalPath.feature?.nodeId ?? null;
    const normalizedSourceNodeId = sourceNodeId && String(sourceNodeId).startsWith(`${artifactSafeName}:`)
      ? String(sourceNodeId).slice(artifactSafeName.length + 1)
      : sourceNodeId;
    const qualifiedNodeId = normalizedSourceNodeId ? `${artifactSafeName}:${normalizedSourceNodeId}` : null;
    return {
      ...functionalPath,
      authMode: functionalPath.authMode ?? authContext.authMode,
      storageStateApplied: functionalPath.storageStateApplied ?? authContext.storageStateApplied,
      pageArtifactSafeName: artifactSafeName,
      feature: {
        ...(functionalPath.feature ?? {}),
        nodeId: qualifiedNodeId ?? sourceNodeId,
        qualifiedNodeId,
        sourceNodeId: normalizedSourceNodeId,
      },
      interaction: qualifyInteraction(functionalPath.interaction, artifactSafeName),
    };
  });
}

function qualifyInteraction(interaction, artifactSafeName) {
  if (!interaction || typeof interaction !== 'object') return interaction;
  const sequence = Array.isArray(interaction.sequence)
    ? interaction.sequence.map((step) => {
        if (!step || typeof step !== 'object') return step;
        const nodeId = step.targetNodeId;
        if (!nodeId) return step;
        const normalizedNodeId = String(nodeId).startsWith(`${artifactSafeName}:`)
          ? String(nodeId).slice(artifactSafeName.length + 1)
          : nodeId;
        return {
          ...step,
          targetNodeId: `${artifactSafeName}:${normalizedNodeId}`,
          sourceTargetNodeId: normalizedNodeId,
        };
      })
    : interaction.sequence;
  return { ...interaction, sequence };
}