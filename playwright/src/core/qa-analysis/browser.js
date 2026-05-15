/**
 * core/browser.js
 *
 * Manages Playwright browser lifecycle.
 * Always create a fresh BrowserContext per analysis task to ensure
 * isolated state (cookies, localStorage, DOM).
 *
 * Chromium lookup order:
 *   1. Playwright-managed Chromium binary (installed via `npm run install:browsers`)
 *   2. System Google Chrome at the standard Windows path (auto-fallback)
 *   3. CHROME_PATH environment variable
 */

import { chromium } from 'playwright';
import { existsSync } from 'fs';

const SYSTEM_CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

function resolveExecutablePath() {
  // Explicit overrides via env var (CHROME_PATH preferred, then Playwright's own)
  const envPath = process.env.CHROME_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envPath && existsSync(envPath)) {
    return envPath;
  }
  // Auto-detect system Chrome on Windows
  for (const p of SYSTEM_CHROME_PATHS) {
    if (existsSync(p)) return p;
  }
  // Let Playwright find its own managed binary (may throw if not installed)
  return undefined;
}

/** Launch a headless Chromium browser */
export async function launchBrowser() {
  const executablePath = resolveExecutablePath();
  if (executablePath) {
    console.log(`[browser] using executable: ${executablePath}`);
  }
  return chromium.launch({
    headless: true,
    executablePath,
    args: [
      // --- Sandbox (required for containerized/root environments) ---
      '--no-sandbox',
      '--disable-setuid-sandbox',

      // --- GPU: explicitly disable to avoid init overhead/crash loops on CPU-only hosts ---
      '--disable-gpu',
      '--disable-gpu-sandbox',

      // --- Shared memory: Fargate /dev/shm defaults to 64 MB; writing to /tmp instead ---
      '--disable-dev-shm-usage',

      // --- Background work: reduce CPU steal from non-analysis tasks ---
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-breakpad',            // no crash-dump subprocess
      '--disable-client-side-phishing-detection',

      // --- Startup: skip one-time wizard overhead ---
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-default-apps',
      '--disable-component-update',
      '--disable-sync',

      // --- Rendering: consistent sRGB avoids ICC-profile negotiation cost ---
      '--force-color-profile=srgb',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',

      // --- Font rendering: no hinting needed in headless screenshots ---
      '--font-render-hinting=none',
    ],
  });
}

/**
 * Create a fresh BrowserContext with a 1920×1080 (FHD) viewport.
 * Use one context per page/task so state never bleeds across analyses.
 *
 * @param {import('playwright').Browser} browser
 * @param {{ storageState?: string, blockResources?: boolean }} [opts]  - Optional Playwright context options.
 *   storageState: path to a saved storageState file (cookies + localStorage) for
 *   authenticated sessions.  When omitted the context starts with a clean slate.
 *   blockResources: when true, aborts heavy non-structural resources for faster
 *   non-visual crawls. Defaults to BLOCK_ANALYSIS_RESOURCES=true.
 */
export async function createFreshContext(browser, opts = {}) {
  const contextOpts = {
    viewport: { width: 1920, height: 1080 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    ignoreHTTPSErrors: true,
  };
  if (opts.storageState) {
    contextOpts.storageState = opts.storageState;
  }
  const context = await browser.newContext(contextOpts);

  const blockResources = opts.blockResources ?? process.env.BLOCK_ANALYSIS_RESOURCES === 'true';
  if (blockResources) {
    try {
      await context.route('**/*', (route) => {
        const type = route.request().resourceType();
        if (['image', 'font', 'media'].includes(type)) return route.abort();
        return typeof route.fallback === 'function' ? route.fallback() : route.continue();
      });
    } catch (err) {
      console.log('[browser] warning: failed to install resource-block route', err.message || err);
    }
  }

  // Block common cookie-consent CDN requests that inject blocking modals.
  // This prevents 3rd-party cookie libraries from interfering with analysis.
  try {
    // Match both http/https hostnames via glob
    await context.route('**/cdn.cookielaw.org/consent/**', (route) => route.abort());
  } catch (err) {
    // non-fatal: routing may fail in older Playwright versions; proceed anyway
    console.log('[browser] warning: failed to install cookie-consent route', err.message || err);
  }

  return context;
}

/**
 * Navigate a page to the given URL.
 *
 * Wait strategy:
 *   1. `load`       — primary gate: HTML + subresources loaded (reliable on all sites)
 *   2. `networkidle`— best-effort: silently skipped if heavy pages keep polling
 *   3. DOM stability sampling — bounded conditional wait for deferred renders
 *
 * Heavy portals (e.g. naver.com) never reach networkidle because of persistent
 * ad/analytics requests, so using networkidle as the primary gate causes a
 * 30-second timeout.  Using `load` as the primary avoids this.
 */
const TRANSIENT_NAVIGATION_ERROR_RE = /net::ERR_(CERT_VERIFIER_CHANGED|NETWORK_CHANGED|CONNECTION_RESET|CONNECTION_CLOSED|TIMED_OUT)/i;

export async function navigateTo(page, url, { maxAttempts = 3, baseDelayMs = 500 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
      await waitForPageSettled(page, { networkIdleTimeoutMs: 8_000, stabilityTimeoutMs: 2_000 });
      return;
    } catch (err) {
      lastError = err;
      const retryable = TRANSIENT_NAVIGATION_ERROR_RE.test(String(err?.message ?? err));
      if (!retryable || attempt >= maxAttempts) throw err;

      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      console.log(`[browser] navigation retry ${attempt}/${maxAttempts} for ${url}: ${String(err.message).split('\n')[0]}; retrying in ${delayMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError;
}

/**
 * Bounded conditional settle wait used instead of fixed sleeps.
 * It samples cheap DOM metrics until they stop changing, but treats evaluate
 * failures as non-fatal so problematic pages can still continue to analysis.
 *
 * @param {import('playwright').Page} page
 * @param {{ networkIdleTimeoutMs?: number, stabilityTimeoutMs?: number, sampleIntervalMs?: number }} [opts]
 */
export async function waitForPageSettled(page, opts = {}) {
  const networkIdleTimeoutMs = Math.max(0, Number(opts.networkIdleTimeoutMs) || 0);
  const stabilityTimeoutMs = Math.max(0, Number(opts.stabilityTimeoutMs) || 0);
  const sampleIntervalMs = Math.max(100, Number(opts.sampleIntervalMs) || 250);

  if (networkIdleTimeoutMs > 0) {
    await page.waitForLoadState('networkidle', { timeout: networkIdleTimeoutMs }).catch(() => {});
  }
  if (stabilityTimeoutMs <= 0) return;

  const deadline = Date.now() + stabilityTimeoutMs;
  let previous = null;
  let stableSamples = 0;

  while (Date.now() < deadline) {
    const sample = await sampleDomState(page).catch(() => null);
    if (!sample) return;

    if (previous &&
      Math.abs(sample.height - previous.height) < 30 &&
      Math.abs(sample.count - previous.count) < 5 &&
      sample.url === previous.url) {
      stableSamples++;
      if (stableSamples >= 2) return;
    } else {
      stableSamples = 0;
    }

    previous = sample;
    await page.waitForTimeout(Math.min(sampleIntervalMs, Math.max(0, deadline - Date.now()))).catch(() => {});
  }
}

async function sampleDomState(page) {
  return page.evaluate(() => ({
    url:    location.href,
    height: document.documentElement?.scrollHeight ?? document.body?.scrollHeight ?? 0,
    count:  document.body ? document.body.querySelectorAll('*').length : 0,
  }));
}
