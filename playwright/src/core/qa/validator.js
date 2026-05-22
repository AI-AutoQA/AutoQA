/**
 * core/qa/validator.js
 *
 * Pre-execution validator for scenario suite JSON.
 *
 * Validates (per contract):
 *  - schema version compatibility
 *  - each scenario has required fields
 *  - each step type is supported
 *  - required fields are present for each step type
 *  - each matcher name is registered
 *  - each capture kind is registered
 *  - each expectedSignal type is registered
 *  - targetRef presence where required by step type
 *  - variable references are well-formed
 *  - timeout / retry values are positive numbers
 *  - safety flags are present in defaults
 *  - targetRef nodeIds match the active page when an analysis report is provided
 *
 * Returns:
 *  { valid: boolean, errors: string[], warnings: string[] }
 *
 * The executor must NOT proceed if valid === false.
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { getCapabilityDefinition, listCapabilities } from '../qa-execution/capabilities/registry.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = path.join(__dirname, '..', '..', '..', 'config');

function loadConfig(name) {
  try {
    return JSON.parse(readFileSync(path.join(CONFIG_DIR, name), 'utf8'));
  } catch {
    return null;
  }
}

const STEP_CONTRACT    = loadConfig('qa-step-contract.json');
const MATCHER_REGISTRY = loadConfig('qa-matcher-registry.json');
const SIGNAL_REGISTRY  = loadConfig('qa-signal-registry.json');
const CAPTURE_KINDS    = loadConfig('qa-capture-kinds.json');

const SUPPORTED_STEP_TYPES   = STEP_CONTRACT    ? Object.keys(STEP_CONTRACT.stepTypes)    : [];
const SUPPORTED_MATCHERS     = MATCHER_REGISTRY ? Object.keys(MATCHER_REGISTRY.matchers)  : [];
const SUPPORTED_SIGNALS      = SIGNAL_REGISTRY  ? Object.keys(SIGNAL_REGISTRY.signals)    : [];
const SUPPORTED_CAPTURE_KINDS = CAPTURE_KINDS   ? Object.keys(CAPTURE_KINDS.captureKinds) : [];
const MAX_TIMEOUT_MS = 120_000;
const MAX_WAIT_FOR_TIMEOUT_MS = 60_000;
const UNKNOWN_ACTIVE_PATH = '__unknown_after_url_changed__';

// Variable reference pattern: ${anything}
const VAR_REF_RE = /\$\{[^}]+\}/g;
// Valid namespace prefixes
const VALID_NAMESPACES = ['data.', 'credential.', 'captured.', 'runtime.'];

/**
 * Validate a complete scenario suite JSON object.
 *
 * @param {object} suite
 * @param {{ analysisReport?: object }} [options]
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }}
 */
