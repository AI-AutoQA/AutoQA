import { buildLocatorFromSpec, safeCount, STRATEGY_PRIORITY } from './locatorBuilders.js';
import { resolveBboxCoordinate } from './resolveBboxCoordinate.js';

/**
 * Attempt to resolve a targetRef against the loaded analysis element map.
 *
 * Resolution strategy:
 *   1. Score every analysis locator by stability, uniqueness, and semantic fit.
 *   2. Prefer the highest-confidence unique match.
 *   3. If no unique match exists, try bbox coordinate recovery before using an
 *      ambiguous locator.
 *
 * @param {import('playwright').Page} page
 * @param {string} nodeId
 * @param {object} analysisElementMap  – built by buildAnalysisElementMap()
 * @returns {Promise<{ locator, resolutionResult } | null>}
 *   Returns null if the node is not found in the map or no locator resolves.
 */
export async function resolveAnalysisRef(page, nodeId, analysisElementMap) {
  const node = analysisElementMap?.[nodeId];
  if (!node || !Array.isArray(node.locators) || node.locators.length === 0) return null;

  const pageMismatch = getPagePathMismatch(node.pageUrl, page.url());
  if (pageMismatch) {
    return {
      locator: null,
      resolutionResult: {
        method:               'analysisRefPageMismatch',
        nodeId,
        locatorKind:          null,
        locatorValue:         null,
        wasFallbackUsed:      false,
        resolvedElementCount: 0,
        expectedPagePath:     pageMismatch.expected,
        actualPagePath:       pageMismatch.actual,
      },
    };
  }

  const candidates = [];

  for (const loc of node.locators) {
    const locator = buildLocatorFromSpec(page, loc);
    const count   = await safeCount(locator);
    if (count <= 0) continue;
    candidates.push({ locator, loc, count, score: scoreLocatorCandidate(loc, count, node) });
  }

  candidates.sort(compareLocatorCandidates);

  const bestUnique = candidates.find(candidate => candidate.count === 1);
  if (bestUnique) return buildAnalysisRefHit(bestUnique, nodeId);

  // No unique match found — try bbox coordinate resolution first (more precise)
  if (node.bbox) {
    const hit = await resolveBboxCoordinate(page, nodeId, node.bbox);
    if (hit) return hit;
  }

  const bestAmbiguous = candidates[0];
  if (bestAmbiguous) return buildAnalysisRefHit(bestAmbiguous, nodeId, { forceFirst: true });

  return null;
}

function buildAnalysisRefHit(candidate, nodeId, { forceFirst = false } = {}) {
  const { locator, loc, count, score } = candidate;
  return {
    locator: forceFirst || count > 1 ? locator.first() : locator,
    resolutionResult: {
      method:               'analysisRef',
      nodeId,
      locatorKind:          loc.strategy,
      locatorValue:         loc.value ?? loc.name,
      wasFallbackUsed:      false,
      resolvedElementCount: count,
      adaptiveScore:        score.total,
      adaptiveConfidence:   score.confidence,
      adaptiveReasons:      score.reasons,
      ambiguousLocator:     count > 1,
    },
  };
}

function compareLocatorCandidates(a, b) {
  if (b.score.total !== a.score.total) return b.score.total - a.score.total;
  if (a.count !== b.count) return a.count - b.count;
  return strategyRank(a.loc.strategy) - strategyRank(b.loc.strategy);
}

function scoreLocatorCandidate(loc, count, node) {
  const reasons = [];
  let total = strategyScore(loc.strategy, reasons);

  if (count === 1) {
    total += 35;
    reasons.push('unique-match');
  } else if (count <= 3) {
    total += 10;
    reasons.push('low-ambiguity');
  } else {
    total -= Math.min(35, 8 + count);
    reasons.push('ambiguous-match');
  }

  const semantic = semanticScore(loc, node);
  total += semantic.points;
  reasons.push(...semantic.reasons);

  const bounded = Math.max(0, Math.min(100, total));
  return {
    total: bounded,
    confidence: bounded >= 85 ? 'high' : bounded >= 65 ? 'medium' : 'low',
    reasons,
  };
}

function strategyScore(strategy, reasons) {
  const scores = {
    testId: 48,
    role: 42,
    label: 38,
    placeholder: 34,
    text: 26,
    css: 18,
    xpath: 8,
  };
  const value = scores[strategy] ?? Math.max(4, 22 - strategyRank(strategy) * 3);
  reasons.push(`strategy:${strategy ?? 'unknown'}`);
  return value;
}

function semanticScore(loc, node) {
  const reasons = [];
  let points = 0;

  const locRole = normalizeToken(loc.role ?? (loc.strategy === 'role' ? loc.value : null));
  const nodeRole = normalizeToken(node?.role);
  if (locRole && nodeRole && locRole === nodeRole) {
    points += 10;
    reasons.push('role-match');
  }

  const locatorText = normalizeText(loc.name ?? loc.value ?? '');
  const nodeTexts = nodeTextCandidates(node).map(normalizeText).filter(Boolean);
  if (locatorText && nodeTexts.some(text => text === locatorText)) {
    points += 14;
    reasons.push('text-exact-match');
  } else if (locatorText && nodeTexts.some(text => text.includes(locatorText) || locatorText.includes(text))) {
    points += 7;
    reasons.push('text-partial-match');
  }

  const locTag = normalizeToken(loc.tag ?? loc.tagName);
  const nodeTag = normalizeToken(node?.tag ?? node?.tagName);
  if (locTag && nodeTag && locTag === nodeTag) {
    points += 4;
    reasons.push('tag-match');
  }

  return { points, reasons };
}

function nodeTextCandidates(node) {
  return [
    node?.text,
    node?.label,
    node?.name,
    node?.ariaLabel,
    node?.accessibleName,
    node?.placeholder,
    node?.title,
  ];
}

function strategyRank(strategy) {
  const index = STRATEGY_PRIORITY.indexOf(strategy);
  return index === -1 ? 999 : index;
}

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizeToken(value) {
  return String(value ?? '').replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase();
}

/**
 * Build a flat map of nodeId → element from a final-report JSON.
 *
 * @param {object} finalReport
 * @returns {object}
 */
export function buildAnalysisElementMap(finalReport) {
  const map = {};
  const aliases = new Map();

  for (const el of (finalReport?.elements ?? [])) {
    const primaryId = el.qualifiedId ?? el.id ?? el.nodeId ?? null;
    const normalized = normalizeAnalysisElement(el);
    if (primaryId) map[primaryId] = normalized;

    for (const alias of [el.id, el.nodeId, el.sourceNodeId]) {
      if (!alias || alias === primaryId) continue;
      if (!aliases.has(alias)) aliases.set(alias, []);
      aliases.get(alias).push(normalized);
    }
  }

  for (const [alias, matches] of aliases.entries()) {
    if (matches.length === 1 && !map[alias]) {
      map[alias] = matches[0];
    }
  }

  return map;
}

function normalizeAnalysisElement(element) {
  if (Array.isArray(element?.locators) && element.locators.length > 0) return element;
  if (Array.isArray(element?.selectors) && element.selectors.length > 0) {
    return { ...element, locators: element.selectors };
  }
  return element;
}

function getPagePathMismatch(nodePageUrl, currentPageUrl) {
  const expected = normalizeHttpPath(nodePageUrl);
  const actual = normalizeHttpPath(currentPageUrl);
  if (!expected || !actual || expected === actual) return null;
  return { expected, actual };
}

function normalizeHttpPath(value) {
  if (!value || typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    return path;
  } catch {
    return null;
  }
}
