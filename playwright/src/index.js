/**
 * src/index.js
 *
 * Unified entry point for the AutoQA Playwright service.
 * Starts:
 *   1. The Express HTTP API on PORT (default 3001).
 *   2. (Optional) SQS pollers for SQS_QUEUE_URL, ANALYZE_QUEUE_URL,
 *      and EXECUTE_QUEUE_URL when configured.
 *
 * Graceful shutdown stops the SQS loop and closes the HTTP server.
 */

import 'dotenv/config';

import { createApp } from './http/server.js';
import redis         from './infra/redisClient.js';

const PORT = parseInt(process.env.PORT || '3001', 10);

const app = createApp();

const httpServer = app.listen(PORT, '0.0.0.0', () => {
  console.log(`[server] listening on http://0.0.0.0:${PORT}`);
  console.log(`[server] UI      → http://localhost:${PORT}/`);
  console.log(`[server] Health  → GET  http://localhost:${PORT}/health`);
  console.log(`[server] Analyze → POST http://localhost:${PORT}/analyze`);
  console.log(`[server] Crawl   → POST http://localhost:${PORT}/crawl`);
  console.log(`[server] Audit   → POST http://localhost:${PORT}/audit`);
  console.log(`[server] QA Run  → POST http://localhost:${PORT}/qa/run`);
  console.log(`[server] QA Val  → POST http://localhost:${PORT}/qa/validate`);
});

httpServer.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[server] Port ${PORT} is already in use.`);
  } else {
    console.error('[server] Failed to start:', err.message);
  }
  process.exit(1);
});

// ── Optional: SQS worker ────────────────────────────────────────────────────
let stopWorker = () => {};

const queueConfigs = resolveQueueConfigs();

if (queueConfigs.length > 0) {
  const { poll, stopPolling } = await import('./worker/sqsConsumer.js');
  stopWorker = stopPolling;

  for (const config of queueConfigs) {
    poll(config).catch((err) => {
      console.error(`[WORKER:${config.queueName}] 폴링 치명적 오류:`, err.message);
      process.exit(1);
    });
  }
} else {
  console.log('[WORKER] SQS_QUEUE_URL/ANALYZE_QUEUE_URL/EXECUTE_QUEUE_URL 미설정 — SQS 폴러는 비활성화됩니다 (HTTP 서버만 실행).');
}

function resolveQueueConfigs() {
  const candidates = [
    { queueName: 'legacy', queueUrl: process.env.SQS_QUEUE_URL },
    { queueName: 'analyze', queueUrl: process.env.ANALYZE_QUEUE_URL || process.env.SQS_ANALYZE_QUEUE_URL },
    { queueName: 'execute', queueUrl: process.env.EXECUTE_QUEUE_URL || process.env.SQS_EXECUTE_QUEUE_URL },
  ];

  const seen = new Set();
  return candidates.filter(({ queueUrl }) => {
    if (!queueUrl || seen.has(queueUrl)) return false;
    seen.add(queueUrl);
    return true;
  });
}

// ── Graceful shutdown ───────────────────────────────────────────────────────
async function shutdown(signal) {
  console.log(`[main] ${signal} 수신 — 셧다운 시작`);
  stopWorker();
  await new Promise((resolve) => httpServer.close(() => resolve()));
  await redis.quit().catch(() => {});
  console.log('[main] 셧다운 완료');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
