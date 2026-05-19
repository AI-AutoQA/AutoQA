import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { buildSiteAnalysisSummary } from '../core/qa-analysis/crawl/siteAnalysisSummary.js';

const AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2';
const AWS_ENDPOINT = process.env.AWS_ENDPOINT_URL;
const DEFAULT_PREFIX = process.env.S3_ARTIFACT_PREFIX || 'reports';

const s3Client = new S3Client({
  region: AWS_REGION,
  ...(AWS_ENDPOINT
    ? {
        endpoint: AWS_ENDPOINT,
        forcePathStyle: true,
        credentials: {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'test',
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'test',
        },
      }
    : {}),
});

export function isS3Configured() {
  return !!resolveBucket(false);
}

export function buildArtifactPrefix(jobId, stage) {
  return `${DEFAULT_PREFIX}/${safeKeySegment(jobId)}/${stage}`;
}

export function buildS3Url(bucket, key) {
  return `s3://${bucket}/${key}`;
}

export async function uploadJsonArtifact({ jobId, stage, fileName, payload, key = null }) {
  const bucket = resolveBucket();
  const objectKey = key || `${buildArtifactPrefix(jobId, stage)}/${fileName}`;
  const body = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');

  await s3Client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: objectKey,
    Body: body,
    ContentType: 'application/json; charset=utf-8',
  }));

  console.log(`[S3] uploaded ${buildS3Url(bucket, objectKey)} (${body.length} bytes)`);
  return buildS3Url(bucket, objectKey);
}

export async function uploadFileArtifact({ jobId, stage, fileName, filePath, key = null, contentType = 'application/json; charset=utf-8' }) {
  const bucket = resolveBucket();
  const objectKey = key || `${buildArtifactPrefix(jobId, stage)}/${fileName}`;
  const body = await readFile(filePath);

  await s3Client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: objectKey,
    Body: body,
    ContentType: contentType,
  }));

  console.log(`[S3] uploaded ${buildS3Url(bucket, objectKey)} (${body.length} bytes)`);
  return buildS3Url(bucket, objectKey);
}

export async function uploadQaExecutionArtifactImmediate({
  jobId,
  scenarioId,
  filePath,
  type,
  label,
  isFailureArtifact = false,
  expiresIn = 3600,
}) {
  if (!filePath) return null;

  const localPath = resolveLocalArtifactPath(filePath);
  try {
    await stat(localPath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.warn(`[S3] QA execution artifact not found, skipping: ${toPosixPath(filePath)}`);
      return null;
    }
    throw error;
  }

  const bucket = resolveBucket();
  const prefix = buildArtifactPrefix(jobId, 'execute');
  const artifactType = type || inferArtifactType(localPath);
  const contentType = contentTypeForFile(localPath);
  const fileName = path.posix.basename(toPosixPath(localPath));
  const objectKey = [
    prefix,
    'scenarios',
    safeKeySegment(scenarioId ?? 'scenario'),
    artifactDirectory(artifactType),
    safeKeySegment(fileName),
  ].join('/');

  const s3Url = await uploadFileArtifact({
    jobId,
    stage: 'execute',
    fileName,
    filePath: localPath,
    key: objectKey,
    contentType,
  });
  const presignedUrl = await getSignedUrl(
    s3Client,
    new GetObjectCommand({ Bucket: bucket, Key: objectKey }),
    { expiresIn },
  );

  return {
    type: artifactType,
    scenarioId: scenarioId ?? null,
    fileName,
    label: label ?? null,
    localPath: toPosixPath(filePath),
    s3Url,
    presignedUrl,
    contentType,
    isFailureArtifact,
  };
}

export async function fetchJsonArtifact(s3Url) {
  const { bucket, key } = parseS3Url(s3Url);
  const response = await s3Client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const text = await bodyToString(response.Body);
  return JSON.parse(text);
}

export async function fetchFileArtifact(s3Url, destinationPath) {
  const { bucket, key } = parseS3Url(s3Url);
  const response = await s3Client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const body = await bodyToBuffer(response.Body);
  await mkdir(path.dirname(destinationPath), { recursive: true });
  await writeFile(destinationPath, body);
  return destinationPath;
}

export async function deleteS3Artifact(s3Url) {
  if (!s3Url) return false;
  const { bucket, key } = parseS3Url(s3Url);
  await s3Client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  return true;
}

