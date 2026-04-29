import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

export async function fetchJsonArtifact(s3Url) {
  const { bucket, key } = parseS3Url(s3Url);
  const response = await s3Client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const text = await bodyToString(response.Body);
  return JSON.parse(text);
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
  const reportForS3 = attachPageImageArtifacts(effectiveFinalReport, pageImageArtifacts);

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
    artifactPrefix: buildS3Url(bucket, prefix),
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
  if (!body) return '';
  if (typeof body.transformToString === 'function') {
    return body.transformToString('utf8');
  }

  const chunks = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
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
