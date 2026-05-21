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
 *   4. For candidates above the threshold, try to build a working Playwright
 *      locator. Return the first one that resolves to ≥1 element.
 *
 * This avoids calling the full AI analysis pipeline (FastAPI) and runs
 * entirely within the Playwright page context, so latency is low (~100 ms).
 */

// Minimum identity score a candidate must reach to be considered a match.
const SCORE_THRESHOLD = 3;

// Max DOM nodes to scan (cap to avoid huge serialization for complex pages).
const MAX_CANDIDATES = 250;

/**
 * Extract the minimal identity signals from an analysis element-map node.
 *
 * @param {object} node  – elementMap entry (from analysis final-report.json)
 * @returns {{ text, role, ariaLabel, placeholder, label, tagName }}
 */
function extractIdentity(node) {
  return {
    text:        (node.text ?? '').trim(),
    role:        node.role ?? node.ariaRole ?? null,
    ariaLabel:   node.ariaLabel ?? null,
    placeholder: node.placeholder ?? null,
    label:       node.label ?? null,
    tagName:     (node.tagName ?? '').toLowerCase(),
  };
}

/**
 * Score how well a live DOM candidate matches the original element's identity.
 * Higher is better. Returns 0 if there are no matching signals.
 *
 * Scoring table:
 *   exact text match         → +4
 *   partial text containment → +1
 *   ariaLabel exact match    → +3
 *   placeholder exact match  → +3
 *   label exact match        → +3
 *   role match               → +2
 *   tagName match            → +1
 *
 * @param {object} candidate  – node from live DOM scan
 * @param {object} identity   – from extractIdentity()
 * @returns {number}
 */
function scoreCandidate(candidate, identity) {
  let score = 0;

  const origText = identity.text.toLowerCase();
  const candText = (candidate.text ?? '').trim().toLowerCase();

  if (origText && candText) {
    if (candText === origText) {
      score += 4;
    } else if (candText.includes(origText) || origText.includes(candText)) {
      score += 1;
    }
  }

  if (identity.ariaLabel && candidate.ariaLabel === identity.ariaLabel) score += 3;
  if (identity.placeholder && candidate.placeholder === identity.placeholder) score += 3;
  if (identity.label && candidate.label === identity.label)                   score += 3;
  if (identity.role && candidate.role === identity.role)                      score += 2;
  if (identity.tagName && candidate.tagName === identity.tagName)             score += 1;

  return score;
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

  if (candidate.ariaLabel) {
    specs.push({ strategy: 'label', value: candidate.ariaLabel });
  }
  if (candidate.placeholder) {
    specs.push({ strategy: 'placeholder', value: candidate.placeholder });
  }
  if (candidate.role && candidate.text) {
    specs.push({ strategy: 'role', role: candidate.role, name: candidate.text.slice(0, 80) });
  }
  if (candidate.text && ['button', 'a', 'summary'].includes(candidate.tagName)) {
    specs.push({ strategy: 'text', value: candidate.text.slice(0, 80) });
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

    return Array.from(document.querySelectorAll(SELECTOR))
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .slice(0, max)
      .map(el => {
        const tag = el.tagName.toLowerCase();
        const id  = el.id || null;

        // Build a simple CSS selector hint (id > class-based > tag only)
        let selectorHint = tag;
        if (id) {
          selectorHint = `#${id}`;
        } else if (el.classList.length > 0) {
          const cls = [...el.classList].slice(0, 3).join('.');
          if (cls) selectorHint = `${tag}.${cls}`;
        }

        // Resolve associated label text
        let label = null;
        if (id) {
          const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
          label = lbl ? (lbl.innerText ?? '').trim() : null;
        }

        return {
          tagName:     tag,
          text:        ((el.innerText ?? el.textContent) ?? '').trim().slice(0, 150),
          role:        el.getAttribute('role') ?? null,
          ariaLabel:   el.getAttribute('aria-label') ?? null,
          placeholder: el.getAttribute('placeholder') ?? null,
          label,
          id,
          selectorHint,
        };
      });
  }, maxCandidates);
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
  const originalNode = elementMap?.[nodeId];
  if (!originalNode) return null;

  const identity = extractIdentity(originalNode);

  // If the original node has no usable identity signals, healing can't help.
  const hasSignals =
    identity.text ||
    identity.ariaLabel ||
    identity.placeholder ||
    identity.label;
  if (!hasSignals) return null;

  // Re-scan the live DOM.
  let candidates;
  try {
    candidates = await scanLiveDom(page, MAX_CANDIDATES);
  } catch {
    return null;
  }

  // Score and rank candidates, keeping only those above the threshold.
  const qualified = candidates
    .map(c => ({ candidate: c, score: scoreCandidate(c, identity) }))
    .filter(x => x.score >= SCORE_THRESHOLD)
    .sort((a, b) => b.score - a.score);

  // For each qualified candidate, try its locator specs in order.
  for (const { candidate, score } of qualified) {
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
          },
        };
      }
    }
  }

  return null;
}
