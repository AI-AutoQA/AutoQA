const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_EXPECT_TIMEOUT_MS = 5000;

export function buildSuiteFromActionSequence(actionSequence, options = {}) {
  const conversionWarnings = [];
  const conversionErrors = [];
  const actions = Array.isArray(actionSequence?.actions) ? actionSequence.actions : [];
  const baseURL = resolveBaseURL(actionSequence, options.analysisReport, options.baseURL);
  const suiteId = sanitizeId(options.suiteId ?? `codegen-suite-${actionSequence?.sequenceId ?? Date.now()}`);
  const scenarioId = sanitizeId(options.scenarioId ?? `codegen-scenario-${actionSequence?.sequenceId ?? '001'}`);
  const navigationActionIds = inferNavigationActionIds(actions, baseURL);

  const converted = actions.map(action => convertAction(action, { baseURL, conversionWarnings, conversionErrors, navigationActionIds }));
  const preconditions = [];
  const steps = [];

  for (const item of converted) {
    if (!item.step) continue;
    if (item.action?.mappedStepType === 'goto' && steps.length === 0 && preconditions.length === 0) {
      preconditions.push(item.step);
    } else {
      steps.push(item.step);
    }
  }

  const suite = {
    suiteId,
    title: options.title ?? 'Codegen QA Candidate Suite',
    description: 'Generated from a human-recorded Playwright Codegen action sequence. Review before marking as A-grade.',
    analysisContext: buildAnalysisContext(options.analysisReport),
    environment: {
      baseURL,
      locale: options.locale ?? 'ko-KR',
      viewport: options.viewport ?? { width: 1920, height: 1080 },
    },
    defaults: {
      executionPolicy: {
        stopOnFailure: false,
        maxStepRetries: 1,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        expectTimeoutMs: DEFAULT_EXPECT_TIMEOUT_MS,
        captureOnFailure: true,
        captureOnSuccess: false,
      },
      safety: {
        allowExternalNavigation: true,
        allowFileUpload: false,
        allowDestructiveAction: false,
        allowSensitiveAuthAction: false,
      },
    },
    scenarios: [
      {
        scenarioId,
        title: options.scenarioTitle ?? 'Codegen reviewed flow',
        description: 'Review targetRef matches, assertions, and expected signals before execution.',
        category: 'e2e',
        priority: 'P2',
        tags: ['@codegen', '@candidate'],
        data: {},
        preconditions,
        steps,
      },
    ],
  };

  const unresolvedActionIds = actions
    .filter(action => action.selector && !action.targetRef?.nodeId)
    .map(action => action.actionId);

  return {
    suite,
    conversionReport: {
      schemaVersion: '1.0',
      artifactType: 'codegen-suite-conversion-report',
      actionCount: actions.length,
      convertedStepCount: preconditions.length + steps.length,
      preconditionCount: preconditions.length,
      stepCount: steps.length,
      unresolvedActionIds,
      unresolvedSelectorCount: unresolvedActionIds.length,
      warnings: conversionWarnings,
      errors: conversionErrors,
    },
  };
}

function convertAction(action, ctx) {
  const base = {
    stepId: `cg-${String((action.order ?? 0) + 1).padStart(3, '0')}`,
    timeoutMs: action.mappedStepType === 'expect' ? DEFAULT_EXPECT_TIMEOUT_MS : DEFAULT_TIMEOUT_MS,
    name: `${action.api ?? action.mappedStepType} step`,
  };

  switch (action.mappedStepType) {
    case 'goto':
      return {
        action,
        step: {
          ...base,
          type: 'goto',
          url: normalizeGotoUrl(action.url, ctx.baseURL),
          waitUntil: 'domcontentloaded',
        },
      };
    case 'click':
    case 'check':
    case 'uncheck':
      return { action, step: withTargetAndFallback({ ...base, type: action.mappedStepType }, action, ctx) };
    case 'fill':
    case 'select':
      return {
        action,
        step: withTargetAndFallback({
          ...base,
          type: action.mappedStepType,
          input: { value: action.input?.value ?? '' },
        }, action, ctx),
      };
    case 'press': {
      const step = {
        ...base,
        type: 'press',
        key: String(action.input?.value ?? ''),
      };
      return { action, step: action.selector ? withTargetAndFallback(step, action, ctx) : step };
    }
    case 'expect':
      return { action, step: buildExpectStep(base, action, ctx) };
    default:
      ctx.conversionWarnings.push(`Unsupported mappedStepType "${action.mappedStepType}" for ${action.actionId}`);
      return { action, step: null };
  }
}

