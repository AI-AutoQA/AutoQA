import { buildLocatorFromSpec, safeCount } from './locatorBuilders.js';

/**
 * core/qa-execution/target-resolution/resolveWithHealing.js
 *
 * Self-healing locator resolution (Method A).
 *
 * When all standard strategies (analysisRef, locatorFallback, iframe) fail,
 * this module re-scans the live page DOM and attempts to find an element that
 * semantically matches the original node's identity (text, ariaLabel,
 * placeholder, role). It is the last resort before returning 'failed'.
 *
 * Flow:
 *   1. Extract identity signals from the original element in elementMap.
 *   2. Re-scan the live DOM for interactive + visible elements.
 *   3. Score each candidate against the identity signals.
 *   4. Reject ambiguous top matches before touching Playwright locators.
 *   5. Try locator validation only for top-K candidates.
 *
 * This avoids calling the full AI analysis pipeline (FastAPI) and runs
 * entirely within the Playwright page context, so latency is low (~100 ms).
 */

const DEFAULT_SCORE_THRESHOLD = 7;
const DEFAULT_MAX_CANDIDATES = 250;
const DEFAULT_TOP_K = 5;
const DEFAULT_AMBIGUITY_MARGIN = 2;
const MAX_TEXT_LENGTH = 160;
const CANDIDATE_AUDIT_LIMIT = 3;

/**
 * Extract the minimal identity signals from an analysis element-map node.
 *
 * @param {object} node  – elementMap entry (from analysis final-report.json)
 * @returns {{ text, normalizedText, role, ariaLabel, accessibleName, placeholder, label, tagName, id, testId, name, bbox }}
 */
function extractIdentity(node) {
  const attributes = node.attributes ?? {};
  const aria = node.aria ?? {};
  return {
    text:           normalizeText(node.text),
    normalizedText: normalizeText(node.normalizedText),
    role:           normalizeToken(node.role ?? node.ariaRole),
    ariaLabel:      normalizeText(node.ariaLabel ?? attributes['aria-label'] ?? aria.label),
    accessibleName: normalizeText(node.accessibleName ?? node.name),
    placeholder:    normalizeText(node.placeholder ?? attributes.placeholder),
    label:          normalizeText(node.label),
    tagName:        normalizeToken(node.tagName ?? node.tag),
    id:             normalizeToken(node.id),
    testId:         normalizeToken(attributes['data-testid'] ?? attributes['data-test'] ?? attributes['data-qa']),
    name:           normalizeText(node.name ?? attributes.name),
    bbox:           extractBox(node),
  };
}

/**
 * Score how well a live DOM candidate matches the original element's identity.
 * Higher is better. Returns score plus audit reasons for report visibility.
 *
 * @param {object} candidate  – node from live DOM scan
 * @param {object} identity   – from extractIdentity()
 * @returns {{ score: number, reasons: string[] }}
 */
function scoreCandidate(candidate, identity) {
  let score = 0;
  const reasons = [];

  score += scoreExact(identity.testId, candidate.testId, 9, 'testid_exact', reasons);
  score += scoreExact(identity.id, candidate.id, 6, 'id_exact', reasons);
  score += scoreExact(identity.ariaLabel, candidate.ariaLabel, 8, 'aria_label_exact', reasons);
  score += scoreExact(identity.accessibleName, candidate.accessibleName, 8, 'accessible_name_exact', reasons);
  score += scoreExact(identity.placeholder, candidate.placeholder, 7, 'placeholder_exact', reasons);
  score += scoreExact(identity.label, candidate.label, 7, 'label_exact', reasons);
  score += scoreExact(identity.name, candidate.name, 4, 'name_exact', reasons);
  score += scoreExact(identity.role, candidate.role, 3, 'role_match', reasons);
  score += scoreExact(identity.tagName, candidate.tagName, 2, 'tag_match', reasons);

  const textScore = scoreText(identity.text || identity.normalizedText, candidate.text);
  if (textScore > 0) {
    score += textScore;
    reasons.push(textScore >= 7 ? 'text_exact' : `text_similarity_${textScore}`);
  }

  const nameScore = scoreText(identity.accessibleName || identity.ariaLabel, candidate.accessibleName || candidate.ariaLabel);
  if (nameScore > 0) {
    score += nameScore;
    reasons.push(nameScore >= 7 ? 'name_exact' : `name_similarity_${nameScore}`);
  }

  const bboxScore = scoreBbox(identity.bbox, candidate.bbox?.document);
  if (bboxScore > 0) {
    score += bboxScore;
    reasons.push(`bbox_near_${bboxScore}`);
  }

  return { score, reasons };
}