export function validateSuite(suite, options = {}) {
  const errors   = [];
  const warnings = [];
  const analysisElementMap = buildAnalysisElementMap(options.analysisReport);

  // ── Suite-level required fields ─────────────────────────────────────────────
  if (!suite?.suiteId)   errors.push('[suite] Missing required field: suiteId');
  if (!suite?.scenarios) errors.push('[suite] Missing required field: scenarios');
  if (!suite?.environment?.baseURL && !suite?.baseURL) warnings.push('[suite] baseURL is not set (environment.baseURL or baseURL); relative goto URLs may fail');

  if (!Array.isArray(suite?.scenarios)) {
    errors.push('[suite] "scenarios" must be an array');
    return { valid: errors.length === 0, errors, warnings };
  }

  // ── Defaults ────────────────────────────────────────────────────────────────
  const defaultPolicy = suite.defaults?.executionPolicy ?? {};
  if (defaultPolicy.maxStepRetries !== undefined && typeof defaultPolicy.maxStepRetries !== 'number') {
    errors.push('[defaults] maxStepRetries must be a number');
  }
  if (defaultPolicy.timeoutMs !== undefined && (typeof defaultPolicy.timeoutMs !== 'number' || defaultPolicy.timeoutMs <= 0)) {
    errors.push('[defaults] timeoutMs must be a positive number');
  } else if (defaultPolicy.timeoutMs > MAX_TIMEOUT_MS) {
    errors.push(`[defaults] timeoutMs must be <= ${MAX_TIMEOUT_MS}`);
  }

  // ── Scenarios ────────────────────────────────────────────────────────────────
  const baseURL = suite.environment?.baseURL ?? suite.baseURL ?? options.analysisReport?.site?.rootUrl ?? null;

  for (const [si, scenario] of suite.scenarios.entries()) {
    const sctx = `[scenario ${scenario.scenarioId ?? si}]`;

    if (!scenario.scenarioId) errors.push(`${sctx} Missing required field: scenarioId`);
    if (!scenario.title)      errors.push(`${sctx} Missing required field: title`);

    const allSteps = [
      ...(scenario.preconditions ?? []),
      ...(scenario.steps         ?? []),
    ];

    if (allSteps.length === 0) {
      warnings.push(`${sctx} Has no steps or preconditions`);
    }

    // Collect declared data keys for variable ref validation
    const dataKeys     = Object.keys(scenario.data ?? {});
    const capturedKeys = new Set();
    let activePath     = null;
    let previousPopupStepCtx = null;

    for (const [stpi, step] of allSteps.entries()) {
      const ctx = `${sctx} step[${step.stepId ?? stpi}]`;
      validateStep(step, ctx, dataKeys, capturedKeys, errors, warnings);
      validatePopupFollowup(step, ctx, previousPopupStepCtx, errors);
      activePath = validateAnalysisTargetContext(step, ctx, activePath, baseURL, analysisElementMap, errors, warnings);
      previousPopupStepCtx = hasExpectedSignal(step, 'popupOpened', 'popupUrlContains') ? ctx : null;
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

// ── Analysis-aware validation ────────────────────────────────────────────────

function validateAnalysisTargetContext(step, ctx, activePath, baseURL, elementMap, errors, warnings) {
  if (step?.type === 'goto') {
    activePath = normalizePath(step.url, baseURL) ?? activePath;
  }

  const nodeId = step?.targetRef?.nodeId ?? step?.assertion?.targetRef?.nodeId ?? null;
  const resolution = step?.resolution ?? step?.assertion?.resolution ?? {};
  if (!nodeId || !elementMap) return nextActivePath(step, activePath, null);

  if (activePath === UNKNOWN_ACTIVE_PATH) {
    const node = elementMap[nodeId];
    const nodePath = normalizePath(node?.pageUrl, baseURL);
    if (node && nodePath) {
      warnings.push(`${ctx} re-established active page context from targetRef.nodeId "${nodeId}" after navigation.`);
      if (step.type === 'click') {
        validateClickTargetActionability(step, ctx, node, errors, warnings);
      }
      return nextActivePath(step, nodePath, node);
    }
    if (canExecuteViaLocatorFallback(nodeId, resolution)) {
      warnings.push(`${ctx} uses synthetic targetRef.nodeId "${nodeId}" after navigation with locatorFallback; analysisRef page-context validation skipped for this target.`);
      return nextActivePath(step, activePath, null);
    }
    errors.push(`${ctx} uses targetRef.nodeId "${nodeId}" after a navigation-capable click before a new goto/page context is established. Do not reuse analysis nodeIds from the previous page after navigation.`);
    return nextActivePath(step, activePath, null);
  }

  const node = elementMap[nodeId];
  if (!node) {
    if (canExecuteViaLocatorFallback(nodeId, resolution)) {
      warnings.push(`${ctx} uses synthetic targetRef.nodeId "${nodeId}" with locatorFallback; analysisRef validation skipped for this target.`);
      return nextActivePath(step, activePath, null);
    }
    errors.push(`${ctx} targetRef.nodeId "${nodeId}" does not exist in the loaded analysis report`);
    return nextActivePath(step, activePath, null);
  }

  const nodePath = normalizePath(node.pageUrl, baseURL);
  if (activePath && nodePath && activePath !== nodePath) {
    errors.push(`${ctx} targetRef.nodeId "${nodeId}" belongs to page "${nodePath}" but the scenario is on "${activePath}". Add a goto to the node page or choose a node from the active page.`);
  }

  if (step.type === 'click') {
    validateClickTargetActionability(step, ctx, node, errors, warnings);
  }

  return nextActivePath(step, activePath, node);
}

function validateClickTargetActionability(step, ctx, node, errors, warnings) {
  if (String(node?.tag ?? '').toLowerCase() === 'form') {
    errors.push(`${ctx} click target "${node.qualifiedId ?? node.id ?? node.nodeId}" is a form. Submit by pressing Enter in an input or clicking a concrete submit button instead.`);
    return;
  }

  if (isActionableNode(node)) return;

  const descriptor = [node.category, node.tag, node.role].filter(Boolean).join('/') || 'unknown target';
  const message = `${ctx} click target "${node.qualifiedId ?? node.id ?? node.nodeId}" looks like a container (${descriptor}) rather than an actionable leaf element`;

  if (expectsNavigationSignal(step)) {
    errors.push(`${message}; navigation assertions should target a link/button, not a section container.`);
  } else {
    warnings.push(message);
  }
}

function nextActivePath(step, activePath, node) {
  if (step?.type === 'action') {
    if (isPopupLikeAction(step)) return activePath;
    if (isNavigationAction(step) || hasAnyExpectedSignal(step, 'urlChanged', 'urlChangedOptional')) return UNKNOWN_ACTIVE_PATH;
    return activePath;
  }
  if (step?.type !== 'click') return activePath;
  if (hasAnyExpectedSignal(step, 'popupOpened', 'popupUrlContains')) return activePath;
  if (hasAnyExpectedSignal(step, 'urlChanged', 'urlChangedOptional')) return UNKNOWN_ACTIVE_PATH;
  if (isHrefNavigationNode(node)) return UNKNOWN_ACTIVE_PATH;
  return activePath;
}

function isPopupLikeAction(step) {
  return ['common.openExternalLink', 'helpDocument.open'].includes(step?.actionRef?.capability);
}

function isNavigationAction(step) {
  return step?.actionRef?.capability === 'common.submitSearch';
}

function validatePopupFollowup(step, ctx, previousPopupStepCtx, errors) {
  if (!previousPopupStepCtx) return;
  if (!isCurrentPageUrlAssertion(step)) return;
  errors.push(`${ctx} asserts current page URL immediately after popup navigation from ${previousPopupStepCtx}. Use popupUrlContains/popupOpened on the click step instead of toHaveURL/toContainURL on the current page.`);
}

function isCurrentPageUrlAssertion(step) {
  if (step?.type !== 'expect') return false;
  const matcher = step.assertion?.matcher;
  return matcher === 'toHaveURL' || matcher === 'toContainURL';
}

function expectsNavigationSignal(step) {
  return hasExpectedSignal(step, 'urlChanged', 'popupOpened', 'popupUrlContains');
}

function hasExpectedSignal(step, ...types) {
  const wanted = new Set(types);
  return (step?.expectedSignals ?? []).some(signal => wanted.has(signal?.type) && signal.required !== false);
}

function hasAnyExpectedSignal(step, ...types) {
  const wanted = new Set(types);
  return (step?.expectedSignals ?? []).some(signal => wanted.has(signal?.type));
}

function isHrefNavigationNode(node) {
  const target = String(node?.href ?? node?.targetUrl ?? '').trim();
  if (!target || target === '#') return false;
  if (/^javascript:/i.test(target)) return false;
  return true;
}

function canExecuteViaLocatorFallback(nodeId, resolution) {
  if (!String(nodeId ?? '').startsWith('codegen:')) return false;
  if (resolution?.preferred !== 'locatorFallback') return false;
  return hasLocatorFallback(resolution.locatorFallback);
}

function hasLocatorFallback(locatorFallback) {
  const fallbacks = Array.isArray(locatorFallback) ? locatorFallback : [locatorFallback];
  return fallbacks.some(item => item?.strategy && (item.value || item.role || item.name));
}

function isActionableNode(node) {
  const tag = String(node?.tag ?? '').toLowerCase();
  const role = String(node?.role ?? '').toLowerCase();
  const category = String(node?.category ?? '').toLowerCase();

  if (tag === 'form') return false;
  if (node?.href || node?.targetUrl) return true;
  if (['a', 'button', 'input', 'select', 'textarea', 'summary', 'option'].includes(tag)) return true;
  if (['button', 'link', 'menuitem', 'tab', 'checkbox', 'radio', 'switch', 'option'].includes(role)) return true;
  if (['button', 'link', 'tab', 'input', 'search', 'login'].includes(category)) return true;
  return false;
}

function normalizePath(value, baseURL) {
  if (!value || typeof value !== 'string') return null;
  try {
    const url = new URL(value, baseURL || 'http://autoqa.local');
    return canonicalPath(url.pathname);
  } catch {
    if (!value.startsWith('/')) return null;
    return canonicalPath(value.split(/[?#]/)[0]);
  }
}

function canonicalPath(pathname) {
  if (!pathname) return '/';
  const withoutTrailing = pathname.replace(/\/+$/, '');
  return withoutTrailing || '/';
}

function buildAnalysisElementMap(analysisReport) {
  if (!analysisReport || !Array.isArray(analysisReport.elements)) return null;

  const map = {};
  const aliases = new Map();

  for (const el of analysisReport.elements) {
    const primaryId = el.qualifiedId ?? el.id ?? el.nodeId ?? null;
    if (primaryId) map[primaryId] = el;

    for (const alias of [el.id, el.nodeId, el.sourceNodeId]) {
      if (!alias || alias === primaryId) continue;
      if (!aliases.has(alias)) aliases.set(alias, []);
      aliases.get(alias).push(el);
    }
  }

  for (const [alias, matches] of aliases.entries()) {
    if (matches.length === 1 && !map[alias]) map[alias] = matches[0];
  }

  return map;
}

// ── Step-level validation ─────────────────────────────────────────────────────

function validateStep(step, ctx, dataKeys, capturedKeys, errors, warnings) {
  if (!step.stepId) warnings.push(`${ctx} Missing stepId`);
  if (!step.type)   { errors.push(`${ctx} Missing required field: type`); return; }

  // ── Supported step type ──────────────────────────────────────────────────
  if (!SUPPORTED_STEP_TYPES.includes(step.type)) {
    errors.push(`${ctx} Unsupported step type: "${step.type}". Supported: ${SUPPORTED_STEP_TYPES.join(', ')}`);
    return;
  }

  const contract = STEP_CONTRACT?.stepTypes?.[step.type] ?? {};

  // ── Required fields ──────────────────────────────────────────────────────
  for (const field of (contract.requiredFields ?? [])) {
    if (field === 'targetRef' && !step.targetRef) {
      errors.push(`${ctx} type="${step.type}" requires targetRef`);
    } else if (field === 'url' && !step.url) {
      errors.push(`${ctx} type="goto" requires url`);
    } else if (field === 'input' && !step.input) {
      errors.push(`${ctx} type="${step.type}" requires input`);
    } else if (field === 'scroll' && !step.scroll) {
      errors.push(`${ctx} type="scroll" requires scroll object`);
    } else if (field === 'key' && !step.key) {
      errors.push(`${ctx} type="press" requires key`);
    } else if (field === 'assertion' && !step.assertion) {
      errors.push(`${ctx} type="expect" requires assertion`);
    } else if (field === 'actionRef' && !step.actionRef) {
      errors.push(`${ctx} type="action" requires actionRef`);
    } else if (field === 'flowRef' && !step.flowRef) {
      errors.push(`${ctx} type="flow" requires flowRef`);
    }
  }

  // ── Type-specific checks ─────────────────────────────────────────────────
  switch (step.type) {
    case 'expect':
      validateAssertion(step.assertion, ctx, capturedKeys, errors, warnings);
      break;
    case 'capture': {
      const saveAs = step.capture?.saveAs ?? step.saveAs ?? null;
      if (!saveAs) warnings.push(`${ctx} capture step has no saveAs; value will be discarded`);
      if (saveAs) capturedKeys.add(saveAs);
      const kind = step.capture?.kind ?? 'text';
      if (!SUPPORTED_CAPTURE_KINDS.includes(kind)) {
        errors.push(`${ctx} Unsupported capture kind: "${kind}". Supported: ${SUPPORTED_CAPTURE_KINDS.join(', ')}`);
      }
      if (kind === 'attribute' && !step.capture?.attributeName) {
        errors.push(`${ctx} capture kind=attribute requires capture.attributeName`);
      }
      break;
    }
    case 'scroll':
      if (step.scroll?.pixels !== undefined && typeof step.scroll.pixels !== 'number') {
        errors.push(`${ctx} scroll.pixels must be a number`);
      }
      if (step.scroll?.direction && !['up','down','left','right'].includes(step.scroll.direction)) {
        errors.push(`${ctx} scroll.direction must be one of: up, down, left, right`);
      }
      break;
    case 'goto':
      if (step.url && !step.url.startsWith('/') && !step.url.startsWith('http')) {
        warnings.push(`${ctx} goto url "${step.url}" is neither relative nor absolute`);
      }
      break;
    case 'action':
      validateActionRef(step, ctx, errors, warnings);
      break;
    default:
      break;
  }

  // ── timeout values ───────────────────────────────────────────────────────
  if (step.timeoutMs !== undefined && (typeof step.timeoutMs !== 'number' || step.timeoutMs <= 0)) {
    errors.push(`${ctx} timeoutMs must be a positive number`);
  } else if (step.timeoutMs > MAX_TIMEOUT_MS) {
    errors.push(`${ctx} timeoutMs must be <= ${MAX_TIMEOUT_MS}`);
  }

  if (step.type === 'waitFor' && step.waitFor?.kind === 'timeout') {
    const ms = step.waitFor.ms;
    if (ms !== undefined && (!Number.isInteger(ms) || ms < 0 || ms > MAX_WAIT_FOR_TIMEOUT_MS)) {
      errors.push(`${ctx} waitFor.ms must be an integer between 0 and ${MAX_WAIT_FOR_TIMEOUT_MS}`);
    }
  }

  // ── expectedSignals ──────────────────────────────────────────────────────
  for (const signal of (step.expectedSignals ?? [])) {
    if (!signal.type) {
      errors.push(`${ctx} expectedSignal is missing "type"`);
    } else if (!SUPPORTED_SIGNALS.includes(signal.type)) {
      errors.push(`${ctx} Unsupported signal type: "${signal.type}". Supported: ${SUPPORTED_SIGNALS.join(', ')}`);
    }
  }

  // ── variable references ──────────────────────────────────────────────────
  checkVariableRefs(step, ctx, dataKeys, capturedKeys, warnings);
}

function validateAssertion(assertion, ctx, capturedKeys, errors, warnings) {
  if (!assertion) return;
  if (!assertion.matcher) {
    errors.push(`${ctx} assertion is missing "matcher"`);
    return;
  }
  if (!SUPPORTED_MATCHERS.includes(assertion.matcher)) {
    errors.push(`${ctx} Unsupported matcher: "${assertion.matcher}". Supported: ${SUPPORTED_MATCHERS.join(', ')}`);
    return;
  }

  const matcherDef = MATCHER_REGISTRY?.matchers?.[assertion.matcher] ?? {};

  // Check required matcher fields
  for (const field of (matcherDef.requiredFields ?? [])) {
    if (assertion[field] === undefined) {
      errors.push(`${ctx} matcher "${assertion.matcher}" requires field "${field}"`);
    }
  }

  // storedKey reference check for toChangeFromStored
  if (assertion.matcher === 'toChangeFromStored') {
    if (assertion.storedKey && !capturedKeys.has(assertion.storedKey)) {
      warnings.push(`${ctx} matcher toChangeFromStored references storedKey "${assertion.storedKey}" which may not have been captured yet`);
    }
  }
}

function validateActionRef(step, ctx, errors, warnings) {
  const actionRef = step.actionRef;
  if (!actionRef) return;
  const capability = actionRef.capability;
  if (!capability) {
    errors.push(`${ctx} actionRef is missing "capability"`);
    return;
  }
  const definition = getCapabilityDefinition(capability);
  if (!definition) {
    errors.push(`${ctx} Unsupported actionRef.capability: "${capability}". Supported: ${listCapabilities().join(', ')}`);
    return;
  }
  for (const field of definition.requiredFields ?? []) {
    if (actionRef[field] === undefined) {
      errors.push(`${ctx} capability "${capability}" requires actionRef.${field}`);
    }
  }
  if (definition.targetRecommended && !step.targetRef && !actionRef.selector) {
    warnings.push(`${ctx} capability "${capability}" should usually include targetRef or actionRef.selector for stable execution`);
  }
}

function checkVariableRefs(step, ctx, dataKeys, capturedKeys, warnings) {
  const templates = [
    step.input?.valueTemplate,
    step.input?.value,
    step.actionRef?.query,
    step.actionRef?.value,
    step.actionRef?.alias,
    step.actionRef?.expectedDomain,
    step.actionRef?.urlContains,
  ].filter(value => typeof value === 'string');

  for (const template of templates) {
    const refs = template.match(VAR_REF_RE) ?? [];
    for (const ref of refs) {
      const inner = ref.slice(2, -1).trim(); // strip ${ and }
      const hasNamespace = VALID_NAMESPACES.some(ns => inner.startsWith(ns));
      if (!hasNamespace) {
        // Bare key: check it exists in data
        if (!dataKeys.includes(inner)) {
          warnings.push(`${ctx} Variable "\${${inner}}" is not declared in scenario.data and has no namespace prefix`);
        }
      } else if (inner.startsWith('captured.')) {
        const capturedKey = inner.slice('captured.'.length);
        if (!capturedKeys.has(capturedKey)) {
          warnings.push(`${ctx} Variable "\${${inner}}" references captured key "${capturedKey}" which may not exist at this step`);
        }
      }
    }
  }
}