export async function uploadPageScreenshotImmediate({ jobId, artifactSafeName, localImagePath, expiresIn = 3600 }) {
  if (!isS3Configured()) return null;
  const bucket = resolveBucket();
  const key = `${buildArtifactPrefix(jobId, 'analysis')}/pages/${safeKeySegment(artifactSafeName)}/baseline-annotated.png`;

  try {
    await stat(localImagePath);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }

  await uploadFileArtifact({
    jobId,
    stage: 'analysis',
    fileName: 'baseline-annotated.png',
    filePath: localImagePath,
    key,
    contentType: 'image/png',
  });

  const presignedUrl = await getSignedUrl(
    s3Client,
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { expiresIn },
  );

  return { s3Url: buildS3Url(bucket, key), presignedUrl };
}

export async function uploadPageAnalysisArtifacts({ jobId, outputPath, finalReport }) {
  const analysisPath = path.join(outputPath, 'final-report.json');
  const summaryPath = path.join(outputPath, 'site-summary.json');
  const analysisSummaryPath = path.join(outputPath, 'analysis-summary.json');

  const effectiveFinalReport = finalReport ?? JSON.parse(await readFile(analysisPath, 'utf8'));

  await ensureJsonFile(summaryPath, buildFallbackSummary(effectiveFinalReport));
  await ensureJsonFile(analysisSummaryPath, await buildSiteAnalysisSummary({ jobId, outputPath, finalReport: effectiveFinalReport }));

  const bucket = resolveBucket();
  const prefix = buildArtifactPrefix(jobId, 'analysis');
  const pageImageArtifacts = await uploadPageAnnotatedScreenshots({
    jobId,
    outputPath,
    finalReport: effectiveFinalReport,
    prefix,
  });
  const graphArtifacts = await uploadCrawlGraphArtifacts({ jobId, outputPath, prefix, finalReport: effectiveFinalReport });
  const authSessionArtifact = await uploadAuthSessionArtifact({ jobId, outputPath, prefix, finalReport: effectiveFinalReport });
  const reportForS3 = attachGraphArtifacts(
    attachAuthSessionArtifact(
      attachPageImageArtifacts(effectiveFinalReport, pageImageArtifacts),
      authSessionArtifact,
    ),
    graphArtifacts,
  );

  const [analysisSummaryS3Url, summaryS3Url, analysisS3Url] = await Promise.all([
    uploadFileArtifact({ jobId, stage: 'analysis', fileName: 'analysis-summary.json', filePath: analysisSummaryPath }),
    uploadFileArtifact({ jobId, stage: 'analysis', fileName: 'site-summary.json', filePath: summaryPath }),
    uploadJsonArtifact({ jobId, stage: 'analysis', fileName: 'final-report.json', payload: reportForS3 }),
  ]);

  return {
    analysisSummaryS3Url,
    briefS3Url: analysisSummaryS3Url,
    summaryS3Url,
    analysisS3Url,
    pageImageArtifacts,
    graphArtifacts,
    authSessionArtifact,
    artifactPrefix: buildS3Url(bucket, prefix),
  };
}

