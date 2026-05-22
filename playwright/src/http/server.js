/**
 * src/http/server.js
 *
 * Express application factory for the QA analysis & execution engine.
 * Routes:
 *   POST /analyze       — single-page DOM analysis (qa-analysis)
 *   POST /crawl         — multi-page BFS crawl (qa-analysis)
 *   POST /audit         — quality audit over previous outputs
 *   POST /qa/run        — execute a QA scenario suite (qa-execution)
 *   POST /qa/validate   — validate a QA scenario suite
 *   GET  /qa/runs       — list past QA runs
 *   POST /training/codegen/parse — extract Codegen actions and optional analysis matches
 *   POST /training/codegen/save-candidate — persist human-reviewed A-grade training sample
 *   GET  /artifacts/:id — list local analysis artifacts
 *   GET  /health        — health probe
 *
 * The `app.listen()` call lives in src/index.js so the factory can be
 * re-used by tests and by the unified entry point.
 */

import express from 'express';
import { fileURLToPath } from 'url';
import path from 'path';

import analyzeRouter from './routes/analyze.js';
import artifactsRouter from './routes/artifacts.js';
import auditRouter   from './routes/audit.js';
import crawlRouter   from './routes/crawl.js';
import qaRouter      from './routes/qa.js';
import trainingRouter from './routes/training.js';

const __dirname    = path.dirname(fileURLToPath(import.meta.url));
// src/http/server.js → 2 levels up = playwright/
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const PUBLIC_DIR   = path.join(PROJECT_ROOT, 'public');
const OUTPUTS_DIR  = path.join(PROJECT_ROOT, 'outputs');

export function createApp() {
  const app = express();

  app.use(express.json({ limit: '50mb' }));
  app.use(express.static(PUBLIC_DIR));
  app.use('/outputs', express.static(OUTPUTS_DIR));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'autoqa-engine' });
  });

  app.use('/', analyzeRouter);
  app.use('/', artifactsRouter);
  app.use('/', auditRouter);
  app.use('/', crawlRouter);
  app.use('/', qaRouter);
  app.use('/', trainingRouter);

  return app;
}

export default createApp;