function buildExpectStep(base, action, ctx) {
  const assertion = compactObject({
    matcher: action.assertion?.matcher,
    value: action.assertion?.value,
    attribute: action.assertion?.attribute,
  });

  const step = {
    ...base,
    type: 'expect',
    assertion,
  };

  if (!action.selector) return step;

  const target = buildTargetResolution(action, ctx);
  step.assertion = {
    ...assertion,
    targetRef: target.targetRef,
    resolution: target.resolution,
  };
  return step;
}

function withTargetAndFallback(step, action, ctx) {
  const target = buildTargetResolution(action, ctx);
  const nextStep = compactObject({
    ...step,
    targetRef: target.targetRef,
    resolution: target.resolution,
  });
  if (step.type === 'click' && ctx.navigationActionIds?.has(action.actionId)) {
    nextStep.expectedSignals = mergeExpectedSignals(action.expectedSignals, [
      { type: 'urlChangedOptional', required: false, timeoutMs: DEFAULT_EXPECT_TIMEOUT_MS },
    ]);
  }
  return nextStep;
}

function mergeExpectedSignals(...groups) {
  const merged = [];
  const seen = new Set();
  for (const group of groups) {
    const signals = Array.isArray(group) ? group : [];
    for (const signal of signals) {
      if (!signal?.type || seen.has(signal.type)) continue;
      seen.add(signal.type);
      merged.push(signal);
    }
  }
  return merged;
}

function buildTargetResolution(action, ctx) {
  const matchedNodeId = action.targetRef?.nodeId ?? null;
  const nodeId = matchedNodeId ?? `codegen:${action.actionId}`;
  if (!matchedNodeId) {
    ctx.conversionWarnings.push(`${action.actionId} has no analysis targetRef; locatorFallback is required for execution.`);
  }

  const fallback = buildLocatorFallback(action.selector);
  if (!fallback.length) {
    ctx.conversionErrors.push(`${action.actionId} has no usable locator fallback.`);
  }

  return {
    targetRef: { nodeId },
    resolution: compactObject({
      preferred: matchedNodeId ? 'analysisRef' : 'locatorFallback',
      strict: false,
      locatorFallback: fallback.length === 1 ? fallback[0] : fallback,
    }),
  };
}

function buildLocatorFallback(selector) {
  if (!selector) return [];
  const candidates = [];
  const addSpec = (spec) => {
    if (!spec?.strategy) return;
    const value = spec.value ?? spec.role ?? spec.name;
    if (typeof value !== 'string' || value.trim() === '') return;
    const key = `${spec.strategy}\0${spec.value ?? ''}\0${spec.role ?? ''}\0${spec.name ?? ''}`;
    if (candidates.some(item => `${item.strategy}\0${item.value ?? ''}\0${item.role ?? ''}\0${item.name ?? ''}` === key)) return;
    candidates.push(spec);
  };
  const add = (strategy, value) => {
    addSpec({ strategy, value });
  };

  if (selector.strategy === 'role') {
    addSpec({ strategy: 'role', value: selector.role ?? selector.value, role: selector.role ?? selector.value, name: selector.name });
    add('text', selector.name);
  } else {
    add(selector.strategy, selector.value);
  }

  for (const part of selector.locatorChain ?? []) {
    const firstArg = part.args?.[0];
    const secondArg = part.args?.[1];
    if (part.method === 'getByRole') {
      addSpec({
        strategy: 'role',
        value: String(firstArg ?? ''),
        role: String(firstArg ?? ''),
        name: typeof secondArg?.name === 'string' ? secondArg.name : undefined,
      });
      if (typeof secondArg?.name === 'string') add('text', secondArg.name);
    } else if (part.method === 'getByLabel') add('label', String(firstArg ?? ''));
    else if (part.method === 'getByPlaceholder') add('placeholder', String(firstArg ?? ''));
    else if (part.method === 'getByText') add('text', String(firstArg ?? ''));
    else if (part.method === 'getByTestId') add('testId', String(firstArg ?? ''));
    else if (part.method === 'locator' || part.method === 'pageSelector') add('css', String(firstArg ?? ''));
  }

  return candidates;
}

