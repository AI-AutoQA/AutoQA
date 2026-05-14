/**
 * routes/crawl.js
 *
 * POST /crawl — BFS multi-page crawl endpoint.
 *
 * Accepts a starting URL, optional crawl limits, and optional credentials,
 * then runs a full BFS exploration returning an aggregated final report.
 *
 * SECURITY NOTES
 * ──────────────
 * - originalUrl is validated for protocol (http/https only) to prevent SSRF.
 * - Credentials are validated for type but never echoed back in any response,
 *   log line, or output artifact (only host name and outcome are recorded).
 * - crawlOptions are bounded to prevent resource exhaustion (maxPages ≤ CRAWL_MAX_PAGES_LIMIT,
 *   maxDepth ≤ 20, maxParallelPages ≤ CRAWL_MAX_PARALLEL_PAGES_LIMIT,
 *   maxParallelPreflightChecks ≤ CRAWL_MAX_PREFLIGHT_LIMIT, requestDelayMs ≤ 60000).
 *   Limits are configured via env vars (defaults: 200 / 8 / 16).
 * - robots.txt is respected by default and can be disabled only by explicit
 *   crawlOptions.respectRobotsTxt=false for owned/internal targets.
 *
 * Request body:
 * {
 *   "originalUrl": "https://example.com",          // required
 *   "credentials": {                                // optional
 *     "username": "user@example.com",
 *     "password": "secret",
 *     "loginUrl": "https://example.com/login"       // optional
 *   },
 *   "authHints": {                                  // optional
 *     "usernameSelector": "#email",
 *     "passwordSelector": "#password",
 *     "submitSelector":   "button[type=submit]",
 *     "postLoginSuccessUrlPattern": "/dashboard"
 *   },
 *   "crawlOptions": {                               // optional
 *     "maxPages":            20,   // default 20, max CRAWL_MAX_PAGES_LIMIT (env, default 200)
 *     "maxDepth":            5,    // default 5,  max 20
 *     "maxParallelPages":    3,    // default 3,  max CRAWL_MAX_PARALLEL_PAGES_LIMIT (env, default 8)
 *     "maxParallelPreflightChecks": 8, // default 8, max CRAWL_MAX_PREFLIGHT_LIMIT (env, default 16)
 *     "requestDelayMs":      750,  // default 750, max 60000; set 0 to disable stagger
 *     "blockResources":      false,// default false; true blocks images/fonts/media
 *     "respectRobotsTxt":    true  // default true; false disables robots.txt gating
 *   }
 * }
 *
 * Response body:
 * {
 *   "jobId":        "string",
 *   "status":       "done",
 *   "outputPath":   "string",
 *   "crawlSummary": { ... },
 *   "pageCount":    number
 * }
 */

import { Router } from 'express';
import { runCrawl }      from '../../core/qa-analysis/crawl/crawlRunner.js';
import { generateJobId } from '../../core/qa-analysis/utils.js';
import { buildLocalArtifactIndex } from './artifacts.js';

// ── Server-configurable validation limits ──────────────────────────────────
// Conservative defaults; override via env vars for high-spec deployments
// (e.g. ECS Fargate 4 vCPU / 16 GB).
const _LIMIT_MAX_PAGES   = parseInt(process.env.CRAWL_MAX_PAGES_LIMIT             || '200', 10);
const _LIMIT_PARALLEL_PG = parseInt(process.env.CRAWL_MAX_PARALLEL_PAGES_LIMIT    || '8',   10);
const _LIMIT_PREFLIGHT   = parseInt(process.env.CRAWL_MAX_PREFLIGHT_LIMIT         || '16',  10);

const router = Router();