export async function uploadQaExecutionArtifacts({ jobId, suiteReport }) {
  const prefix = buildArtifactPrefix(jobId, 'execute');
  const uploadedByPath = new Map();
  const executionArtifacts = [];
  const failureArtifacts = [];

  const scenarioReports = [];
  for (const scenarioReport of suiteReport?.scenarioReports ?? []) {
    const scenarioId = scenarioReport?.scenarioId ?? 'scenario';
    const scenarioArtifacts = [];

    const uploadScenarioFile = async ({ filePath, type, label, existingS3Url = null, fileName: providedFileName = null, isFailureArtifact = false }) => {
      if (!filePath && !existingS3Url) return null;

      const localPath = filePath ? resolveLocalArtifactPath(filePath) : null;
      const cacheKey = localPath ? path.resolve(localPath) : existingS3Url;
      if (uploadedByPath.has(cacheKey)) {
        const cached = uploadedByPath.get(cacheKey);
        scenarioArtifacts.push(cached);
        if (isFailureArtifact) failureArtifacts.push(cached);
        return cached;
      }

      if (!existingS3Url) {
        try {
          await stat(localPath);
        } catch (error) {
          if (error.code === 'ENOENT') {
            console.warn(`[S3] QA execution artifact not found, skipping: ${toPosixPath(filePath)}`);
            return null;
          }
          throw error;
        }
      }

      const artifactType = type || (localPath ? inferArtifactType(localPath) : inferArtifactType(providedFileName ?? ''));
      const contentType = localPath ? contentTypeForFile(localPath) : contentTypeForFile(providedFileName ?? '');
      const fileName = providedFileName || (localPath ? path.posix.basename(toPosixPath(localPath)) : 'artifact');
      const objectKey = [
        prefix,
        'scenarios',
        safeKeySegment(scenarioId),
        artifactDirectory(artifactType),
        safeKeySegment(fileName),
      ].join('/');

      const s3Url = existingS3Url ?? (await uploadFileArtifact({
        jobId,
        stage: 'execute',
        fileName,
        filePath: localPath,
        key: objectKey,
        contentType,
      }));

      const artifact = {
        type: artifactType,
        scenarioId,
        fileName,
        label: label ?? null,
        localPath: filePath ? toPosixPath(filePath) : null,
        s3Url,
        contentType,
        isFailureArtifact,
      };

      uploadedByPath.set(cacheKey, artifact);
      executionArtifacts.push(artifact);
      scenarioArtifacts.push(artifact);
      if (isFailureArtifact) failureArtifacts.push(artifact);
      return artifact;
    };

    const nextReport = {
      ...scenarioReport,
      stepResults: [],
    };

    if (scenarioReport?.videoPath) {
      const videoArtifact = await uploadScenarioFile({
        filePath: scenarioReport.videoPath,
        type: 'video',
        label: 'scenario recording',
        existingS3Url: scenarioReport.videoS3Url ?? scenarioReport.videoArtifact?.s3Url ?? null,
        fileName: scenarioReport.videoArtifact?.fileName ?? null,
        isFailureArtifact: scenarioReport.status === 'failed',
      });
      if (videoArtifact) {
        nextReport.videoS3Url = videoArtifact.s3Url;
        nextReport.videoArtifact = videoArtifact;
      }
    }

    for (const stepResult of scenarioReport?.stepResults ?? []) {
      const nextStep = {
        ...stepResult,
        artifacts: [],
      };

      for (const artifact of stepResult?.artifacts ?? []) {
        const uploaded = await uploadScenarioFile({
          filePath: artifact?.path,
          type: artifact?.type,
          label: artifact?.label,
          existingS3Url: artifact?.s3Url ?? null,
          fileName: artifact?.fileName ?? null,
          isFailureArtifact: isFailureScreenshotArtifact(artifact, stepResult),
        });
        nextStep.artifacts.push(uploaded ? { ...artifact, s3Url: uploaded.s3Url } : artifact);
      }

      nextReport.stepResults.push(nextStep);
    }

    if (scenarioArtifacts.length) {
      nextReport.executionArtifacts = scenarioArtifacts;
      nextReport.failureArtifacts = scenarioArtifacts.filter((artifact) => artifact.isFailureArtifact);
    }

    const resultS3Url = await uploadJsonArtifact({
      jobId,
      stage: 'execute',
      fileName: 'result.json',
      payload: nextReport,
      key: `${prefix}/scenarios/${safeKeySegment(scenarioId)}/result.json`,
    });
    nextReport.resultS3Url = resultS3Url;

    const resultArtifact = {
      type: 'scenario-result',
      scenarioId,
      fileName: 'result.json',
      label: 'scenario result',
      localPath: `${safeKeySegment(scenarioId)}/result.json`,
      s3Url: resultS3Url,
      contentType: 'application/json; charset=utf-8',
      isFailureArtifact: false,
    };
    executionArtifacts.push(resultArtifact);
    nextReport.executionArtifacts = [...(nextReport.executionArtifacts ?? []), resultArtifact];

    scenarioReports.push(nextReport);
  }

  return {
    ...suiteReport,
    scenarioReports,
    executionArtifacts,
    failureArtifacts,
  };
}

async function uploadPageAnnotatedScreenshots({ jobId, outputPath, finalReport, prefix }) {
  const pages = collectPageArtifacts(finalReport);
  const uploaded = [];

  for (const page of pages) {
    const artifactSafeName = page.artifactSafeName;
    if (!artifactSafeName) continue;

    const imagePath = path.join(outputPath, 'pages', artifactSafeName, 'baseline-annotated.png');
    try {
      const s3Url = await uploadFileArtifact({
        jobId,
        stage: 'analysis',
        fileName: 'baseline-annotated.png',
        filePath: imagePath,
        key: `${prefix}/pages/${safeKeySegment(artifactSafeName)}/baseline-annotated.png`,
        contentType: 'image/png',
      });
      uploaded.push({
        pageIndex: page.pageIndex ?? null,
        pageUrl: page.url ?? null,
        title: page.title ?? null,
        artifactSafeName,
        localPath: `pages/${artifactSafeName}/baseline-annotated.png`,
        s3Url,
      });
    } catch (error) {
      if (error.code === 'ENOENT') {
        console.warn(`[S3] baseline-annotated.png 없음, 업로드 건너뜀 (${artifactSafeName})`);
        continue;
      }
      throw error;
    }
  }

  return uploaded;
}