function scoreExact(expected, actual, weight, reason, reasons) {
  if (!expected || !actual || expected !== actual) return 0;
  reasons.push(reason);
  return weight;
}

function scoreText(expected, actual) {
  if (!expected || !actual) return 0;
  const a = normalizeText(expected);
  const b = normalizeText(actual);
  if (!a || !b) return 0;
  if (a === b) return 7;
  if (a.length >= 4 && b.includes(a)) return 4;
  if (b.length >= 4 && a.includes(b)) return 3;

  const overlap = tokenOverlap(a, b);
  if (overlap >= 0.8) return 5;
  if (overlap >= 0.55) return 3;
  if (overlap >= 0.35) return 1;
  return 0;
}

function scoreBbox(expected, actual) {
  if (!expected || !actual) return 0;
  if (expected.width <= 0 || expected.height <= 0 || actual.width <= 0 || actual.height <= 0) return 0;

  const expectedCenter = centerOf(expected);
  const actualCenter = centerOf(actual);
  const distance = Math.hypot(expectedCenter.x - actualCenter.x, expectedCenter.y - actualCenter.y);
  const scale = Math.max(100, Math.hypot(expected.width, expected.height));
  const normalized = distance / scale;

  if (normalized <= 0.25) return 3;
  if (normalized <= 0.75) return 2;
  if (normalized <= 1.5) return 1;
  return 0;
}

function centerOf(box) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Build an ordered list of locator specs for a live DOM candidate.
 * Ordered from most specific (ariaLabel) to least (CSS selectorHint).
 *
 * @param {object} candidate
 * @returns {object[]}  – array of { strategy, value } or { strategy:'role', role, name }
 */
function buildCandidateLocatorSpecs(candidate) {
  const specs = [];

  if (candidate.testId) {
    specs.push({ strategy: 'testId', value: candidate.testId });
  }
  if (candidate.role && (candidate.accessibleName || candidate.ariaLabel || candidate.text)) {
    specs.push({
      strategy: 'role',
      role: candidate.role,
      name: truncate(candidate.accessibleName || candidate.ariaLabel || candidate.text, 80),
    });
  }
  if (candidate.label) {
    specs.push({ strategy: 'label', value: candidate.label });
  }
  if (candidate.ariaLabel) {
    specs.push({ strategy: 'label', value: candidate.ariaLabel });
  }
  if (candidate.placeholder) {
    specs.push({ strategy: 'placeholder', value: candidate.placeholder });
  }
  if (candidate.text && ['button', 'a', 'summary'].includes(candidate.tagName)) {
    specs.push({ strategy: 'text', value: truncate(candidate.text, 80) });
  }
  if (candidate.id) {
    specs.push({ strategy: 'css', value: `#${candidate.id}` });
  }
  if (candidate.selectorHint && candidate.selectorHint !== candidate.id) {
    specs.push({ strategy: 'css', value: candidate.selectorHint });
  }

  return specs;
}

/**
 * Re-scan the live page DOM for interactive, visible elements and return
 * lightweight descriptors for scoring.
 *
 * Runs entirely inside page.evaluate() — no per-element round-trips.
 *
 * @param {import('playwright').Page} page
 * @param {number} maxCandidates
 * @returns {Promise<object[]>}
 */
