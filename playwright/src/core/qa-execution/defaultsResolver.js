/**
 * Merge suite-level defaults with per-scenario overrides.
 *
 * Keys from scenario.defaults (or a scenarioOverrides map keyed by scenarioId)
 * take priority over suite.defaults. Both are optional.
 *
 * @param {object} suite
 * @param {object} [scenarioOverrides]  – additional runtime overrides (e.g. from API call)
 * @returns {object}  merged defaults object
 */
export function resolveDefaults(suite, scenarioOverrides = {}) {
  const suiteDefaults = suite?.defaults ?? {};
  // Support both flat (suite.defaults.X) and nested (suite.defaults.executionPolicy.X) structures
  const policy = suiteDefaults.executionPolicy ?? suiteDefaults;
  const safetyD = suiteDefaults.safety ?? policy.safety ?? {};
  // baseURL lives in suite.environment.baseURL (QA_senario.json structure)
  const envBaseURL = suite?.environment?.baseURL ?? suite?.baseURL ?? "";

  // ── M3: runType 기반 프로파일 ─────────────────────────────────────────
  // suite.runType (smoke|regression|full|e2e) 가 선언되면 해당 프로파일의
  // executionPolicy 기본값을 먼저 깔고, 그 위에 suite.defaults 와
  // scenarioOverrides 가 덮어쓰는 우선순위를 적용한다.
  const runType = scenarioOverrides.runType ?? suite?.runType ?? null;
  const profile = RUN_TYPE_PROFILES[runType] ?? {};
  const artifactSize = resolveSize(
    scenarioOverrides.artifactSize ??
    scenarioOverrides.artifactResolution ??
    policy.artifactSize ??
    policy.artifactResolution ??
    suiteDefaults.reporting?.artifactSize ??
    suiteDefaults.reporting?.artifactResolution ??
    suiteDefaults.artifactSize ??
    suiteDefaults.artifactResolution ??
    {
      width: parseInt(process.env.QA_ARTIFACT_WIDTH || "1280", 10),
      height: parseInt(process.env.QA_ARTIFACT_HEIGHT || "720", 10),
    },
  );

  return {
    runType: runType,
    executionProfile: normalizeExecutionProfile(
      scenarioOverrides.executionProfile ??
      policy.executionProfile ??
      suiteDefaults.executionProfile ??
      process.env.QA_EXECUTION_PROFILE,
    ),
    timeoutMs:
      scenarioOverrides.timeoutMs ??
      policy.timeoutMs ??
      profile.timeoutMs ??
      10000,
    retryCount:
      scenarioOverrides.retryCount ??
      policy.maxStepRetries ??
      policy.retryCount ??
      profile.retryCount ??
      0,
    stopOnFailure:
      scenarioOverrides.stopOnFailure ??
      policy.stopOnFailure ??
      profile.stopOnFailure ??
      false,
    headless: scenarioOverrides.headless ?? suiteDefaults.headless ?? true,
    viewport: scenarioOverrides.viewport ??
      suite?.environment?.viewport ??
      suiteDefaults.viewport ?? { width: 1280, height: 800 },
    artifactSize,
    locale:
      scenarioOverrides.locale ??
      suite?.environment?.locale ??
      suiteDefaults.locale ??
      "ko-KR",
    timezone:
      scenarioOverrides.timezone ??
      suite?.environment?.timezoneId ??
      suiteDefaults.timezone ??
      "Asia/Seoul",
    captureOnFailure:
      scenarioOverrides.captureOnFailure ??
      policy.captureOnFailure ??
      suiteDefaults.captureOnFailure ??
      true,
    captureOnSuccess: true,
    screenshotRetryCount:
      scenarioOverrides.screenshotRetryCount ??
      policy.screenshotRetryCount ??
      suiteDefaults.screenshotRetryCount ??
      parseInt(process.env.QA_SCREENSHOT_RETRY_COUNT || "0", 10),
    screenshotRetryDelayMs:
      scenarioOverrides.screenshotRetryDelayMs ??
      policy.screenshotRetryDelayMs ??
      suiteDefaults.screenshotRetryDelayMs ??
      parseInt(process.env.QA_SCREENSHOT_RETRY_DELAY_MS || "250", 10),
    screenshotSlowMs:
      scenarioOverrides.screenshotSlowMs ??
      policy.screenshotSlowMs ??
      suiteDefaults.screenshotSlowMs ??
      parseInt(process.env.QA_SCREENSHOT_SLOW_MS || "1500", 10),
    stepFocusOverlay:
      scenarioOverrides.stepFocusOverlay ??
      policy.stepFocusOverlay ??
      suiteDefaults.stepFocusOverlay ??
      process.env.QA_STEP_FOCUS_OVERLAY === "true",
    stepScreenshotOverlay:
      scenarioOverrides.stepScreenshotOverlay ??
      policy.stepScreenshotOverlay ??
      suiteDefaults.stepScreenshotOverlay ??
      process.env.QA_STEP_SCREENSHOT_OVERLAY !== "false",
    clickPostNavSettleMs:
      scenarioOverrides.clickPostNavSettleMs ??
      policy.clickPostNavSettleMs ??
      suiteDefaults.clickPostNavSettleMs ??
      parseInt(process.env.QA_CLICK_POST_NAV_SETTLE_MS || "700", 10),
    pageReadyNoIntroMaxWaitMs:
      scenarioOverrides.pageReadyNoIntroMaxWaitMs ??
      policy.pageReadyNoIntroMaxWaitMs ??
      suiteDefaults.pageReadyNoIntroMaxWaitMs ??
      parseInt(process.env.QA_PAGE_READY_NO_INTRO_MAX_WAIT_MS || "2500", 10),
    saveVideoOnFailure:
      scenarioOverrides.saveVideoOnFailure ??
      suiteDefaults.reporting?.saveVideoOnFailure ??
      false,
    saveTrace:
      scenarioOverrides.saveTrace ??
      suiteDefaults.reporting?.saveTrace ??
      false,
    safety: {
      allowExternalNavigation:
        scenarioOverrides.safety?.allowExternalNavigation ??
        safetyD.allowExternalNavigation ??
        false,
      stopOnAutomationChallenge:
        scenarioOverrides.safety?.stopOnAutomationChallenge ??
        safetyD.stopOnAutomationChallenge ??
        process.env.QA_STOP_ON_AUTOMATION_CHALLENGE !== "false",
    },
    baseURL: scenarioOverrides.baseURL ?? suiteDefaults.baseURL ?? envBaseURL,
    // Max scenarios executed concurrently (suite-level only — per-scenario
    // overrides are ignored for this knob since it is a suite-wide budget).
    maxParallelScenarios:
      scenarioOverrides.maxParallelScenarios ??
      policy.maxParallelScenarios ??
      suiteDefaults.maxParallelScenarios ??
      profile.maxParallelScenarios ??
      parseInt(process.env.QA_MAX_PARALLEL_SCENARIOS || "1", 10),
  };
}