function inferNavigationActionIds(actions, baseURL) {
  const ids = new Set();
  for (let index = 0; index < actions.length; index++) {
    const action = actions[index];
    if (action?.mappedStepType !== 'click') continue;
    if (isLikelyNavigationClick(action)) {
      ids.add(action.actionId);
      continue;
    }

    const currentPath = actionPagePath(action, baseURL);
    const nextPath = findNextKnownActionPath(actions, index + 1, baseURL);
    if (currentPath && nextPath && currentPath !== nextPath) {
      ids.add(action.actionId);
    }
  }
  return ids;
}

function findNextKnownActionPath(actions, startIndex, baseURL) {
  for (let index = startIndex; index < actions.length; index++) {
    const nextPath = actionPagePath(actions[index], baseURL);
    if (nextPath) return nextPath;
  }
  return null;
}

function actionPagePath(action, baseURL) {
  const pageUrl = action?.targetRef?.rawRef?.pageUrl ?? (action?.mappedStepType === 'goto' ? action.url : null);
  return normalizeUrlPath(pageUrl, baseURL);
}

function isLikelyNavigationClick(action) {
  const text = [
    action?.selector?.name,
    action?.selector?.value,
    action?.selector?.raw,
  ].filter(Boolean).join(' ');
  return /로그인|이미\s*계정|회원가입|계정\s*생성|시작하기|sign\s*in|log\s*in|login|sign\s*up|continue|next/i.test(text);
}

function resolveBaseURL(actionSequence, analysisReport, explicitBaseURL) {
  const candidate = explicitBaseURL
    ?? actionSequence?.source?.baseURL
    ?? analysisReport?.site?.rootUrl
    ?? analysisReport?.page?.rootUrl
    ?? originOf(analysisReport?.page?.url)
    ?? originOf((actionSequence?.actions ?? []).find(action => action.mappedStepType === 'goto')?.url)
    ?? '';
  return candidate || '';
}

function buildAnalysisContext(analysisReport) {
  if (!analysisReport) return undefined;
  return compactObject({
    analysisJobId: analysisReport.jobId ?? analysisReport.metadata?.jobId ?? null,
    siteName: analysisReport.site?.name ?? analysisReport.page?.title ?? null,
    rootHost: hostOf(analysisReport.site?.rootUrl ?? analysisReport.page?.rootUrl ?? analysisReport.page?.url),
  });
}

function normalizeGotoUrl(value, baseURL) {
  if (!value) return '/';
  if (!baseURL) return value;
  try {
    const url = new URL(value, baseURL);
    const base = new URL(baseURL);
    if (url.origin === base.origin) return `${url.pathname}${url.search}${url.hash}` || '/';
  } catch {
    return value;
  }
  return value;
}

function originOf(value) {
  try { return value ? new URL(value).origin : null; } catch { return null; }
}

function hostOf(value) {
  try { return value ? new URL(value).host : null; } catch { return null; }
}

function sanitizeId(value) {
  return String(value).replace(/[^a-zA-Z0-9:_-]/g, '-').replace(/-+/g, '-');
}

function compactObject(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined && value !== null));
}

function normalizeUrlPath(value, baseURL) {
  if (!value) return null;
  try {
    const url = new URL(value, baseURL || 'http://autoqa.local');
    return url.pathname.replace(/\/+$/, '') || '/';
  } catch {
    return null;
  }
}
