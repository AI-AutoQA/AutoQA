import { chromium } from 'playwright';

/**
 * Resolve the Chromium binary to launch.
 * Honors CHROME_PATH / PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH so that the
 * Docker image (which installs system Chromium and skips the bundled
 * Playwright download) can run without modification.
 */
function resolveChromiumExecutable() {
  return (
    process.env.CHROME_PATH ||
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    undefined
  );
}

/**
 * Launch a bare browser instance (reused across scenarios).
 * @param {object} defaults
 * @returns {Promise<import('playwright').Browser>}
 */
export async function launchBrowser(defaults) {
  const executablePath = resolveChromiumExecutable();
  return chromium.launch({
    headless: defaults.headless ?? true,
    executablePath,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--use-gl=egl',
      '--enable-gpu-rasterization',
      '--enable-zero-copy',
      // Allow muted/unmuted videos to autoplay without user gesture.
      // Required for sites (e.g. kakaocorp) whose intro/loading state
      // transitions on <video> 'ended' — in headless Chromium muted
      // autoplay is silently blocked otherwise, freezing the intro.
      '--autoplay-policy=no-user-gesture-required',
      // Provide a fake media stream / output so codec init never blocks.
      '--use-fake-ui-for-media-stream',
      // Disable backgrounding throttles so timers / RAF still fire when
      // the headless tab is technically hidden.
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  });
}

/**
 * Create a new browser context + page for one scenario run.
 * Optionally sets up video recording into `videoDir`.
 *
 * @param {import('playwright').Browser} browser
 * @param {object} defaults
 * @param {object} [opts]
 * @param {string} [opts.videoDir]       – directory for recordVideo output
 * @param {string} [opts.traceOutputPath] – path for trace zip file
 * @returns {Promise<{ context, page, closeContext }>}
 */
export async function createScenarioContext(browser, defaults, opts = {}) {
  const contextOptions = {
    viewport:          defaults.viewport   ?? { width: 1280, height: 800 },
    locale:            defaults.locale     ?? 'ko-KR',
    timezoneId:        defaults.timezone   ?? 'Asia/Seoul',
    baseURL:           defaults.baseURL    || undefined,
    ignoreHTTPSErrors: true,
  };

  if (defaults.credentials) {
    contextOptions.httpCredentials = {
      username: defaults.credentials.username,
      password: defaults.credentials.password,
    };
  }

  if (defaults.storageStatePath) {
    contextOptions.storageState = defaults.storageStatePath;
  }

  if (opts.videoDir) {
    contextOptions.recordVideo = {
      dir:  opts.videoDir,
      size: defaults.artifactSize ?? { width: 1280, height: 720 },
    };
  }

  const context = await browser.newContext(contextOptions);

  if (opts.traceOutputPath) {
    await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
  }

  const page = await context.newPage();
  const telemetry = createPageTelemetry(page);

  // ── 브라우저 기본 dialog 자동 처리 ───────────────────────────────────────
  // alert / confirm / prompt / beforeunload 가 뜨면 페이지가 멈추므로
  // 자동으로 dismiss 한다. 시나리오에서 dialog 검증이 필요한 경우
  // step 단에서 'on dialog' 핸들러를 별도 등록하면 된다.
  page.on('dialog', async (dialog) => {
    try {
      console.log(`[dialog] ${dialog.type()} 자동 처리: ${dialog.message().slice(0, 80)}`);
      await dialog.dismiss();
    } catch { /* ignore */ }
  });

  async function closeContext() {
    let videoPath = null;
    try {
      if (opts.traceOutputPath) {
        await context.tracing.stop({ path: opts.traceOutputPath }).catch(() => {});
      }
      // Must get video path BEFORE closing the page/context
      const video = page.video?.();
      await context.close();   // this triggers video file save
      if (video) {
        videoPath = await video.path().catch(() => null);
      }
    } catch { /* ignore */ }
    return { videoPath };
  }

  return { context, page, closeContext, telemetry };
}

function createPageTelemetry(page) {
  const consoleErrors = [];
  const networkErrors = [];
  let sequence = 0;

  const push = (target, entry) => {
    sequence += 1;
    target.push({ index: sequence, ts: new Date().toISOString(), ...entry });
    if (target.length > 100) target.shift();
  };

  page.on('console', (message) => {
    const type = message.type();
    if (type !== 'error' && type !== 'warning') return;
    push(consoleErrors, {
      type,
      text: truncate(message.text(), 500),
      location: compactLocation(message.location()),
    });
  });

  page.on('pageerror', (error) => {
    push(consoleErrors, {
      type: 'pageerror',
      text: truncate(error?.message ?? String(error), 500),
    });
  });

  page.on('requestfailed', (request) => {
    push(networkErrors, {
      type: 'requestfailed',
      method: request.method(),
      url: truncate(request.url(), 500),
      errorText: truncate(request.failure()?.errorText ?? 'request failed', 240),
    });
  });

  page.on('response', (response) => {
    const status = response.status();
    if (status < 400) return;
    push(networkErrors, {
      type: 'http',
      method: response.request().method(),
      url: truncate(response.url(), 500),
      status,
      statusText: truncate(response.statusText(), 160),
    });
  });

  return {
    snapshot() {
      return sequence;
    },
    since(mark = 0, { limit = 5 } = {}) {
      return {
        consoleErrors: stripInternal(consoleErrors.filter((entry) => entry.index > mark).slice(-limit)),
        networkErrors: stripInternal(networkErrors.filter((entry) => entry.index > mark).slice(-limit)),
      };
    },
    summary({ limit = 10 } = {}) {
      return {
        consoleErrorCount: consoleErrors.length,
        networkErrorCount: networkErrors.length,
        recentConsoleErrors: stripInternal(consoleErrors.slice(-limit)),
        recentNetworkErrors: stripInternal(networkErrors.slice(-limit)),
      };
    },
  };
}

function stripInternal(entries) {
  return entries.map(({ index: _index, ...entry }) => entry);
}

function compactLocation(location) {
  if (!location) return null;
  return {
    url: truncate(location.url, 500),
    lineNumber: location.lineNumber ?? null,
    columnNumber: location.columnNumber ?? null,
  };
}

function truncate(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/**
 * Legacy convenience: launch browser + single context + page (no per-scenario video).
 * Kept for backwards compatibility with existing callers.
 */
export async function buildExecutionContext(defaults) {
  const browser = await launchBrowser(defaults);
  const { context, page, closeContext } = await createScenarioContext(browser, defaults);

  async function teardown() {
    await closeContext();
    await browser.close().catch(() => {});
  }

  return { browser, context, page, teardown };
}
