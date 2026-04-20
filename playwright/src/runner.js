'use strict';

require('dotenv').config();

const { chromium } = require('playwright');
const redis = require('./redisClient');
const { saveReport } = require('./storage');
const axios = require('axios');

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:8080';

/**
 * SQS 메시지를 받아 Playwright 브라우저 분석을 실행한다.
 * @param {{ jobId: number, projectId: number, baseUrl: string, testType: string, scenarioPrompt?: string }} job
 */
async function runJob(job) {
  const { jobId, baseUrl, testType } = job;
  const channel = `autoqa:progress:${jobId}`;

  /** Redis Pub/Sub에 진행 로그를 발행한다. */
  async function log(message) {
    const entry = JSON.stringify({ timestamp: new Date().toISOString(), message });
    await redis.publish(channel, entry).catch((e) =>
      console.error('[Redis] publish error:', e.message)
    );
    console.log(`[JOB ${jobId}] ${message}`);
  }

  let browser = null;
  const startedAt = Date.now();

  try {
    await updateJobStatus(jobId, 'RUNNING');
    await log('AutoQA 분석을 시작합니다');

    // ── 1. 브라우저 실행 ─────────────────────────────────────────────────
    await log('브라우저를 여는 중...');
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();

    // ── 2. 대상 URL 탐색 ─────────────────────────────────────────────────
    await log(`대상 URL로 이동 중: ${baseUrl}`);
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});

    const currentUrl = page.url();
    const title      = await page.title();

    await log(`현재 URL: ${currentUrl}`);
    await log(`현재 타이틀: ${title}`);

    // ── 3. 페이지 분석 ───────────────────────────────────────────────────
    await log('페이지 구조 분석 중...');

    const linkCount   = await page.$$eval('a[href]', (els) => els.length);
    const buttonCount = await page.$$eval('button, [role="button"]', (els) => els.length);
    const inputCount  = await page.$$eval('input, textarea, select', (els) => els.length);

    await log(`발견된 링크: ${linkCount}개 / 버튼: ${buttonCount}개 / 입력 필드: ${inputCount}개`);

    // ── 4. 추가 URL 탐색 (smoke 이외의 유형에서만) ──────────────────────
    const visited = [];
    if (testType !== 'smoke' && linkCount > 0) {
      await log('추가 URL 탐색 중...');

      // 같은 호스트의 내부 링크만 최대 3개 탐색
      const origin = new URL(currentUrl).origin;
      const candidates = await page.$$eval(
        'a[href]',
        (els, org) =>
          els
            .map((el) => el.href)
            .filter((h) => h.startsWith(org) && !h.includes('#'))
            .filter((h, i, a) => a.indexOf(h) === i)
            .slice(0, 3),
        origin
      );

      for (const link of candidates) {
        try {
          await log(`  탐색: ${link}`);
          await page.goto(link, { waitUntil: 'domcontentloaded', timeout: 15_000 });
          const subUrl   = page.url();
          const subTitle = await page.title();
          await log(`  현재 URL: ${subUrl}`);
          await log(`  현재 타이틀: ${subTitle}`);
          visited.push({ url: subUrl, title: subTitle });
          await page.goBack({ timeout: 10_000 }).catch(() => {});
        } catch (e) {
          await log(`  탐색 실패: ${e.message}`);
        }
      }
    }

    await browser.close();
    browser = null;

    const durationMs = Date.now() - startedAt;

    // ── 5. 결과 저장 (플레이스홀더) ────────────────────────────────────
    const reportPath = await saveReport({ jobId, title, currentUrl, visited, durationMs });

    await saveResult({
      testJobId:   jobId,
      totalTests:  1 + visited.length,
      passedTests: 1 + visited.length,
      failedTests: 0,
      durationMs,
      reportUrl:   reportPath,
    });

    await updateJobStatus(jobId, 'PASSED', reportPath);
    await log(`분석 완료 (${(durationMs / 1000).toFixed(1)}s) → PASSED`);
  } catch (err) {
    if (browser) {
      await browser.close().catch(() => {});
    }
    const msg = err.message || String(err);
    await log(`오류 발생: ${msg}`).catch(() => {});
    console.error(`[RUNNER] Job ${jobId} error:`, err);
    await updateJobStatus(jobId, 'ERROR').catch(() => {});
  }
}

// ── 내부 헬퍼 ──────────────────────────────────────────────────────────────

async function updateJobStatus(jobId, status, reportPath) {
  const body = { status };
  if (reportPath) body.reportPath = reportPath;
  await axios.patch(`${BACKEND_URL}/api/v1/jobs/${jobId}/status`, body, { timeout: 10_000 });
}

async function saveResult(data) {
  await axios.post(`${BACKEND_URL}/api/v1/results`, data, { timeout: 10_000 });
}

module.exports = { runJob };