async function uploadCrawlGraphArtifacts({ jobId, outputPath, prefix, finalReport }) {
  const candidates = [
    { key: 'graphJsonS3Url', type: 'graph-json', fileName: 'crawl-graph.json', pathField: 'graphJsonPath', contentType: 'application/json; charset=utf-8' },
    { key: 'graphMermaidS3Url', type: 'graph-mermaid', fileName: 'crawl-graph.mmd', pathField: 'graphMermaidPath', contentType: 'text/plain; charset=utf-8' },
    { key: 'graphHtmlS3Url', type: 'graph-html', fileName: 'crawl-graph.html', pathField: 'graphHtmlPath', contentType: 'text/html; charset=utf-8' },
  ];

  const uploaded = {
    graphStats: finalReport?.graphVisualization?.graphStats ?? finalReport?.graphStats ?? null,
  };
  const files = [];

  for (const candidate of candidates) {
    const localPath = resolveGraphLocalPath(outputPath, finalReport?.graphVisualization?.[candidate.pathField], candidate.fileName);
    try {
      await stat(localPath);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }

    const s3Url = await uploadFileArtifact({
      jobId,
      stage: 'analysis',
      fileName: candidate.fileName,
      filePath: localPath,
      key: `${prefix}/graph/${candidate.fileName}`,
      contentType: candidate.contentType,
    });
    uploaded[candidate.key] = s3Url;
    files.push({ type: candidate.type, fileName: candidate.fileName, s3Url, contentType: candidate.contentType });
  }

  return files.length ? { ...uploaded, files } : null;
}

async function uploadAuthSessionArtifact({ jobId, outputPath, prefix, finalReport }) {
  const authSession = finalReport?.authSession ?? {};
  if (!authSession.reuseAvailable && !authSession.storageStateGenerated) return null;

  const sourceFileName = authSession.storageStateFileName || `session-${jobId}.json`;
  const sourcePath = path.join(outputPath, sourceFileName);
  try {
    await stat(sourcePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.warn(`[S3] auth storageState 없음, 업로드 건너뜀 (${sourceFileName})`);
      return null;
    }
    throw error;
  }

  const fileName = 'storage-state.json';
  const s3Url = await uploadFileArtifact({
    jobId,
    stage: 'analysis',
    fileName,
    filePath: sourcePath,
    key: `${prefix}/private/${fileName}`,
    contentType: 'application/json; charset=utf-8',
  });

  return {
    type: 'auth-storage-state',
    fileName,
    localPath: sourceFileName,
    s3Url,
    contentType: 'application/json; charset=utf-8',
  };
}

function collectPageArtifacts(finalReport) {
  const byName = new Map();
  for (const page of finalReport?.pageReports ?? []) {
    if (!page?.artifactSafeName) continue;
    byName.set(page.artifactSafeName, {
      artifactSafeName: page.artifactSafeName,
      pageIndex: page.pageIndex,
      url: page.url,
      title: page.title,
    });
  }
  for (const page of finalReport?.pages ?? []) {
    if (!page?.artifactSafeName || byName.has(page.artifactSafeName)) continue;
    byName.set(page.artifactSafeName, {
      artifactSafeName: page.artifactSafeName,
      pageIndex: page.pageIndex,
      url: page.url,
      title: page.title,
    });
  }
  return [...byName.values()];
}

function attachPageImageArtifacts(finalReport, pageImageArtifacts) {
  if (!pageImageArtifacts.length) return finalReport;

  const imageByName = new Map(pageImageArtifacts.map((artifact) => [artifact.artifactSafeName, artifact]));
  return {
    ...finalReport,
    pageImageArtifacts,
    pageReports: (finalReport?.pageReports ?? []).map((page) => ({
      ...page,
      baselineAnnotatedS3Url: imageByName.get(page.artifactSafeName)?.s3Url ?? page.baselineAnnotatedS3Url ?? null,
    })),
    pages: (finalReport?.pages ?? []).map((page) => ({
      ...page,
      baselineAnnotatedS3Url: imageByName.get(page.artifactSafeName)?.s3Url ?? page.baselineAnnotatedS3Url ?? null,
    })),
  };
}

function attachGraphArtifacts(finalReport, graphArtifacts) {
  if (!graphArtifacts) return finalReport;
  return {
    ...finalReport,
    graphVisualization: {
      ...(finalReport?.graphVisualization ?? {}),
      graphJsonS3Url: graphArtifacts.graphJsonS3Url ?? null,
      graphMermaidS3Url: graphArtifacts.graphMermaidS3Url ?? null,
      graphHtmlS3Url: graphArtifacts.graphHtmlS3Url ?? null,
    },
  };
}