router.post('/crawl', async (req, res) => {
  const { originalUrl, requestUrl: requestUrlInput, credentials, authHints, crawlOptions } = req.body ?? {};

  // ── Validate originalUrl ─────────────────────────────────────────────────────────
  if (!originalUrl || typeof originalUrl !== 'string') {
    return res.status(400).json({ error: '"originalUrl" is required and must be a string' });
  }

  let parsedOriginal;
  try {
    parsedOriginal = new URL(originalUrl);
  } catch {
    return res.status(400).json({ error: 'Invalid originalUrl format' });
  }

  if (!['http:', 'https:'].includes(parsedOriginal.protocol)) {
    return res.status(400).json({ error: 'Only http and https originalUrls are supported' });
  }

  // ── Validate requestUrl (optional — BFS start point, defaults to originalUrl) ──────────
  let safeRequestUrl = null;
  if (requestUrlInput !== undefined && requestUrlInput !== null) {
    if (typeof requestUrlInput !== 'string') {
      return res.status(400).json({ error: '"requestUrl" must be a string' });
    }
    let parsedReq;
    try { parsedReq = new URL(requestUrlInput); } catch {
      return res.status(400).json({ error: 'Invalid requestUrl format' });
    }
    if (!['http:', 'https:'].includes(parsedReq.protocol)) {
      return res.status(400).json({ error: 'Only http and https requestUrls are supported' });
    }
    safeRequestUrl = requestUrlInput;
  }

  // ── Validate credentials (optional) ─────────────────────────────────────────
  // Credentials are accepted but NEVER echoed in any response or log.
  let safeCredentials = null;

  if (credentials !== undefined && credentials !== null) {
    if (typeof credentials !== 'object' || Array.isArray(credentials)) {
      return res.status(400).json({ error: '"credentials" must be an object' });
    }
    if (credentials.username !== undefined && typeof credentials.username !== 'string') {
      return res.status(400).json({ error: '"credentials.username" must be a string' });
    }
    if (credentials.password !== undefined && typeof credentials.password !== 'string') {
      return res.status(400).json({ error: '"credentials.password" must be a string' });
    }
    if (credentials.loginUrl !== undefined && typeof credentials.loginUrl !== 'string') {
      return res.status(400).json({ error: '"credentials.loginUrl" must be a string' });
    }
    // Only forward credentials when both username and password are present
    if (credentials.username && credentials.password) {
      const loginUrl = credentials.loginUrl?.trim();
      safeCredentials = {
        username: credentials.username,
        password: credentials.password,
        ...(loginUrl ? { loginUrl } : {}),
      };
    }
  }

  // ── Validate crawlOptions (optional) ────────────────────────────────────────
  // ── Validate authHints (optional) ───────────────────────────────────────────
  // CSS selectors / URL patterns to assist the generic login executor.
  // Values are accepted as-is (they are used as Playwright CSS selectors or
  // substring matches only, never eval'd or used in raw SQL or shell commands).
  let safeAuthHints = null;

  if (authHints !== undefined && authHints !== null) {
    if (typeof authHints !== 'object' || Array.isArray(authHints)) {
      return res.status(400).json({ error: '"authHints" must be an object' });
    }
    const {
      usernameSelector, passwordSelector, submitSelector,
      loginUrlPattern, postLoginSuccessUrlPattern,
    } = authHints;
    const strOrUndef = (v, name) => {
      if (v !== undefined && typeof v !== 'string') {
        throw new Error(`"authHints.${name}" must be a string`);
      }
      return typeof v === 'string' && v.trim() ? v.trim() : undefined;
    };
    try {
      safeAuthHints = {};
      const us = strOrUndef(usernameSelector,          'usernameSelector');
      const ps = strOrUndef(passwordSelector,          'passwordSelector');
      const ss = strOrUndef(submitSelector,            'submitSelector');
      const lp = strOrUndef(loginUrlPattern,           'loginUrlPattern');
      const sp = strOrUndef(postLoginSuccessUrlPattern,'postLoginSuccessUrlPattern');
      if (us) safeAuthHints.usernameSelector            = us;
      if (ps) safeAuthHints.passwordSelector            = ps;
      if (ss) safeAuthHints.submitSelector              = ss;
      if (lp) safeAuthHints.loginUrlPattern             = lp;
      if (sp) safeAuthHints.postLoginSuccessUrlPattern  = sp;
      if (!Object.keys(safeAuthHints).length) safeAuthHints = null;
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
  }

  // ── Validate crawlOptions (optional) ────────────────────────────────────────
  let safeCrawlOptions = {};

  if (crawlOptions !== undefined && crawlOptions !== null) {
    if (typeof crawlOptions !== 'object' || Array.isArray(crawlOptions)) {
      return res.status(400).json({ error: '"crawlOptions" must be an object' });
    }

    const {
      maxPages,
      maxDepth,
      maxParallelPages,
      maxParallelPreflightChecks,
      requestDelayMs,
      blockResources,
      respectRobotsTxt,
    } = crawlOptions;

    if (maxPages !== undefined) {
      if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > _LIMIT_MAX_PAGES) {
        return res.status(400).json({ error: `"crawlOptions.maxPages" must be an integer between 1 and ${_LIMIT_MAX_PAGES}` });
      }
      safeCrawlOptions.maxPages = maxPages;
    }

    if (maxDepth !== undefined) {
      if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 20) {
        return res.status(400).json({ error: '"crawlOptions.maxDepth" must be an integer between 0 and 20' });
      }
      safeCrawlOptions.maxDepth = maxDepth;
    }

    if (maxParallelPages !== undefined) {
      if (!Number.isInteger(maxParallelPages) || maxParallelPages < 1 || maxParallelPages > _LIMIT_PARALLEL_PG) {
        return res.status(400).json({ error: `"crawlOptions.maxParallelPages" must be an integer between 1 and ${_LIMIT_PARALLEL_PG}` });
      }
      safeCrawlOptions.maxParallelPages = maxParallelPages;
    }

    if (maxParallelPreflightChecks !== undefined) {
      if (!Number.isInteger(maxParallelPreflightChecks) || maxParallelPreflightChecks < 1 || maxParallelPreflightChecks > _LIMIT_PREFLIGHT) {
        return res.status(400).json({ error: `"crawlOptions.maxParallelPreflightChecks" must be an integer between 1 and ${_LIMIT_PREFLIGHT}` });
      }
      safeCrawlOptions.maxParallelPreflightChecks = maxParallelPreflightChecks;
    }

    if (requestDelayMs !== undefined) {
      if (!Number.isInteger(requestDelayMs) || requestDelayMs < 0 || requestDelayMs > 60_000) {
        return res.status(400).json({ error: '"crawlOptions.requestDelayMs" must be an integer between 0 and 60000' });
      }
      safeCrawlOptions.requestDelayMs = requestDelayMs;
    }

    if (blockResources !== undefined) {
      if (typeof blockResources !== 'boolean') {
        return res.status(400).json({ error: '"crawlOptions.blockResources" must be a boolean' });
      }
      safeCrawlOptions.blockResources = blockResources;
    }

    if (respectRobotsTxt !== undefined) {
      if (typeof respectRobotsTxt !== 'boolean') {
        return res.status(400).json({ error: '"crawlOptions.respectRobotsTxt" must be a boolean' });
      }
      safeCrawlOptions.respectRobotsTxt = respectRobotsTxt;
    }
  }

  // ── Run crawl ────────────────────────────────────────────────────────────────
  const jobId = generateJobId();

  console.log('\n[crawl-route] ──────────────────────────────────');
  console.log(`[crawl-route] JOB        : ${jobId}`);
  console.log(`[crawl-route] originalUrl: ${originalUrl}`);
  if (safeRequestUrl) console.log(`[crawl-route] requestUrl : ${safeRequestUrl}`);
  console.log(`[crawl-route] maxPages   : ${safeCrawlOptions.maxPages ?? 20}`);
  console.log(`[crawl-route] maxDepth   : ${safeCrawlOptions.maxDepth ?? 5}`);
  console.log(`[crawl-route] parallelPg : ${safeCrawlOptions.maxParallelPages ?? 3}`);
  console.log(`[crawl-route] preflight  : ${safeCrawlOptions.maxParallelPreflightChecks ?? 8}`);
  console.log(`[crawl-route] delayMs    : ${safeCrawlOptions.requestDelayMs ?? 750}`);
  console.log(`[crawl-route] blockRes   : ${safeCrawlOptions.blockResources ?? false}`);
  console.log(`[crawl-route] robots.txt : ${safeCrawlOptions.respectRobotsTxt ?? true}`);
  console.log(`[crawl-route] auth       : ${safeCredentials ? 'credentials provided' : 'none'}`);
  if (safeAuthHints) console.log('[crawl-route] authHints  : provided');
  console.log('[crawl-route] ──────────────────────────────────');

  try {
    const crawlResult = await runCrawl({
      jobId,
      originalUrl,
      requestUrl:    safeRequestUrl,
      crawlOptions:  safeCrawlOptions,
      credentials:   safeCredentials,
      authHints:     safeAuthHints,
    });

    const {
      crawlSummary, pages, durationMs, graphVisualization,
      preAuthRequired, preAuthAttempted, preAuthSucceeded, preAuthFailed,
      preAuthReason, authenticatedSessionEstablished, crawlStartedAfterAuth,
    } = crawlResult.finalReport;
    const artifacts = await tryBuildLocalArtifactIndex(jobId);

    return res.json({
      jobId,
      status:             'done',
      outputPath:         crawlResult.outputPath,
      artifacts,
      stopReason:         crawlResult.finalReport.stopReason,
      crawlSummary,
      pageCount:          pages.length,
      manualVerificationRequired: crawlSummary?.totalManualVerificationRequired ?? 0,
      durationMs:         durationMs ?? null,
      graphVisualization: graphVisualization ?? null,
      preAuth: {
        required:                    preAuthRequired,
        attempted:                   preAuthAttempted,
        succeeded:                   preAuthSucceeded,
        failed:                      preAuthFailed,
        reason:                      preAuthReason,
        authenticatedSessionEstablished,
        crawlStartedAfterAuth,
      },
    });

  } catch (err) {
    console.error(`[crawl-route] job ${jobId} failed:`, err.message);
    return res.status(500).json({ error: err.message, jobId });
  }
});

async function tryBuildLocalArtifactIndex(jobId) {
  try {
    return await buildLocalArtifactIndex(jobId);
  } catch (error) {
    console.warn(`[crawl-route] local artifact index unavailable for ${jobId}: ${error.message}`);
    return null;
  }
}

export default router;