// ── M3: runType 프로파일 정의 ──────────────────────────────────────────────
//
// suite.runType 값별 executionPolicy 기본값.
// 명시적으로 suite.defaults / scenarioOverrides 가 주어지면 그것이 우선이다.
//
//   smoke      — 핵심 흐름만 빠르게: 병렬 4, 첫 실패 즉시 중단, 짧은 timeout
//   regression — 변경 영향 범위만: 병렬 2, 실패해도 계속, 1회 재시도
//   full       — 전체 실행: 병렬 2, 실패해도 계속, 2회 재시도
//   e2e        — 한 흐름 끊지 않고 이어서: 직렬 1, 첫 실패 즉시 중단, 긴 timeout
//
// maxParallelScenarios 는 배포 환경 스펙에 따라 환경변수로 조정합니다.
//   QA_PARALLEL_SMOKE       (기본 4)
//   QA_PARALLEL_REGRESSION  (기본 2)
//   QA_PARALLEL_FULL        (기본 2)
function resolveSize(value) {
  const width = Number(value?.width);
  const height = Number(value?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 1280, height: 720 };
  }
  return {
    width: Math.floor(width),
    height: Math.floor(height),
  };
}

function normalizeExecutionProfile(value) {
  const normalized = String(value ?? "fast").trim().toLowerCase();
  return normalized === "deep" ? "deep" : "fast";
}

const _QA_PARALLEL_SMOKE = parseInt(process.env.QA_PARALLEL_SMOKE || "4", 10);
const _QA_PARALLEL_REGRESSION = parseInt(
  process.env.QA_PARALLEL_REGRESSION || "2",
  10,
);
const _QA_PARALLEL_FULL = parseInt(process.env.QA_PARALLEL_FULL || "2", 10);

const RUN_TYPE_PROFILES = {
  smoke: {
    timeoutMs: 8_000,
    retryCount: 0,
    stopOnFailure: true,
    maxParallelScenarios: _QA_PARALLEL_SMOKE,
  },
  regression: {
    timeoutMs: 10_000,
    retryCount: 1,
    stopOnFailure: false,
    maxParallelScenarios: _QA_PARALLEL_REGRESSION,
  },
  full: {
    timeoutMs: 12_000,
    retryCount: 2,
    stopOnFailure: false,
    maxParallelScenarios: _QA_PARALLEL_FULL,
  },
  e2e: {
    timeoutMs: 20_000,
    retryCount: 0,
    stopOnFailure: true,
    maxParallelScenarios: 1,
  },
};

// ── M3: scenario 선택(selection) 헬퍼 ──────────────────────────────────────
//
// suite.selection = { tags?: string[], scenarioIds?: string[], runType?: string }
// 명시적 scenarioIds 가 우선, 그 다음 tags, 그 다음 runType-based 기본 (smoke 는
// scenario.tags 에 'smoke' 가 있는 것만, regression 는 'regression' 등) 적용.
export function applySelection(scenarios, selection = {}, runType = null) {
  if (!Array.isArray(scenarios) || scenarios.length === 0) return [];
  if (
    Array.isArray(selection.scenarioIds) &&
    selection.scenarioIds.length > 0
  ) {
    const set = new Set(selection.scenarioIds);
    return scenarios.filter((s) => set.has(s.scenarioId));
  }
  if (Array.isArray(selection.tags) && selection.tags.length > 0) {
    const wanted = new Set(selection.tags);
    return scenarios.filter(
      (s) => Array.isArray(s.tags) && s.tags.some((t) => wanted.has(t)),
    );
  }
  if (runType && runType !== "full") {
    // runType 자체를 tag 로 사용 (smoke/regression/e2e)
    return scenarios.filter(
      (s) => Array.isArray(s.tags) && s.tags.includes(runType),
    );
  }
  return scenarios;
}