/**
 * SQS 메시지를 받아 Playwright 테스트를 실행합니다.
 * @param {object} job - { jobId, projectId, baseUrl, testType, scenarioPrompt }
 */
async function runJob(job) {
  const { jobId, baseUrl, testType, scenarioPrompt } = job;
  const channel = `autoqa:progress:${jobId}`;

  async function log(message) {
    const entry = JSON.stringify({ timestamp: new Date().toISOString(), message });
    await redis.publish(channel, entry);
  }

  await log(`[START] Job #${jobId} | type=${testType} | url=${baseUrl}`);

  // 1. 상태를 RUNNING으로 업데이트
  await updateJobStatus(jobId, 'RUNNING');

  let browser;
  const startTime = Date.now();

  try {
    // 2. AI 서버에서 테스트 스크립트 생성 (smoke는 기본 템플릿 사용)
    await log('[AI] Generating test script...');
    const script = await generateScript({ baseUrl, testType, scenarioPrompt });
    await log('[AI] Test script generated.');

    // 3. Playwright 실행
    await log('[PLAYWRIGHT] Launching browser...');
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();

    // 임시 디렉토리에 스크립트 저장
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `autoqa-${jobId}-`));
    const scriptPath = path.join(tmpDir, 'test.js');
    fs.writeFileSync(scriptPath, script, 'utf-8');

    await log('[PLAYWRIGHT] Running tests...');
    const result = await executeScript(page, script, log);
    await browser.close();
    browser = null;

    const durationMs = Date.now() - startTime;
    await log(`[PLAYWRIGHT] Done. passed=${result.passed} failed=${result.failed} duration=${durationMs}ms`);

    // 4. 리포트 업로드 (MinIO)
    const reportUrl = await uploadReport(jobId, tmpDir, log);

    // 5. 결과 저장 (백엔드 API)
    await saveResult({
      testJobId: jobId,
      totalTests: result.passed + result.failed,
      passedTests: result.passed,
      failedTests: result.failed,
      durationMs,
      reportUrl,
    });

    // 6. 잡 상태 완료 업데이트
    const finalStatus = result.failed === 0 ? 'PASSED' : 'FAILED';
    await updateJobStatus(jobId, finalStatus, reportUrl);
    await log(`[DONE] Job #${jobId} → ${finalStatus}`);

    // 임시 파일 정리
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (err) {
    if (browser) await browser.close();
    await log(`[ERROR] ${err.message}`);
    await updateJobStatus(jobId, 'ERROR');
  }
}

async function generateScript({ baseUrl, testType, scenarioPrompt }) {
  if (testType === 'custom' && scenarioPrompt) {
    try {
      const res = await axios.post(`${AI_SERVER_URL}/api/generate`, {
        base_url: baseUrl,
        scenario_prompt: scenarioPrompt,
      });
      return res.data.script;
    } catch (e) {
      console.warn('[AI] Generate failed, falling back to smoke script:', e.message);
    }
  }
  // 기본 smoke 스크립트
  return `
    // AutoQA auto-generated smoke test
    // baseUrl: ${baseUrl}
    const result = { passed: 0, failed: 0, errors: [] };
    try {
      await page.goto('${baseUrl}', { waitUntil: 'networkidle', timeout: 30000 });
      await page.waitForLoadState('domcontentloaded');
      result.passed++;
    } catch(e) {
      result.failed++;
      result.errors.push(e.message);
    }
  `;
}

async function executeScript(page, script, log) {
  const result = { passed: 0, failed: 0, errors: [] };
  // 스크립트를 안전하게 평가 (Function 사용)
  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('page', 'result', 'log', `
      return (async () => {
        ${script}
        return result;
      })();
    `);
    const r = await fn(page, result, log);
    return r || result;
  } catch (e) {
    result.failed++;
    result.errors.push(e.message);
    return result;
  }
}

async function uploadReport(jobId, tmpDir, log) {
  try {
    const screenshotPath = path.join(tmpDir, 'screenshot.png');
    // 스크린샷 파일이 없으면 빈 파일 생성
    if (!fs.existsSync(screenshotPath)) {
      fs.writeFileSync(screenshotPath, '');
    }
    const objectKey = `reports/${jobId}/screenshot.png`;
    const url = await uploadToMinio(screenshotPath, objectKey);
    await log(`[MINIO] Report uploaded: ${url}`);
    return url;
  } catch (e) {
    await log(`[MINIO] Upload failed: ${e.message}`);
    return null;
  }
}

async function updateJobStatus(jobId, status, reportPath) {
  const body = { status };
  if (reportPath) body.reportPath = reportPath;
  await axios.patch(`${BACKEND_URL}/api/v1/jobs/${jobId}/status`, body);
}

async function saveResult(data) {
  await axios.post(`${BACKEND_URL}/api/v1/results`, data);
}

module.exports = { runJob };