async function scanLiveDom(page, maxCandidates) {
  return page.evaluate((max) => {
    const SELECTOR =
      'a,button,input,select,textarea,' +
      '[role="button"],[role="link"],[role="tab"],' +
      '[role="checkbox"],[role="menuitem"],[role="option"],' +
      '[role="combobox"],[role="textbox"],[role="searchbox"]';

    function normalize(value) {
      return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
    }

    function implicitRole(el, tag) {
      if (el.hasAttribute('role')) return el.getAttribute('role');
      if (tag === 'button') return 'button';
      if (tag === 'a' && el.hasAttribute('href')) return 'link';
      if (tag === 'select') return 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'input') {
        const type = String(el.getAttribute('type') ?? 'text').toLowerCase();
        if (type === 'checkbox') return 'checkbox';
        if (type === 'radio') return 'radio';
        if (type === 'range') return 'slider';
        if (type === 'search') return 'searchbox';
        if (['button', 'submit', 'reset'].includes(type)) return 'button';
        return 'textbox';
      }
      return null;
    }

    function readLabel(el, id) {
      const labels = [];
      if (id) {
        const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (lbl) labels.push(lbl.innerText ?? lbl.textContent ?? '');
      }
      const closest = el.closest('label');
      if (closest) labels.push(closest.innerText ?? closest.textContent ?? '');
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        for (const part of labelledBy.split(/\s+/)) {
          const ref = part ? document.getElementById(part) : null;
          if (ref) labels.push(ref.innerText ?? ref.textContent ?? '');
        }
      }
      return normalize(labels.find(Boolean));
    }

    function cssIdent(value) {
      try { return CSS.escape(value); } catch { return value; }
    }

    return Array.from(document.querySelectorAll(SELECTOR))
      .filter(el => {
        const r = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return r.width > 0 && r.height > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none'
          && el.getAttribute('aria-hidden') !== 'true';
      })
      .slice(0, max)
      .map(el => {
        const tag = el.tagName.toLowerCase();
        const id  = el.id || null;
        const rect = el.getBoundingClientRect();

        let selectorHint = tag;
        if (id) {
          selectorHint = `#${cssIdent(id)}`;
        } else if (el.classList.length > 0) {
          const cls = [...el.classList].slice(0, 3).map(cssIdent).join('.');
          if (cls) selectorHint = `${tag}.${cls}`;
        }

        const ariaLabel = normalize(el.getAttribute('aria-label'));
        const label = readLabel(el, id);
        const text = normalize(el.innerText ?? el.textContent);

        return {
          tagName:     tag,
          text,
          role:        implicitRole(el, tag),
          ariaLabel,
          accessibleName: normalize(ariaLabel || label || text),
          placeholder: normalize(el.getAttribute('placeholder')),
          label,
          name: normalize(el.getAttribute('name')),
          testId: el.getAttribute('data-testid') || null,
          id,
          selectorHint,
          bbox: {
            viewport: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            document: { x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height },
          },
        };
      });
  }, maxCandidates);
}

function getHealingConfig() {
  return {
    enabled: envBoolean('SELF_HEALING_ENABLED', true),
    scoreThreshold: envInteger('SELF_HEALING_SCORE_THRESHOLD', DEFAULT_SCORE_THRESHOLD, 1, 100),
    maxCandidates: envInteger('SELF_HEALING_MAX_CANDIDATES', DEFAULT_MAX_CANDIDATES, 1, 1000),
    topK: envInteger('SELF_HEALING_TOP_K', DEFAULT_TOP_K, 1, 25),
    ambiguityMargin: envInteger('SELF_HEALING_AMBIGUITY_MARGIN', DEFAULT_AMBIGUITY_MARGIN, 0, 25),
  };
}

function envBoolean(name, fallback) {
  const value = process.env[name];
  if (value == null || value === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(String(value).toLowerCase());
}

function envInteger(name, fallback, min, max) {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function normalizeToken(value) {
  const normalized = normalizeText(value).toLowerCase();
  return normalized || null;
}

function normalizeText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT_LENGTH);
}

function tokenOverlap(a, b) {
  const aTokens = new Set(a.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 2));
  const bTokens = new Set(b.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 2));
  if (aTokens.size === 0 || bTokens.size === 0) return 0;

  let common = 0;
  for (const token of aTokens) {
    if (bTokens.has(token)) common += 1;
  }
  return common / Math.max(aTokens.size, bTokens.size);
}

function extractBox(node) {
  const source = node.bbox?.document ?? node.bbox ?? node.bounding_box ?? node.boundingBox ?? null;
  if (!source) return null;
  const box = {
    x: Number(source.x),
    y: Number(source.y),
    width: Number(source.width),
    height: Number(source.height),
  };
  if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) return null;
  return box;
}