function attachAuthSessionArtifact(finalReport, authSessionArtifact) {
  if (!authSessionArtifact) return finalReport;
  return {
    ...finalReport,
    authSession: {
      ...(finalReport?.authSession ?? {}),
      reuseAvailable: true,
      storageStateS3Url: authSessionArtifact.s3Url,
      storageStateArtifact: authSessionArtifact,
    },
  };
}

function resolveGraphLocalPath(outputPath, graphPath, fileName) {
  if (graphPath) {
    const normalized = String(graphPath).replaceAll('\\', '/');
    if (path.isAbsolute(normalized) || /^[a-zA-Z]:[\\/]/.test(graphPath)) return graphPath;
    const outputsIndex = normalized.lastIndexOf('outputs/');
    if (outputsIndex >= 0) return path.resolve(normalized.slice(outputsIndex));
  }
  return path.join(outputPath, fileName);
}

function resolveBucket(required = true) {
  const bucket = process.env.S3_BUCKET || process.env.S3_ARTIFACTS_BUCKET || process.env.AWS_S3_BUCKET;
  if (!bucket && required) {
    throw new Error('S3_BUCKET is required to publish QA artifacts');
  }
  return bucket || null;
}

function parseS3Url(s3Url) {
  if (!s3Url || !s3Url.startsWith('s3://')) {
    throw new Error(`Not an s3:// URL: ${s3Url}`);
  }

  const url = new URL(s3Url);
  const key = url.pathname.replace(/^\//, '');
  if (!url.hostname || !key) {
    throw new Error(`Invalid s3:// URL: ${s3Url}`);
  }
  return { bucket: url.hostname, key };
}

async function bodyToString(body) {
  const buffer = await bodyToBuffer(body);
  return buffer.toString('utf8');
}

async function bodyToBuffer(body) {
  if (!body) return Buffer.alloc(0);
  if (typeof body.transformToByteArray === 'function') {
    return Buffer.from(await body.transformToByteArray());
  }

  const chunks = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function ensureJsonFile(filePath, fallbackPayload) {
  try {
    await readFile(filePath, 'utf8');
  } catch {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify(fallbackPayload, null, 2), 'utf8');
  }
}

function buildFallbackSummary(finalReport) {
  return {
    schemaVersion: '1.0',
    artifactType: 'site-summary',
    producer: 'playwright-worker',
    generatedAt: new Date().toISOString(),
    site: {
      rootUrl: finalReport?.rootUrl ?? finalReport?.originalUrl ?? null,
      rootHost: finalReport?.rootHost ?? null,
      analyzedPageCount: finalReport?.crawlSummary?.totalPagesAnalyzed ?? finalReport?.pages?.length ?? 0,
    },
    crawlSummary: finalReport?.crawlSummary ?? {},
    graphStats: finalReport?.graphStats ?? {},
    notes: ['site-summary.json generation failed in crawlRunner; this fallback was generated for pipeline handoff.'],
  };
}

function safeKeySegment(value) {
  return String(value ?? 'unknown').replace(/[^a-zA-Z0-9._=-]/g, '_');
}

function resolveLocalArtifactPath(filePath) {
  const value = String(filePath ?? '');
  if (!value) return value;
  if (path.isAbsolute(value) || /^[a-zA-Z]:[\\/]/.test(value)) return value;
  return path.resolve(value);
}

function toPosixPath(filePath) {
  return String(filePath ?? '').replace(/\\/g, '/');
}

function inferArtifactType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) return 'screenshot';
  if (['.webm', '.mp4'].includes(extension)) return 'video';
  if (extension === '.zip') return 'trace';
  if (extension === '.json') return 'json';
  return 'artifact';
}

function artifactDirectory(type) {
  switch (type) {
    case 'screenshot':
      return 'screenshots';
    case 'video':
      return 'videos';
    case 'trace':
      return 'traces';
    case 'json':
      return 'json';
    default:
      return 'artifacts';
  }
}

function isFailureScreenshotArtifact(artifact, stepResult) {
  if (artifact?.type !== 'screenshot') return false;
  if (stepResult?.status === 'failed' || stepResult?.status === 'blocked') return true;
  return /^failure:/i.test(String(artifact?.label ?? ''));
}

function contentTypeForFile(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.webm':
      return 'video/webm';
    case '.mp4':
      return 'video/mp4';
    case '.zip':
      return 'application/zip';
    case '.json':
      return 'application/json; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}
