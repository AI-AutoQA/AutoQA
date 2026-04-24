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

  if (opts.videoDir) {
    contextOptions.recordVideo = {
      dir:  opts.videoDir,
      size: defaults.viewport ?? { width: 1280, height: 800 },
    };
  }

  const context = await browser.newContext(contextOptions);

  if (opts.traceOutputPath) {
    await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
  }

  const page = await context.newPage();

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

  return { context, page, closeContext };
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