function truncate(value, max) {
  const normalized = normalizeText(value);
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(0, max - 1))}…`;
}

function confidenceFor(score, gap, threshold) {
  if (score >= threshold + 7 && gap >= 4) return 'high';
  if (score >= threshold + 3 && gap >= 2) return 'medium';
  return 'low';
}

function auditCandidates(scored) {
  return scored.slice(0, CANDIDATE_AUDIT_LIMIT).map((entry, index) => ({
    rank: index + 1,
    score: entry.score,
    confidence: entry.confidence,
    tagName: entry.candidate.tagName ?? null,
    role: entry.candidate.role ?? null,
    text: truncate(entry.candidate.text, 80) || null,
    ariaLabel: truncate(entry.candidate.ariaLabel, 80) || null,
    placeholder: truncate(entry.candidate.placeholder, 80) || null,
    locatorHints: buildCandidateLocatorSpecs(entry.candidate).slice(0, 3).map(spec => ({
      strategy: spec.strategy,
      value: truncate(spec.value ?? spec.name ?? spec.role, 80) || null,
    })),
    reasons: entry.reasons,
  }));
}

/**
 * Self-healing locator resolution.
 *
 * When all standard locator strategies fail, re-scans the live page DOM and
 * attempts to find an element matching the original node's identity signals
 * (text, ariaLabel, placeholder, role). Returns the first locator that
 * resolves to ≥1 element on the current page, or null if none qualify.
 *
 * @param {import('playwright').Page} page
 * @param {string}      nodeId      – original node ID from the analysis report
 * @param {object|null} elementMap  – nodeId → element (from analysis final-report.json)
 * @returns {Promise<{ locator: import('playwright').Locator, resolutionResult: object } | null>}
 */
export async function resolveWithHealing(page, nodeId, elementMap) {
  const config = getHealingConfig();
  if (!config.enabled) return null;

  const originalNode = elementMap?.[nodeId];
  if (!originalNode) return null;

  const identity = extractIdentity(originalNode);

  // If the original node has no usable identity signals, healing can't help.
  const hasSignals =
    identity.text ||
    identity.normalizedText ||
    identity.ariaLabel ||
    identity.accessibleName ||
    identity.placeholder ||
    identity.label ||
    identity.testId ||
    identity.id ||
    identity.name;
  if (!hasSignals) return null;

  // Re-scan the live DOM.
  let candidates;
  try {
    candidates = await scanLiveDom(page, config.maxCandidates);
  } catch {
    return null;
  }

  // Score and rank candidates, keeping only those above the threshold.
  const qualified = candidates
    .map(c => ({ candidate: c, ...scoreCandidate(c, identity) }))
    .filter(x => x.score >= config.scoreThreshold)
    .sort((a, b) => b.score - a.score);

  const topScore = qualified[0]?.score ?? 0;
  const secondScore = qualified[1]?.score ?? 0;
  const scoreGap = Math.max(0, topScore - secondScore);
  for (const entry of qualified) {
    entry.confidence = confidenceFor(entry.score, scoreGap, config.scoreThreshold);
  }

  if (qualified.length > 1 && secondScore >= config.scoreThreshold && scoreGap < config.ambiguityMargin) {
    return {
      locator: null,
      resolutionResult: {
        method: 'selfHealingAmbiguous',
        nodeId,
        locatorKind: null,
        locatorValue: null,
        wasFallbackUsed: true,
        resolvedElementCount: 0,
        healingScore: topScore,
        healingConfidence: 'low',
        healingReasons: ['ambiguous_match'],
        healingCandidates: auditCandidates(qualified),
        ambiguousHealing: true,
      },
    };
  }

  // For each qualified candidate, try its locator specs in order.
  for (const entry of qualified.slice(0, config.topK)) {
    const { candidate, score, reasons, confidence } = entry;
    const specs = buildCandidateLocatorSpecs(candidate);
    for (const spec of specs) {
      let locator;
      try {
        locator = buildLocatorFromSpec(page, spec);
      } catch {
        continue;
      }

      const count = await safeCount(locator);
      if (count > 0) {
        return {
          locator: count > 1 ? locator.first() : locator,
          resolutionResult: {
            method:               'selfHealing',
            nodeId,
            locatorKind:          spec.strategy,
            locatorValue:         spec.value ?? spec.name ?? null,
            wasFallbackUsed:      true,
            resolvedElementCount: count,
            healingScore:         score,
            healingConfidence:    confidence,
            healingReasons:       reasons,
            healingCandidates:     auditCandidates(qualified),
            ambiguousHealing:     false,
          },
        };
      }
    }
  }

  return null;
}
