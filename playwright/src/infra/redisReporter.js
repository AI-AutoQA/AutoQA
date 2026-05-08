/**
 * src/redisReporter.js
 *
 * Single place for the worker to push status/progress to Redis.
 * Backend polls / subscribes Redis directly — no callback to backend REST.
 *
 * Two surfaces per job:
 *
 *   1. Live progress stream
 *      - PUB/SUB channel : `autoqa:progress:{jobId}`
 *      - Each entry      : { timestamp, level, kind, message, ...extra }
 *
 *   2. Latest status snapshot (for backend polling)
 *      - Key             : `autoqa:status:{jobId}`        (JSON, EX = STATUS_TTL_SEC)
 *      - History list    : `autoqa:progress:log:{jobId}`  (LPUSH+LTRIM, capped)
 */

import redis from './redisClient.js';

const STATUS_TTL_SEC      = parseInt(process.env.REDIS_STATUS_TTL_SEC      || '3600', 10); // 1h
const PROGRESS_LOG_MAX    = parseInt(process.env.REDIS_PROGRESS_LOG_MAX    || '500',  10);
const PROGRESS_LOG_TTL_SEC= parseInt(process.env.REDIS_PROGRESS_LOG_TTL_SEC|| '3600', 10);
const REALTIME_EVENT_VERSION = '2.4';

const channel = (jobId)    => `autoqa:progress:${jobId}`;
const statusKey = (jobId)  => `autoqa:status:${jobId}`;
const logKey = (jobId)     => `autoqa:progress:log:${jobId}`;

/** Publish a single progress entry (also persisted to a capped list). */
export async function publishProgress(jobId, entry) {
  if (!jobId) return;
  const ts = new Date().toISOString();
  const payload = JSON.stringify(normalizeProgressPayload({
    level: 'info',
    kind:  'log',
    timestamp: ts,
    ...entry,
  }));

  await publishAndPersist(jobId, payload);
}

/** Publish a structured realtime event for dashboard/websocket consumers. */
export async function publishRealtimeEvent(jobId, event) {
  if (!jobId) return;
  const ts = new Date().toISOString();
  const payload = JSON.stringify(normalizeProgressPayload({
    eventVersion: REALTIME_EVENT_VERSION,
    producer: 'playwright-worker',
    timestamp: ts,
    level: 'info',
    kind: 'realtime-event',
    ...event,
    jobId: String(jobId),
  }));

  await publishAndPersist(jobId, payload);
}

/**
 * Write the latest job status snapshot AND publish it on the same channel
 * with kind='status' so subscribers can react immediately. Backend pollers
 * just GET `autoqa:status:{jobId}` to read the latest state.
 */
export async function publishStatus(jobId, statusBody) {
  if (!jobId) return;

  const snapshot = {
    jobId,
    updatedAt: new Date().toISOString(),
    ...statusBody,
  };
  const payload = JSON.stringify(snapshot);

  try {
    await redis.set(statusKey(jobId), payload, 'EX', STATUS_TTL_SEC);
  } catch (e) {
    console.error('[Redis] status set error:', e.message);
  }

  try {
    await redis.publish(
      channel(jobId),
      JSON.stringify(normalizeProgressPayload({
        timestamp: snapshot.updatedAt,
        kind: 'status',
        ...snapshot,
      }))
    );
  } catch (e) {
    console.error('[Redis] status publish error:', e.message);
  }
}

function normalizeProgressPayload(payload) {
  const normalized = pruneEmpty(payload);
  if (normalized.log && normalized.message && normalized.log === normalized.message) {
    delete normalized.log;
  }
  if (normalized.log && !normalized.message) {
    normalized.message = normalized.log;
    delete normalized.log;
  }
  return normalized;
}

function pruneEmpty(value) {
  if (Array.isArray(value)) {
    return value
      .map(pruneEmpty)
      .filter((item) => item !== undefined && item !== null);
  }
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined || item === null) continue;
    const next = pruneEmpty(item);
    if (next === undefined || next === null) continue;
    if (Array.isArray(next) && next.length === 0) continue;
    if (typeof next === 'object' && !Array.isArray(next) && Object.keys(next).length === 0) continue;
    out[key] = next;
  }
  return out;
}

async function publishAndPersist(jobId, payload) {
  try {
    await redis.publish(channel(jobId), payload);
  } catch (e) {
    console.error('[Redis] publish error:', e.message);
  }

  try {
    await redis.multi()
      .lpush(logKey(jobId), payload)
      .ltrim(logKey(jobId), 0, PROGRESS_LOG_MAX - 1)
      .expire(logKey(jobId), PROGRESS_LOG_TTL_SEC)
      .exec();
  } catch (e) {
    console.error('[Redis] progress log write error:', e.message);
  }
}
