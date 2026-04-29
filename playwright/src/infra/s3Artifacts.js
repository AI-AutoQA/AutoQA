import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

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
  const briefPath = path.join(outputPath, 'scenario-brief.json');

  await ensureJsonFile(summaryPath, buildFallbackSummary(finalReport));
  await ensureJsonFile(briefPath, await buildAggregateBrief({ jobId, outputPath, finalReport }));

  const bucket = resolveBucket();
  const prefix = buildArtifactPrefix(jobId, 'analysis');

  const [briefS3Url, summaryS3Url, analysisS3Url] = await Promise.all([
    uploadFileArtifact({ jobId, stage: 'analysis', fileName: 'scenario-brief.json', filePath: briefPath }),
    uploadFileArtifact({ jobId, stage: 'analysis', fileName: 'site-summary.json', filePath: summaryPath }),
    uploadFileArtifact({ jobId, stage: 'analysis', fileName: 'final-report.json', filePath: analysisPath }),
  ]);

  return {
    briefS3Url,
    summaryS3Url,
    analysisS3Url,
    artifactPrefix: buildS3Url(bucket, prefix),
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

async function buildAggregateBrief({ jobId, outputPath, finalReport }) {
  const pagesDir = path.join(outputPath, 'pages');
  const briefs = [];
  const pageIndex = new Map((finalReport?.pages ?? []).map((page) => [page.artifactSafeName, page]));

  try {
    const entries = await readdir(pagesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const briefPath = path.join(pagesDir, entry.name, 'scenario-brief.json');
      try {
        const brief = JSON.parse(await readFile(briefPath, 'utf8'));
        briefs.push({
          artifactSafeName: entry.name,
          url: pageIndex.get(entry.name)?.url ?? brief?.page?.url ?? null,
          normalizedPath: brief?.page?.normalizedPath ?? null,
          title: brief?.page?.title ?? null,
          actionCandidates: brief?.actionCandidates ?? [],
          assertionHints: brief?.assertionHints ?? [],
          recommendedTestTypes: brief?.recommendedTestTypes ?? [],
          sourceBrief: `pages/${entry.name}/scenario-brief.json`,
        });
      } catch {
        // Some pages can be intentionally skipped or degraded and may not have a brief.
      }
    }
  } catch {
    // Fallback remains useful even when no page-level briefs were generated.
  }

  return {
    schemaVersion: '1.0',
    artifactType: 'site-scenario-brief',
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
    pageBriefCount: briefs.length,
    pageBriefs: briefs,
  };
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
