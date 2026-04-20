'use strict';

require('dotenv').config();

const express = require('express');
const { poll, stopPolling } = require('./src/worker');
const redis = require('./src/redisClient');

const app = express();
app.use(express.json());

// ── 헬스체크 ─────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'autoqa-worker' });
});

// ── SQS 폴링 시작 ────────────────────────────────────────────────────────
poll().catch((err) => {
  console.error('[WORKER] 폴링 치명적 오류:', err.message);
  process.exit(1);
});

// ── 그레이스풀 셧다운 ────────────────────────────────────────────────────
async function shutdown(signal) {
  console.log(`[WORKER] ${signal} 수신 — 셧다운 시작`);
  stopPolling();
  await redis.quit().catch(() => {});
  console.log('[WORKER] 셧다운 완료');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

module.exports = app;
