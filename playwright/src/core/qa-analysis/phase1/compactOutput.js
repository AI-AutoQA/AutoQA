/**
 * core/phase1/compactOutput.js
 *
 * Builds a compact, QA-oriented page model from Phase 1 + Phase 3 data.
 * Used when OUTPUT_MODE=compact (the default).
 *
 * Design principle:
 *   The output is not a DOM archive. It is a task-oriented QA page model.
 *   It answers: "What can the user do? What changed? Where can they go next?"
 *
 * Two modes:
 *   compact (default) — lean functional summary, optimized for AI scenario generation
 *   debug             — full extraction detail, suitable for diagnosis
 *
 * Only compact mode logic lives here. Debug mode keeps the full existing report shape.
 */

// Functional categories to keep in compact output.
// All others (structural wrappers, decorative, unknown) are dropped.
const KEEP_CATEGORIES = new Set([
  'login', 'modal', 'search', 'form', 'tab', 'dropdown',
  'checkbox', 'button', 'nav', 'pagination', 'input',
]);

// Headings to keep as assertion targets (h1–h3 only)
const HEADING_KEEP_TAGS = new Set(['h1', 'h2', 'h3']);

// Only keep links with a real navigable href
const REAL_HREF_RE = /^https?:|^\//;

// Action type mapping per functional category
const ACTION_TYPE = {
  button:     'click',
  login:      'click',
  tab:        'click',
  modal:      'click',
  nav:        'navigate',
  link:       'navigate',
  pagination: 'click',
  search:     'fill',
  input:      'fill',
  form:       'fill',
  dropdown:   'select',
  checkbox:   'toggle',
  heading:    'assert',
};

// ── Element selection ────────────────────────────────────────────────────────

// Groups that are low-value for QA scenario generation when they only contain links
const LOW_VALUE_LINK_GROUPS = new Set(['footer']);

/**
 * Returns true when a node is QA-relevant and should appear in compact output.
 *
 * Rules:
 *  1. Any node in KEEP_CATEGORIES is kept.
 *  2. Links are kept only when they have real href + non-empty text,
 *     AND are not in a footer-only group (too low value).
 *  3. Headings are kept only for h1–h3 with non-empty text (assertion targets).
 *  4. Everything else is dropped.
 */
function isQaRelevant(node) {
  const cat  = node.functionalCategory;
  const text = (node.text ?? '').trim();

  if (KEEP_CATEGORIES.has(cat)) return true;

  if (cat === 'link') {
    const href  = node.href ?? '';
    const group = node.group ?? '';
    // Drop footer-only links — they are company info, not user flows
    if (LOW_VALUE_LINK_GROUPS.has(group)) return false;
    return text.length > 0 && REAL_HREF_RE.test(href);
  }

  if (cat === 'heading') {
    return HEADING_KEEP_TAGS.has(node.tagName) && text.length > 0;
  }

  return false;
}

// ── Importance scoring ────────────────────────────────────────────────────────

function getImportance(cat) {
  if (cat === 'login' || cat === 'modal' || cat === 'search') return 'high';
  if (cat === 'button' || cat === 'form')                      return 'high';
  if (cat === 'nav' || cat === 'tab' || cat === 'dropdown')    return 'medium';
  if (cat === 'input' || cat === 'checkbox' || cat === 'pagination') return 'medium';
  return 'low';
}

// ── Locator builder ──────────────────────────────────────────────────────────

/**
 * Build a compact, prioritized locator bundle for a node.
 * Strategies (in preference order): testId → role+name → placeholder → label → text → css
 *
 * This is intentionally small — only include what a QA engineer or AI planner
 * would reach for first in Playwright.
 */
function buildLocators(node) {
  const locators = [];
  const { tagName, role, text, selectorHint, id } = node;
  const safeText = (text ?? '').trim();

  // 1. testId (from data-testid attribute)
  const testIdMatch = selectorHint?.match(/\[data-testid="([^"]+)"\]/);
  if (testIdMatch) locators.push({ strategy: 'testId', value: testIdMatch[1] });

  // 2. role + accessible name
  if (role && safeText) {
    locators.push({ strategy: 'role', role, name: safeText.slice(0, 80) });
  }

  // 3. placeholder (for input elements)
  if (node.placeholder) locators.push({ strategy: 'placeholder', value: node.placeholder });

  // 4. label text (for labeled inputs)
  if (node.label) locators.push({ strategy: 'label', value: node.label });

  // 5. visible text (for buttons and links)
  if (safeText.length > 0 && safeText.length <= 80 && ['button', 'a', 'summary'].includes(tagName)) {
    locators.push({ strategy: 'text', value: safeText });
  }

  // 6. CSS fallback (id preferred, then selectorHint if short)
  if (id) {
    locators.push({ strategy: 'css', value: `#${id}` });
  } else if (selectorHint && selectorHint.length <= 100) {
    locators.push({ strategy: 'css', value: selectorHint });
  }

  return locators;
}

// ── Purpose / interactionModel classification ────────────────────────────────
//
// Exploration-time, NON-INTERACTIVE classification of each kept node.
// Drives the new `actionCandidates` model in analysis-summary.json so that the
// QA scenario generator (and later the QA executor) knows:
//   - what each visible element is FOR (purpose)
//   - whether it requires post-click verification later (interactionModel)
//
// IMPORTANT: this classifier does NOT click, hover, or otherwise interact
// with the DOM. It looks only at static signals already collected in Phase 1
// (tag, text, href, classList, role, category, group).

const TEXT_RE = {
  scrollTop:  /(맨\s*위|최상단|위로\s*가|to\s*top|scroll\s*to\s*top|back\s*to\s*top|top$|↑)/i,
  authEntry:  /(로그인|회원가입|가입하기|sign\s?in|log\s?in|sign\s?up|register|가입)/i,
  authExit:   /(로그아웃|sign\s?out|log\s?out)/i,
  expandMore: /(더\s*보기|자세히|전체\s*보기|모두\s*보기|view\s*all|see\s*all|see\s*more|read\s*more|learn\s*more|more$)/i,
  modalClose: /(닫기|취소|close|cancel|×|✕)/i,
  prev:       /(이전|prev(ious)?|◀|◁|‹|<)/i,
  next:       /(다음|next|▶|▷|›|>)/i,
  support:    /(고객\s*센터|문의|도움말|support|help\b|faq|inquiry|contact)/i,
  pagination: /^\s*(\d{1,3}|\.{2,3}|first|last|처음|마지막)\s*$/i,
  download:   /(다운로드|download|받기|설치)/i,
};

const DOWNLOAD_HREF_RE = /\.(pdf|zip|rar|7z|tar|gz|exe|dmg|pkg|hwp|xlsx?|docx?|pptx?|csv|apk|ipa)(\?|$)/i;

function classHas(classList, re) {
  if (!Array.isArray(classList)) return false;
  for (const c of classList) {
    if (typeof c === 'string' && re.test(c)) return true;
  }
  return false;
}

function isExternal(href, pageHost) {
  if (!href || !pageHost) return false;
  if (!/^https?:\/\//i.test(href)) return false;
  try {
    const u = new URL(href);
    return u.hostname && u.hostname !== pageHost;
  } catch { return false; }
}

/**
 * Classify a node into a purpose-level semantic label and an interactionModel.
 * Pure static analysis — no DOM interaction required.
 *
 * @param {object} node     - raw Phase 1 node (tagName, text, role, href, classList, group, functionalCategory)
 * @param {string} pageHost - hostname of the analyzed page (for external-link detection)
 * @returns {{purpose: string|null, interactionModel: string}}
 */
function classifyPurpose(node, pageHost) {
  const cat       = node.functionalCategory ?? 'unknown';
  const tag       = (node.tagName ?? '').toLowerCase();
  const text      = (node.text ?? '').trim();
  const href      = node.href ?? '';
  const classList = node.classList ?? [];
  const group     = node.group ?? '';

  // ── Auth signals win first ────────────────────────────────────────────────
  if (TEXT_RE.authEntry.test(text)) {
    return { purpose: 'auth_entry', interactionModel: 'auth_required_action' };
  }
  if (cat === 'login') {
    return { purpose: 'auth_entry', interactionModel: 'auth_required_action' };
  }
  if (TEXT_RE.authExit.test(text)) {
    return { purpose: 'auth_action', interactionModel: 'auth_required_action' };
  }

  // ── Search ────────────────────────────────────────────────────────────────
  if (cat === 'search') {
    if (tag === 'input' || tag === 'textarea' || cat === 'input') {
      return { purpose: 'search_input', interactionModel: 'form_interaction' };
    }
    return { purpose: 'search_submit', interactionModel: 'form_interaction' };
  }
  if (cat === 'input' && /search|q\b|query/i.test(node.id ?? '')) {
    return { purpose: 'search_input', interactionModel: 'form_interaction' };
  }

  // ── Scroll-to-top ─────────────────────────────────────────────────────────
  if (TEXT_RE.scrollTop.test(text) || classHas(classList, /(^|[-_])(top|scroll-top|to-top|gotop)([-_]|$)/i)) {
    return { purpose: 'scroll_to_top', interactionModel: 'scroll_control' };
  }

  // ── Carousel prev/next ────────────────────────────────────────────────────
  const looksCarousel = classHas(classList, /(carousel|slider|slick|swiper|kakao-slider)/i) ||
                        /carousel|slider|swiper/i.test(group);
  if (looksCarousel || classHas(classList, /(^|[-_])(prev|next|arrow)([-_]|$)/i)) {
    if (TEXT_RE.prev.test(text) || classHas(classList, /(^|[-_])prev([-_]|$)/i)) {
      return { purpose: 'carousel_prev', interactionModel: 'deferred_dynamic_check' };
    }
    if (TEXT_RE.next.test(text) || classHas(classList, /(^|[-_])next([-_]|$)/i)) {
      return { purpose: 'carousel_next', interactionModel: 'deferred_dynamic_check' };
    }
  }

  // ── Pagination ────────────────────────────────────────────────────────────
  if (cat === 'pagination' || classHas(classList, /(pagination|paging|pager)/i)) {
    if (TEXT_RE.prev.test(text)) return { purpose: 'pagination_prev', interactionModel: 'static_navigation' };
    if (TEXT_RE.next.test(text)) return { purpose: 'pagination_next', interactionModel: 'static_navigation' };
    if (TEXT_RE.pagination.test(text)) return { purpose: 'pagination_next', interactionModel: 'static_navigation' };
  }

  // ── Modal open/close ──────────────────────────────────────────────────────
  if (cat === 'modal') {
    if (TEXT_RE.modalClose.test(text) || classHas(classList, /(close|dismiss)/i)) {
      return { purpose: 'modal_close', interactionModel: 'deferred_dynamic_check' };
    }
    return { purpose: 'modal_open', interactionModel: 'deferred_dynamic_check' };
  }

  // ── Tabs / accordions / dropdowns ────────────────────────────────────────
  if (cat === 'tab') {
    if (classHas(classList, /(accordion|collapse|expand)/i)) {
      return { purpose: 'accordion_toggle', interactionModel: 'deferred_dynamic_check' };
    }
    return { purpose: 'tab_switch', interactionModel: 'deferred_dynamic_check' };
  }
  if (cat === 'dropdown') {
    return { purpose: 'dropdown_toggle', interactionModel: 'deferred_dynamic_check' };
  }
  if (cat === 'button' && classHas(classList, /(accordion|collapse|expand|toggle)/i)) {
    return { purpose: 'accordion_toggle', interactionModel: 'deferred_dynamic_check' };
  }

  // ── Download ──────────────────────────────────────────────────────────────
  if (DOWNLOAD_HREF_RE.test(href) || (TEXT_RE.download.test(text) && /\.(pdf|zip|hwp|exe|dmg|apk)/i.test(href))) {
    return { purpose: 'download_link', interactionModel: 'static_navigation' };
  }

  // ── External link ─────────────────────────────────────────────────────────
  if (isExternal(href, pageHost)) {
    return { purpose: 'external_link', interactionModel: 'static_navigation' };
  }

  // ── Expand-more (still static if it just navigates to detail page) ───────
  if (TEXT_RE.expandMore.test(text)) {
    if (href && /^https?:|^\//.test(href)) {
      return { purpose: 'expand_more', interactionModel: 'static_navigation' };
    }
    return { purpose: 'expand_more', interactionModel: 'deferred_dynamic_check' };
  }

  // ── Support / help / FAQ ──────────────────────────────────────────────────
  if (TEXT_RE.support.test(text) || /support|help|faq/i.test(group)) {
    return { purpose: 'support_entry', interactionModel: 'static_navigation' };
  }

  // ── Footer navigation ─────────────────────────────────────────────────────
  if (group === 'footer') {
    return { purpose: 'footer_navigation', interactionModel: 'static_navigation' };
  }

  // ── Global / section navigation ───────────────────────────────────────────
  if (cat === 'nav' || group === 'header' || group === 'nav') {
    if (group === 'header' || cat === 'nav') {
      return { purpose: 'global_nav', interactionModel: 'static_navigation' };
    }
    return { purpose: 'section_nav', interactionModel: 'static_navigation' };
  }

  // ── Detail / content link ─────────────────────────────────────────────────
  if (cat === 'link' && href && /^https?:|^\//.test(href)) {
    return { purpose: 'detail_link', interactionModel: 'static_navigation' };
  }

  // ── Generic CTAs ──────────────────────────────────────────────────────────
  if (cat === 'button') {
    const heroLike = /hero|main|primary|cta|highlight/i.test(group) ||
                     classHas(classList, /(primary|hero|cta|main-btn)/i);
    if (heroLike) {
      return { purpose: 'primary_cta', interactionModel: 'static_action' };
    }
    return { purpose: 'secondary_cta', interactionModel: 'static_action' };
  }
  if (cat === 'form') {
    return { purpose: 'form_submit', interactionModel: 'form_interaction' };
  }
  if (cat === 'checkbox') {
    return { purpose: 'toggle_state', interactionModel: 'static_action' };
  }

  return { purpose: null, interactionModel: 'static_action' };
}

// ── Element projection ────────────────────────────────────────────────────────

function toCompactElement(node, pageHost) {
  const cat      = node.functionalCategory ?? 'unknown';
  const safeText = (node.text ?? '').trim();
  const { purpose, interactionModel } = classifyPurpose(node, pageHost);
  // Only include non-null, non-redundant fields
  const el = {
    id:               node.nodeId,
    category:         cat,
    tag:              node.tagName,
    actionType:       ACTION_TYPE[cat] ?? 'click',
    importance:       getImportance(cat),
    interactionModel,
    locators:         buildLocators(node),
    bbox:             node.bbox ?? null,
    x:                node.bbox?.x ?? null,
    y:                node.bbox?.y ?? null,
    width:            node.bbox?.width ?? null,
    height:           node.bbox?.height ?? null,
  };
  if (purpose)        el.purpose = purpose;
  if (safeText)       el.text    = safeText.slice(0, 120);
  if (node.href)      el.href    = node.href;
  if (node.type)      el.type    = node.type;
  if (node.role)      el.role    = node.role;
  if (node.group)     el.group   = node.group;
  return el;
}

function toCompactNode(node, pageHost) {
  const cat      = node.functionalCategory ?? 'unknown';
  const safeText = (node.text ?? '').trim();
  const { purpose, interactionModel } = classifyPurpose(node, pageHost);
  const compact = {
    id:               node.nodeId,
    category:         cat,
    tag:              node.tagName,
    role:             node.role ?? null,
    selectorHint:     node.selectorHint ?? null,
    group:            node.group ?? null,
    qaRelevant:       isQaRelevant(node),
    actionType:       ACTION_TYPE[cat] ?? 'click',
    importance:       getImportance(cat),
    interactionModel,
    locators:         buildLocators(node),
    bbox:             node.bbox ?? null,
    x:                node.bbox?.x ?? null,
    y:                node.bbox?.y ?? null,
    width:            node.bbox?.width ?? null,
    height:           node.bbox?.height ?? null,
  };
  if (purpose)        compact.purpose = purpose;
  if (safeText)       compact.text    = safeText.slice(0, 160);
  if (node.href)      compact.href    = node.href;
  if (node.type)      compact.type    = node.type;
  if (node.label)     compact.label   = node.label;
  if (node.placeholder) compact.placeholder = node.placeholder;
  return compact;
}

// ── Region grouping ──────────────────────────────────────────────────────────

/**
 * Group nodes by their layout `group` field, keeping only QA-relevant elements
 * per region. Returns a compact region summary per group.
 *
 * Repeated item groups (nav with 20 identical links, product grids, etc.) are
 * summarised: only 5 representative elements are kept, plus a totalCount.
 */
function buildRegions(allNodes) {
  const buckets = {};
  for (const node of allNodes) {
    const g = node.group ?? 'unknown';
    if (!buckets[g]) buckets[g] = [];
    buckets[g].push(node);
  }

  const regions = [];
  for (const [regionType, nodes] of Object.entries(buckets)) {
    const relevant = nodes.filter(isQaRelevant);
    if (relevant.length === 0) continue;

    // For large repeated groups, show only representative items
    const MAX_ITEMS = 8;
    const isLargeRepeated = relevant.length > MAX_ITEMS;
    const sample = isLargeRepeated ? relevant.slice(0, MAX_ITEMS) : relevant;

    regions.push({
      regionType,
      totalNodeCount:   nodes.length,
      keptElementCount: relevant.length,
      ...(isLargeRepeated ? { note: `Showing ${MAX_ITEMS} of ${relevant.length} kept elements` } : {}),
      elementIds: sample.map((n) => n.nodeId),
    });
  }

  return regions;
}

// ── Trigger result compaction ─────────────────────────────────────────────────

/**
 * Reduce trigger results to delta-only summaries.
 *
 * Excludes:
 *   - skipped triggers
 *   - successful triggers with no DOM change and no navigation
 *
 * Includes only what matters for QA:
 *   - summary text
 *   - delta element count + compact new elements
 *   - navigation if it occurred
 *   - auth signals
 *   - screenshot path (annotated preferred)
 */
function buildCompactTriggerResults(triggerResults) {
  const compact = [];

  for (const r of triggerResults) {
    if (r.status === 'skipped') continue;

    const hasNav   = r.navigationDetected;
    const hasAuth  = r.authDetected;
    const hasSamePageOutcome = r.domChanged || r.modalOpened || r.dropdownOpened || r.tabChanged ||
      (r.outcomeType && r.outcomeType !== 'no_observable_change');
    // Only count QA-relevant new elements (not raw mutation noise)
    const qaNewElements = (r.deltaLabelNodes ?? []).filter(isQaRelevant);
    const hasMeaningfulDelta = qaNewElements.length > 0;

    // Drop triggers with only raw mutations but no QA-relevant new elements
    // and no navigation/auth signal — pure animation/carousel noise
    if (!hasMeaningfulDelta && !hasNav && !hasAuth && !hasSamePageOutcome) continue;

    const newElements = qaNewElements
      .slice(0, 15)
      .map((n) => {
        const el = {
          id:       n.nodeId,
          category: n.functionalCategory ?? 'unknown',
          tag:      n.tagName,
          bbox:     n.bbox ?? null,
        };
        const t = (n.text ?? '').trim();
        if (t) el.text = t.slice(0, 80);
        return el;
      });

    const entry = {
      triggerId:       r.triggerId,
      status:          r.status,
      action:          r.action,
      summary:         r.summary,
      newElementCount: qaNewElements.length,
    };
    if (r.target?.nodeId) entry.targetNodeId = r.target.nodeId;
    if (r.target?.text) entry.targetText = r.target.text;
    if (r.target?.functionalCategory) entry.targetCategory = r.target.functionalCategory;
    if (r.outcomeType) entry.outcomeType = r.outcomeType;
    if (r.urlChangeKind) entry.urlChangeKind = r.urlChangeKind;
    if (r.routeChanged != null) entry.routeChanged = !!r.routeChanged;
    if (r.domChanged != null) entry.domChanged = !!r.domChanged;
    if (r.modalOpened != null) entry.modalOpened = !!r.modalOpened;
    if (r.dropdownOpened != null) entry.dropdownOpened = !!r.dropdownOpened;
    if (r.tabChanged != null) entry.tabChanged = !!r.tabChanged;
    if (newElements.length > 0) entry.newElements = newElements;
    if (hasNav) {
      entry.navigationDetected = true;
      if (r.navigatedToUrl) entry.navigatedToUrl = r.navigatedToUrl;
    }
    if (hasAuth) {
      entry.authDetected   = true;
      entry.authScore      = r.authScore ?? null;
      entry.authConfidence = r.authConfidence ?? null;
    }
    compact.push(entry);
  }

  return compact;
}

// ── Candidate URL list ────────────────────────────────────────────────────────

/**
 * Build lean next-candidate list from queue items.
 * Only includes fields needed for BFS planning and reporting.
 */
function buildCompactCandidates(queueItems) {
  // Drop duplicates/already-analyzed — not useful for QA planning
  const SKIP_DECISIONS = new Set(['skip_duplicate_path', 'skip_already_analyzed']);
  return queueItems
    .filter((item) => !SKIP_DECISIONS.has(item.enqueueDecision))
    .map((item) => ({
      url:          item.targetUrl,
      normalizedPath: item.normalizedPath ?? null,
      decision:     item.enqueueDecision,
      reason:       item.enqueueReason ?? item.skipReason ?? null,
      authRequired: item.enqueueDecision === 'hold_auth_required' ||
                    item.preflight?.reachabilityClass === 'auth_required' ||
                    item.preflight?.reachabilityClass === 'user_input_required',
    }));
}

// ── Warnings ─────────────────────────────────────────────────────────────────

function buildWarnings({ analysisQualityNote, evaluateDegradation, screenshotDomUrlDrift, phase1QualityState, stabilizationWarnings }) {
  const warnings = [];

  if (analysisQualityNote) {
    warnings.push(analysisQualityNote);
  }
  if (phase1QualityState && phase1QualityState !== 'analyzed_successfully') {
    warnings.push(`Phase 1 quality: ${phase1QualityState}`);
  }
  if (screenshotDomUrlDrift) {
    warnings.push(`URL drift: ${screenshotDomUrlDrift}`);
  }
  if (evaluateDegradation) {
    for (const [step, info] of Object.entries(evaluateDegradation)) {
      if (info?.degraded) {
        warnings.push(`evaluate degraded at '${step}': ${info.reason ?? 'unknown'}`);
      }
    }
  }
  if (Array.isArray(stabilizationWarnings)) {
    for (const w of stabilizationWarnings) {
      if (typeof w === 'string') warnings.push(w);
    }
  }

  // Deduplicate
  return [...new Set(warnings)].filter(Boolean);
}

// ── Metrics ───────────────────────────────────────────────────────────────────

/**
 * Build the page-readiness section for the compact report.
 *
 * Currently only surfaces the intro-overlay descriptor produced by
 * introOverlayDetector. Adding more readiness signals later (e.g. heavy
 * lazy-loaded hero images, pending CAPTCHAs) should be done here so AI
 * scenario consumers have a single, stable place to look.
 *
 * @param {object|null|undefined} introOverlay
 * @returns {object}
 */
function buildPageReadiness(introOverlay) {
  if (!introOverlay || !introOverlay.present) {
    return {
      introOverlay: { present: false },
      requiresWaitBeforeAssertions: false,
    };
  }
  return {
    introOverlay: {
      present:           true,
      type:              introOverlay.type ?? null,
      src:               introOverlay.src ?? null,
      coverage:          introOverlay.coverage ?? null,
      durationSec:       introOverlay.durationSec ?? null,
      autoplay:          introOverlay.autoplay ?? null,
      loop:              introOverlay.loop ?? null,
      hasEndedListener:  introOverlay.hasEndedListener ?? null,
      skipHints:         introOverlay.skipHints ?? [],
      recommendedAction: introOverlay.recommendedAction ?? 'wait-ended',
      recommendedWaitMs: introOverlay.recommendedWaitMs ?? null,
      // Free-form note for AI consumers — explains what to do.
      note:
        'Page mounts a full-screen intro overlay during initial load. ' +
        'QA scenarios for this page MUST start with a step that waits for ' +
        'the intro to clear (e.g. wait_intro / click skip button) before ' +
        'asserting anything in the DOM, otherwise the DOM will look empty.',
    },
    requiresWaitBeforeAssertions: true,
  };
}

function buildMetrics({
  rawNodeCount,
  compactElementCount,
  droppedFromCompact,
  compactRegionCount,
  rawTriggerCount,
  compactTriggerCount,
  candidateCount,
  outputMode,
}) {
  return {
    outputMode,
    rawNodeCount,
    compactElementCount,
    droppedNodeCount:          droppedFromCompact,
    compactRegionCount,
    rawTriggerCount,
    compactTriggerResultCount: compactTriggerCount,
    candidateCount,
    estimatedReductionRatio:   rawNodeCount > 0
      ? Math.round((1 - compactElementCount / rawNodeCount) * 100) + '%'
      : null,
  };
}

// ── Main builder ─────────────────────────────────────────────────────────────

/**
 * Build the compact QA-oriented final report.
 *
 * All runtime variables are passed in explicitly so this function remains
 * pure and testable without Playwright context.
 *
 * @param {object} p
 * @returns {object}  compact final-report
 */
export function buildCompactReport({
  // Identifiers
  jobId,
  startedAt,
  finishedAt,
  currentPageStatus,
  outputMode,

  // Page identity
  originalUrl,
  requestUrl,
  finalUrl,
  rootHost,
  requestHost = null,
  scopeException = null,
  finalRenderedHost = null,
  finalRenderedAllowed = null,
  pageMeta,
  inputIdentity,
  inputNode,
  inputNodeCreated,

  // Phase 1 data
  allNodes,
  allCandidates,
  triggerResults,
  authGatedDiscoveries,
  phase1Summary,

  // Quality / stability signals
  finalQuality,
  analysisQualityNote,
  evaluateDegradation,
  screenshotCapturedAtUrl,
  staticNodesExtractedAtUrl,
  postAuthMode,
  analysisRetryAttempted,
  analysisRetrySucceeded,
  liteExtractionUsed,
  locatorFallbackExtractionUsed = false,
  cdpSnapshotExtractionUsed = false,
  stabResult,
  introOverlay,

  // Phase 3 data
  queueItems,
  queueReadyCount,
  holdCount,
  skippedCount,

  // Graph / crawl metadata
  graphNodeCreatedCount,
  graphEdgeCreatedCount,

  // Output helpers
  jobDirName,
  toRelPath,
}) {
  // ── Derived signals ────────────────────────────────────────────────────────
  const screenshotDomUrlDrift =
    screenshotCapturedAtUrl && staticNodesExtractedAtUrl &&
    screenshotCapturedAtUrl !== staticNodesExtractedAtUrl
      ? `screenshot@${screenshotCapturedAtUrl} vs DOM@${staticNodesExtractedAtUrl}`
      : null;

  // ── Build compact data ─────────────────────────────────────────────────────
  const pageHost        = inputIdentity?.hostname ?? null;
  const keptNodes       = allNodes.filter(isQaRelevant);
  const droppedCount    = allNodes.length - keptNodes.length;
  const compactNodes    = allNodes.map((n) => toCompactNode(n, pageHost));
  const compactElements = keptNodes.map((n) => toCompactElement(n, pageHost));
  const compactRegions  = buildRegions(allNodes);
  const compactTriggers = buildCompactTriggerResults(triggerResults);
  const compactCandidates = buildCompactCandidates(queueItems);

  const warnings = buildWarnings({
    analysisQualityNote,
    evaluateDegradation,
    screenshotDomUrlDrift,
    phase1QualityState: finalQuality.phase1QualityState,
    stabilizationWarnings: stabResult?.warnings,
  });

  const metrics = buildMetrics({
    outputMode,
    rawNodeCount:         allNodes.length,
    compactElementCount:  compactElements.length,
    droppedFromCompact:   droppedCount,
    compactRegionCount:   compactRegions.length,
    rawTriggerCount:      triggerResults.length,
    compactTriggerCount:  compactTriggers.length,
    candidateCount:       compactCandidates.length,
  });

  // ── Assemble report ────────────────────────────────────────────────────────
  return {
    jobId,
    startedAt,
    finishedAt,
    outputMode,

    // ── Page identity ─────────────────────────────────────────────────────────
    page: {
      finalUrl,
      title:          pageMeta.title ?? null,
      hostname:       inputIdentity.hostname,
      normalizedPath: inputIdentity.normalizedPath,
      status:         currentPageStatus,
      authContextUsed: postAuthMode,
      screenshots: {
        baseline:          toRelPath('outputs', jobDirName, 'baseline.png'),
        baselineAnnotated: toRelPath('outputs', jobDirName, 'baseline-annotated.png'),
      },
    },

    scope: {
      rootHost,
      requestHost: requestHost ?? pageHost,
      requestAllowed: true,
      scopeException,
      finalRenderedHost: finalRenderedHost ?? pageHost,
      finalRenderedAllowed: finalRenderedAllowed ?? pageHost === rootHost,
      stopReason: null,
    },

    // ── Page readiness signals (intro overlays, splash screens) ─────────────
    // QA scenario generators MUST consult this before emitting steps. If
    // `introOverlay.present` is true, the very first step of every scenario
    // for this page should wait for the intro to clear (action: wait_intro)
    // before any assertion is attempted, otherwise the DOM will look empty.
    pageReadiness: buildPageReadiness(introOverlay),

    // ── Meaningful layout regions (grouped) ──────────────────────────────────
    regions: compactRegions,

    // ── All extracted DOM nodes with coordinates for debugging / visual mapping ─
    nodes: compactNodes,

    // ── QA-relevant interactive elements ─────────────────────────────────────
    elements: compactElements,

    // ── Trigger delta results (only meaningful changes) ──────────────────────
    triggerResults: compactTriggers,

    // ── Auth-gated discoveries from trigger navigation ────────────────────────
    ...(authGatedDiscoveries.length > 0 ? {
      authGatedDiscoveries: authGatedDiscoveries.map((d) => ({
        triggerId:        d.triggerId,
        targetUrl:        d.targetUrl,
        navigationStatus: d.navigationStatus,
        authScore:        d.authScore,
        requiresAuth:     d.requiresAuth,
      })),
    } : {}),

    // ── Next URL candidates for BFS planning ─────────────────────────────────
    nextCandidates: compactCandidates,

    // ── Warnings and quality signals ─────────────────────────────────────────
    warnings,

    // ── Reduction metrics ─────────────────────────────────────────────────────
    metrics,

    // ── Internal BFS / crawl metadata (not for QA consumption) ──────────────
    // This section is read by crawlRunner.js and route handlers to drive BFS.
    // It is kept compact but structurally stable.
    _crawl: {
      originalUrl,
      requestUrl,
      rootHost,
      inputPage: {
        requestUrl,
        finalUrl,
        nodeId:           inputNode.nodeId,
        dedupKey:         inputIdentity.dedupKey,
        normalizedPath:   inputIdentity.normalizedPath,
        displayPath:      inputIdentity.displayPath ?? inputIdentity.normalizedPath,
        graphNodeCreated: inputNodeCreated,
      },
      queueReadyCount,
      holdCount,
      skippedCount,
      graphUpdate: {
        inputNodeCreated,
        candidateNodeCreated: graphNodeCreatedCount,
        graphEdgeCreatedCount,
      },
      phase1Summary: {
        rawNodeCount:             phase1Summary.rawNodeCount,
        triggerCandidateCount:    phase1Summary.triggerCandidateCount,
        triggerExecutedCount:     phase1Summary.triggerExecutedCount,
        changedTriggerCount:      phase1Summary.changedTriggerCount,
        navigatedAwayCount:       phase1Summary.navigatedAwayCount,
        authDetectedTriggerCount: phase1Summary.authDetectedTriggerCount,
        triggerMetrics:           phase1Summary.triggerMetrics ?? phase1Summary.triggerPerformance ?? null,
        analysisRetryAttempted,
        analysisRetrySucceeded,
        liteExtractionUsed,
        locatorFallbackExtractionUsed,
        cdpSnapshotExtractionUsed,
      },
    },
  };
}

// ── Scenario brief (M2) ──────────────────────────────────────────────────────
//
// AI 시나리오 생성기에 전달할 초경량 brief 산출물.
//
// 설계 원칙 (REVISED):
//   - 탐색 단계는 안전한 navigation/discovery action 만 짧게 검증한다.
//   - brief 는 "이 페이지에서 무엇을 테스트할 가치가 있는가" 와
//     "어떤 상호작용으로 어떤 결과가 관찰/예상되는가" 를 알려준다.
//   - 데이터 변경 가능성이 있는 기능은 자동 생성 안전성에서 제외한다.
//
// 새로운 핵심 출력 = `actionCandidates`
//   각 후보는 다음을 기술한다:
//     - 어떤 visible element 인가 (nodeId / category / text / group)
//     - 어떤 의도의 액션인가 (purpose, e.g. global_nav, search_submit, accordion_toggle)
//     - 어떤 모델로 처리해야 하는가 (interactionModel)
//     - 시나리오 생성 힌트 (scenarioHints)
//     - 기대 검증 힌트 (assertionHints)
//     - 직접 navigational 인 경우 targetUrl
//
// `functionalPaths` 는 actionCandidates 를 시나리오 생성 가능한 경로 단위로
// 정규화한 primary handoff 이다.

const BRIEF_TOP_PER_CATEGORY  = 5;
const BRIEF_TOP_CANDIDATES    = 8;
const BRIEF_TOP_ACTIONS       = 40;
const BRIEF_VERSION           = '2.2';

// ── Candidate-level confidence scoring ───────────────────────────────────────
//
// These constants and helpers decide how trustworthy each actionCandidate is
// for downstream scenario generation.
//
// High-risk purposes: misclassification here causes bad scenarios.
// A candidate whose evidence is only a CSS class or weak text gets a low
// score and is flagged so downstream AI does NOT auto-generate from it.
const HIGH_RISK_PURPOSES = new Set([
  'auth_entry', 'auth_action',
  'scroll_to_top',
  'search_input', 'search_submit',
  'modal_open',
  'carousel_next', 'carousel_prev',
]);

// Strictly anchored auth text — brand names and vague copy do NOT qualify
const STRONG_AUTH_RE = /^(\ub85c\uadf8\uc778|\ud68c\uc6d0\uac00\uc785|\uac00\uc785\ud558\uae30|sign\s?in|log\s?in|sign\s?up|register|\ub85c\uadf8\uc544\uc6c3|sign\s?out|log\s?out)$/i;

// Visible text that is clearly a scroll-to-top label
const STRONG_SCROLL_RE = /(\ub9e8\s*\uc704|\ucd5c\uc0c1\ub2e8|\uc704\ub85c\s*\uac00|to\s*top|scroll\s*to\s*top|back\s*to\s*top|\u2191|^top$)/i;

/**
 * Score an action candidate element's confidence.
 * Returns { score: 0..1, basis: string }
 *
 * Score semantics:
 *   >= 0.85 -> strong evidence (text + href / text + category both match)
 *   0.65-0.84 -> medium evidence (category match, reasonable text)
 *   0.40-0.64 -> weak evidence (class-only or partial text)
 *   < 0.40 -> very weak (purpose derived from class alone, no text)
 */
function scoreCandidateConfidence(el) {
  const text    = (el.text    ?? '').trim();
  const purpose = el.purpose  ?? '';
  const href    = el.href     ?? '';
  const cat     = el.category ?? '';
  const model   = el.interactionModel ?? '';

  // ── Auth: only strong if text clearly says login/signup/logout ─────────
  if (purpose === 'auth_entry' || purpose === 'auth_action') {
    if (STRONG_AUTH_RE.test(text))          return { score: 0.95, basis: 'strong_text_match' };
    if (text.length > 0 && text.length < 40) return { score: 0.55, basis: 'weak_text_match' };
    return                                         { score: 0.30, basis: 'category_only' };
  }

  // ── Scroll-to-top: strong only when text matches, not just CSS class ───
  if (purpose === 'scroll_to_top') {
    if (STRONG_SCROLL_RE.test(text)) return { score: 0.90, basis: 'strong_text_match' };
    return                                  { score: 0.35, basis: 'class_only_match' };
  }

  // ── Carousel: nearly always no text — very weak without explicit label ─
  if (purpose === 'carousel_next' || purpose === 'carousel_prev') {
    if (text.length > 0) return { score: 0.60, basis: 'text_and_class_match' };
    return                      { score: 0.30, basis: 'class_only_match' };
  }

  // ── Search: moderate when classified by category, weaker by id pattern ─
  if (purpose === 'search_input' || purpose === 'search_submit') {
    if (cat === 'search')  return { score: 0.72, basis: 'category_match' };
    return                        { score: 0.45, basis: 'id_pattern_match' };
  }

  // ── Modal: relies on category; text improves confidence ───────────────
  if (purpose === 'modal_open' || purpose === 'modal_close') {
    if (text.length > 0) return { score: 0.72, basis: 'category_and_text' };
    return                      { score: 0.50, basis: 'category_only' };
  }

  // ── Navigation with real href + short label = high confidence ─────────
  if (
    (purpose === 'global_nav' || purpose === 'section_nav' || purpose === 'detail_link'
      || purpose === 'footer_navigation' || purpose === 'support_entry') &&
    href && text.length > 0 && text.length < 60
  ) {
    return { score: 0.90, basis: 'href_and_text_match' };
  }

  // ── expand_more: text-pattern-based ───────────────────────────────────
  if (purpose === 'expand_more') {
    if (text.length > 0) return { score: 0.85, basis: 'text_pattern_match' };
    return                      { score: 0.50, basis: 'class_match' };
  }

  // ── Download: strong if href matches, moderate if text-only ──────────
  if (purpose === 'download_link') {
    if (/\.(pdf|zip|hwp|xlsx?|docx?|pptx?|exe|dmg|apk)/i.test(href)) {
      return { score: 0.92, basis: 'href_extension_match' };
    }
    if (text.length > 0) return { score: 0.70, basis: 'text_pattern_match' };
    return                      { score: 0.40, basis: 'category_only' };
  }

  // ── External link: href is the signal ─────────────────────────────────
  if (purpose === 'external_link') {
    if (href && text.length > 0) return { score: 0.88, basis: 'href_and_text_match' };
    return                              { score: 0.55, basis: 'href_only' };
  }

  // ── Deferred dynamic: text helps, category is the baseline ───────────
  if (model === 'deferred_dynamic_check') {
    if (text.length > 0) return { score: 0.72, basis: 'text_and_category_match' };
    return                      { score: 0.45, basis: 'category_only' };
  }

  // ── Generic fallback ──────────────────────────────────────────────────
  if (text.length > 0) return { score: 0.75, basis: 'text_and_category_match' };
  return                      { score: 0.50, basis: 'category_only' };
}

// purpose → scenarioHints
const SCENARIO_HINTS = {
  global_nav:        ['header_navigation'],
  section_nav:       ['header_navigation'],
  footer_navigation: ['footer_navigation'],
  support_entry:     ['support_navigation'],
  auth_entry:        ['auth_entry_flow'],
  auth_action:       ['auth_entry_flow'],
  search_input:      ['search_flow'],
  search_submit:     ['search_flow'],
  detail_link:       ['content_discovery'],
  expand_more:       ['content_discovery'],
  download_link:     ['content_discovery'],
  external_link:     ['external_navigation'],
  primary_cta:       ['hero_banner_interaction'],
  secondary_cta:     ['cta_interaction'],
  tab_switch:        ['interaction_state_change'],
  accordion_toggle:  ['interaction_state_change'],
  dropdown_toggle:   ['interaction_state_change'],
  modal_open:        ['interaction_state_change'],
  modal_close:       ['interaction_state_change'],
  carousel_next:     ['interaction_state_change'],
  carousel_prev:     ['interaction_state_change'],
  pagination_next:   ['pagination_navigation'],
  pagination_prev:   ['pagination_navigation'],
  scroll_to_top:     ['scroll_navigation'],
  form_submit:       ['form_flow'],
  toggle_state:      ['form_flow'],
};

// purpose → assertionHints (what QA execution should later verify)
const ASSERTION_HINTS = {
  global_nav:        ['url_changed', 'page_title_changed'],
  section_nav:       ['url_changed', 'page_title_changed'],
  footer_navigation: ['url_changed'],
  support_entry:     ['url_changed', 'page_title_changed'],
  auth_entry:        ['auth_redirected', 'url_changed'],
  auth_action:       ['auth_redirected'],
  search_input:      [],
  search_submit:     ['url_changed', 'visible_content_changed'],
  detail_link:       ['url_changed'],
  expand_more:       ['visible_content_changed'],
  download_link:     ['download_started'],
  external_link:     ['url_changed'],
  primary_cta:       ['visible_content_changed'],
  secondary_cta:     ['visible_content_changed'],
  tab_switch:        ['tab_content_changed'],
  accordion_toggle:  ['region_expanded'],
  dropdown_toggle:   ['dropdown_opened'],
  modal_open:        ['modal_opened'],
  modal_close:       ['modal_closed'],
  carousel_next:     ['slide_index_changed'],
  carousel_prev:     ['slide_index_changed'],
  pagination_next:   ['url_changed', 'visible_content_changed'],
  pagination_prev:   ['url_changed', 'visible_content_changed'],
  scroll_to_top:     ['scroll_position_changed'],
  form_submit:       ['url_changed', 'visible_content_changed'],
  toggle_state:      ['form_state_changed'],
};

// Categories that represent assertion targets only (not actions). Headings.
const ASSERTION_ONLY_CATEGORIES = new Set(['heading']);

// Priority weights for action ordering
const PURPOSE_PRIORITY = {
  auth_entry: 10, search_submit: 9, search_input: 9, primary_cta: 9,
  global_nav: 8, modal_open: 8, tab_switch: 7, accordion_toggle: 7,
  pagination_next: 7, expand_more: 6, dropdown_toggle: 6, detail_link: 6,
  carousel_next: 5, carousel_prev: 5, secondary_cta: 5,
  support_entry: 5, footer_navigation: 4, external_link: 4,
  scroll_to_top: 2, modal_close: 2, pagination_prev: 4, download_link: 5,
  auth_action: 6, form_submit: 8, toggle_state: 5,
};

const IMPORTANCE_WEIGHT = { high: 3, medium: 2, low: 1 };

function priorityOf(el) {
  return (PURPOSE_PRIORITY[el.purpose] ?? 0) + (IMPORTANCE_WEIGHT[el.importance] ?? 0);
}

/**
 * Project a compact element into an actionCandidate suitable for AI scenario
 * generation. Skips elements that have no meaningful purpose (purely
 * structural or assertion-only).
 *
 * @param {object} el - compact element from toCompactElement
 * @returns {object|null}
 */
function toActionCandidate(el) {
  if (!el || !el.purpose) return null;
  if (ASSERTION_ONLY_CATEGORIES.has(el.category)) return null;

  const { score, basis } = scoreCandidateConfidence(el);
  const isHighRisk           = HIGH_RISK_PURPOSES.has(el.purpose);
  const autoScenarioEligible = score >= 0.65;
  const reviewNeeded         = isHighRisk && score < 0.65;
  const exclusionReason      =
    !autoScenarioEligible
      ? (score < 0.40
          ? 'very_low_confidence_no_text_or_class_only'
          : (isHighRisk
              ? `weak_evidence_for_high_risk_purpose:${el.purpose}`
              : 'below_threshold_for_auto_generation'))
      : undefined;

  const candidate = {
    nodeId:               el.id,
    category:             el.category,
    purpose:              el.purpose,
    actionType:            el.actionType ?? 'click',
    importance:           el.importance ?? 'low',
    interactionModel:     el.interactionModel ?? 'static_action',
    scenarioHints:        SCENARIO_HINTS[el.purpose] ?? [],
    assertionHints:       ASSERTION_HINTS[el.purpose] ?? [],
    // ── confidence signals (Part 3-4 of brief gating) ──
    candidateConfidence:  Math.round(score * 100) / 100,
    confidenceBasis:      basis,
    autoScenarioEligible,
  };
  if (el.tag)                                  candidate.tag       = el.tag;
  if (el.role)                                 candidate.role      = el.role;
  if (el.type)                                 candidate.inputType = el.type;
  if (el.text)                                 candidate.text      = el.text;
  if (el.group)                                candidate.group     = el.group;
  if (el.href && /^https?:|^\//.test(el.href)) candidate.targetUrl = el.href;
  if (reviewNeeded)      candidate.reviewNeeded     = true;
  if (exclusionReason)   candidate.exclusionReason  = exclusionReason;
  return candidate;
}

/**
 * Build assertion-target list (h1/h2/h3 etc.) for QA scenarios.
 */
function toAssertionTarget(el) {
  if (!el || !ASSERTION_ONLY_CATEGORIES.has(el.category)) return null;
  if (!el.text) return null;
  return {
    nodeId:     el.id,
    category:   el.category,
    tag:        el.tag,
    text:       el.text,
    importance: el.importance ?? 'low',
  };
}

const DATA_MUTATION_PURPOSES = new Set([
  'auth_action',
  'form_submit',
]);

const DATA_MUTATION_TEXT_RE = /(삭제|탈퇴|결제|구매|주문|취소|저장|생성|등록|제출|보내기|수정|변경|승인|반려|delete|remove|withdraw|pay|payment|purchase|buy|order|cancel|save|create|submit|send|update|modify|approve|reject)/i;

function addRuntimeContext(item, authMode, storageStateApplied) {
  return {
    ...item,
    authMode,
    storageStateApplied,
  };
}

function compactPageRef(page, authMode, storageStateApplied) {
  return {
    url: page?.finalUrl ?? page?.url ?? null,
    normalizedPath: page?.normalizedPath ?? null,
    title: page?.title ?? null,
    authMode,
    storageStateApplied,
  };
}

function buildTriggerLookup(triggerResults) {
  const byNodeId = new Map();
  const byText = new Map();
  for (const trigger of triggerResults || []) {
    if (!trigger || typeof trigger !== 'object') continue;
    if (trigger.targetNodeId && !byNodeId.has(trigger.targetNodeId)) {
      byNodeId.set(trigger.targetNodeId, trigger);
    }
    const text = normalizeBriefText(trigger.targetText);
    if (text && !byText.has(text)) byText.set(text, trigger);
  }
  return { byNodeId, byText };
}

function findObservedTrigger(candidate, triggerLookup) {
  if (!candidate || !triggerLookup) return null;
  if (candidate.nodeId && triggerLookup.byNodeId.has(candidate.nodeId)) {
    return triggerLookup.byNodeId.get(candidate.nodeId);
  }
  const text = normalizeBriefText(candidate.text);
  if (text && triggerLookup.byText.has(text)) return triggerLookup.byText.get(text);
  return null;
}

function normalizeBriefText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function describeInteraction(candidate) {
  const purpose = candidate.purpose ?? '';
  const category = candidate.category ?? '';
  const tag = String(candidate.tag ?? '').toLowerCase();
  const nodeId = candidate.nodeId ?? null;

  if (purpose === 'search_input') {
    return {
      primaryAction: 'fill',
      sequence: [
        { type: 'fill', targetNodeId: nodeId, dataKey: 'searchQuery' },
        { type: 'press', targetNodeId: nodeId, key: 'Enter' },
      ],
      inputRequired: true,
      suggestedData: { searchQuery: candidate.text || '테스트' },
    };
  }

  if (category === 'dropdown' && tag === 'select') {
    return {
      primaryAction: 'select',
      sequence: [{ type: 'select', targetNodeId: nodeId, valueSource: 'options[].value' }],
      inputRequired: true,
    };
  }

  if (category === 'checkbox' || purpose === 'toggle_state') {
    return {
      primaryAction: 'check',
      sequence: [{ type: 'check', targetNodeId: nodeId }],
      inputRequired: false,
    };
  }

  const primaryAction = candidate.actionType === 'navigate' ? 'click' : (candidate.actionType ?? 'click');
  return {
    primaryAction,
    sequence: [{ type: primaryAction, targetNodeId: nodeId }],
    inputRequired: primaryAction === 'fill' || primaryAction === 'select',
  };
}

function describeFunctionalOutcome(candidate, observedTrigger, page) {
  if (observedTrigger) {
    return {
      source: 'observed_safe_probe',
      kind: observedTrigger.outcomeType ?? outcomeKindFromTriggerStatus(observedTrigger.status),
      status: observedTrigger.status,
      summary: observedTrigger.summary ?? null,
      urlChanged: observedTrigger.navigationDetected === true,
      routeChanged: observedTrigger.routeChanged === true,
      domChanged: observedTrigger.domChanged === true || (observedTrigger.newElementCount ?? 0) > 0,
      modalOpened: observedTrigger.modalOpened === true,
      dropdownOpened: observedTrigger.dropdownOpened === true,
      tabChanged: observedTrigger.tabChanged === true,
      targetUrl: observedTrigger.navigatedToUrl ?? candidate.targetUrl ?? null,
      urlChangeKind: observedTrigger.urlChangeKind ?? null,
      assertionHints: candidate.assertionHints ?? [],
    };
  }

  const purpose = candidate.purpose ?? '';
  const model = candidate.interactionModel ?? '';
  const targetUrl = candidate.targetUrl ?? null;

  if (targetUrl) {
    return {
      source: 'static_target_url',
      kind: targetUrlLooksExternal(targetUrl, page?.hostname) ? 'external_navigation' : 'route_navigation',
      targetUrl,
      urlChanged: true,
      routeChanged: true,
      domChanged: false,
      assertionHints: candidate.assertionHints ?? [],
    };
  }

  if (purpose === 'search_input' || purpose === 'search_submit') {
    return {
      source: 'static_interaction_model',
      kind: 'search_results_after_enter',
      targetUrl: null,
      urlChanged: null,
      routeChanged: null,
      domChanged: true,
      assertionHints: candidate.assertionHints?.length ? candidate.assertionHints : ['visible_content_changed'],
    };
  }

  const dynamicKindByPurpose = {
    modal_open: 'modal_opened',
    modal_close: 'modal_closed',
    tab_switch: 'tab_content_changed',
    accordion_toggle: 'region_expanded',
    dropdown_toggle: 'dropdown_opened',
    carousel_next: 'slide_changed',
    carousel_prev: 'slide_changed',
    expand_more: 'visible_content_changed',
  };

  if (model === 'deferred_dynamic_check' || dynamicKindByPurpose[purpose]) {
    return {
      source: 'static_interaction_model',
      kind: dynamicKindByPurpose[purpose] ?? 'same_page_content_changed',
      targetUrl: null,
      urlChanged: false,
      routeChanged: false,
      domChanged: true,
      assertionHints: candidate.assertionHints ?? [],
    };
  }

  return {
    source: 'static_interaction_model',
    kind: 'same_page_action',
    targetUrl: null,
    urlChanged: false,
    routeChanged: false,
    domChanged: false,
    assertionHints: candidate.assertionHints ?? [],
  };
}

function outcomeKindFromTriggerStatus(status) {
  switch (status) {
    case 'navigated_to_login_same_host':
    case 'navigated_to_login_auth_host':
      return 'auth_gate_navigation';
    case 'navigated_to_in_scope_page':
      return 'route_navigation';
    case 'navigated_out_of_scope':
      return 'external_navigation';
    case 'navigated_to_unknown':
      return 'unknown_navigation';
    case 'success':
      return 'same_page_action';
    default:
      return 'unverified_action';
  }
}

function targetUrlLooksExternal(targetUrl, pageHost) {
  if (!targetUrl || !pageHost) return false;
  try {
    const parsed = new URL(targetUrl, `https://${pageHost}`);
    return parsed.hostname && parsed.hostname !== pageHost;
  } catch {
    return false;
  }
}

function assessFunctionalPathSafety(candidate, outcome) {
  const text = candidate.text ?? '';
  const purpose = candidate.purpose ?? '';
  const mutationRisk = DATA_MUTATION_PURPOSES.has(purpose) || DATA_MUTATION_TEXT_RE.test(text);
  const noObservableOutcome = !outcome.kind || ['same_page_action', 'no_observable_change', 'unverified_action'].includes(outcome.kind);
  const hasExecutableOutcome = !noObservableOutcome || outcome.domChanged || outcome.urlChanged || outcome.routeChanged;
  const safeForAutoScenario = candidate.autoScenarioEligible === true && !mutationRisk && hasExecutableOutcome;
  const reasons = [];
  if (!candidate.autoScenarioEligible) reasons.push(candidate.exclusionReason ?? 'candidate_not_auto_eligible');
  if (mutationRisk) reasons.push('possible_data_mutation_or_session_change');
  if (!hasExecutableOutcome) reasons.push('no_observable_outcome_for_assertion');
  if (outcome.kind === 'external_navigation') reasons.push('requires_popup_or_external_navigation_guard');
  return {
    safeForAutoScenario,
    dataMutationRisk: mutationRisk,
    requiresPopupHandling: outcome.kind === 'external_navigation',
    confidence: candidate.candidateConfidence ?? null,
    reason: reasons.length ? reasons.join(';') : 'safe_discovery_path',
  };
}

function buildFunctionalPaths({ page, actionCandidates, triggerResults, authMode, storageStateApplied }) {
  const triggerLookup = buildTriggerLookup(triggerResults);
  const sourcePage = compactPageRef(page, authMode, storageStateApplied);

  return actionCandidates.map((candidate, index) => {
    const observedTrigger = findObservedTrigger(candidate, triggerLookup);
    const interaction = describeInteraction(candidate);
    const outcome = describeFunctionalOutcome(candidate, observedTrigger, page);
    const safety = assessFunctionalPathSafety(candidate, outcome);
    return {
      pathId: `fp-${String(index + 1).padStart(3, '0')}`,
      authMode,
      storageStateApplied,
      sourcePage,
      feature: {
        nodeId: candidate.nodeId,
        text: candidate.text ?? null,
        category: candidate.category ?? null,
        purpose: candidate.purpose ?? null,
        group: candidate.group ?? null,
      },
      interaction,
      outcome,
      safety,
      evidence: {
        candidateConfidence: candidate.candidateConfidence ?? null,
        confidenceBasis: candidate.confidenceBasis ?? null,
        observedByProbe: !!observedTrigger,
        triggerId: observedTrigger?.triggerId ?? null,
        interactionModel: candidate.interactionModel ?? null,
        scenarioHints: candidate.scenarioHints ?? [],
        assertionHints: candidate.assertionHints ?? [],
      },
    };
  }).sort((a, b) => {
    if (a.safety.safeForAutoScenario !== b.safety.safeForAutoScenario) {
      return a.safety.safeForAutoScenario ? -1 : 1;
    }
    return (b.safety.confidence ?? 0) - (a.safety.confidence ?? 0);
  });
}

/**
 * Build a minimal analysis-summary.json suitable for direct AI consumption.
 * Pure function over an already-built compact report.
 *
 * @param {object} compactReport — output of buildCompactReport
 * @returns {object} brief
 */
export function buildAnalysisSummary(compactReport) {
  const elements = Array.isArray(compactReport.elements) ? compactReport.elements : [];
  const pageAuthMode = compactReport.page?.authContextUsed ? 'authenticated' : 'anonymous';
  const storageStateApplied = pageAuthMode === 'authenticated';

  // ── Legacy `elements` field (kept for backward compatibility) ───────────
  // 카테고리별 대표 N개. 새로운 소비자는 actionCandidates / assertionTargets 를
  // 사용하면 된다.
  const byCategory = new Map();
  for (const el of elements) {
    const cat = el.category ?? 'unknown';
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat).push(el);
  }
  const briefElements = [];
  for (const [cat, group] of byCategory) {
    group.sort((a, b) => (IMPORTANCE_WEIGHT[b.importance] ?? 0) - (IMPORTANCE_WEIGHT[a.importance] ?? 0));
    for (const el of group.slice(0, BRIEF_TOP_PER_CATEGORY)) {
      const entry = {
        nodeId:     el.id         ?? null,
        category:   cat,
        importance: el.importance ?? null,
        authMode:   pageAuthMode,
        storageStateApplied,
      };
      if (el.text)    entry.text    = el.text;
      if (el.purpose) entry.purpose = el.purpose;
      briefElements.push(entry);
    }
  }

  // ── NEW: actionCandidates ────────────────────────────────────────────────
  // 의미 있는 인터랙션 후보만 추출. 동적 검증은 하지 않으며 분류만 한다.
  const actionCandidates = elements
    .map(toActionCandidate)
    .filter(Boolean)
    .map((candidate) => addRuntimeContext(candidate, pageAuthMode, storageStateApplied))
    .sort((a, b) => priorityOf(b) - priorityOf(a))
    .slice(0, BRIEF_TOP_ACTIONS);

  // ── NEW: assertionTargets ────────────────────────────────────────────────
  const assertionTargets = elements
    .map(toAssertionTarget)
    .filter(Boolean)
    .map((target) => addRuntimeContext(target, pageAuthMode, storageStateApplied))
    .sort((a, b) => (IMPORTANCE_WEIGHT[b.importance] ?? 0) - (IMPORTANCE_WEIGHT[a.importance] ?? 0))
    .slice(0, 15);

  // ── Counts by interactionModel (useful for AI to size the QA plan) ──────
  const interactionBreakdown = {};
  for (const c of actionCandidates) {
    interactionBreakdown[c.interactionModel] = (interactionBreakdown[c.interactionModel] ?? 0) + 1;
  }
  const deferredDynamicCount = interactionBreakdown.deferred_dynamic_check ?? 0;

  // ── nextCandidates: enriched with source element info when possible ─────
  // brief candidates use the raw queue items via buildCompactCandidates; map
  // them back to the originating action candidate by URL when we can.
  const candidates = Array.isArray(compactReport.nextCandidates) ? compactReport.nextCandidates : [];

  // Build href → action candidate map for source lookup
  const hrefToAction = new Map();
  for (const c of actionCandidates) {
    if (c.targetUrl && !hrefToAction.has(c.targetUrl)) hrefToAction.set(c.targetUrl, c);
  }

  const briefCandidates = candidates.slice(0, BRIEF_TOP_CANDIDATES).map(c => {
    const targetUrl = c.targetUrl ?? c.url ?? null;
    const src       = targetUrl ? hrefToAction.get(targetUrl) : null;
    const entry = {
      targetUrl,
      reason:        c.reason ?? null,
      candidateType: c.authRequired ? 'auth_required' : 'static_navigation',
      priority:      src ? priorityOf(src) : 0,
    };
    if (src) {
      entry.sourceNodeId   = src.nodeId;
      entry.sourceCategory = src.category;
      entry.sourcePurpose  = src.purpose;
      if (src.text) entry.sourceText = src.text;
    }
    return entry;
  }).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

  const intro = compactReport.pageReadiness?.introOverlay ?? null;

  const functionalPaths = buildFunctionalPaths({
    page: compactReport.page,
    actionCandidates,
    triggerResults: Array.isArray(compactReport.triggerResults) ? compactReport.triggerResults : [],
    authMode: pageAuthMode,
    storageStateApplied,
  }).slice(0, BRIEF_TOP_ACTIONS);

  // ── Candidate eligibility summary ────────────────────────────────────────────
  const directCandidateCount = actionCandidates.filter((c) => c.autoScenarioEligible).length;
  const recheckCandidateCount = actionCandidates.filter((c) => !c.autoScenarioEligible).length;
  const safeFunctionalPathCount = functionalPaths.filter((p) => p.safety?.safeForAutoScenario === true).length;

  return {
    briefVersion: BRIEF_VERSION,
    jobId:        compactReport.jobId,
    page: {
      url:            compactReport.page?.finalUrl ?? null,
      title:          compactReport.page?.title    ?? null,
      hostname:       compactReport.page?.hostname ?? null,
      normalizedPath: compactReport.page?.normalizedPath ?? null,
      authMode:       pageAuthMode,
      storageStateApplied,
    },
    pageReadiness: {
      requiresWaitBeforeAssertions: !!compactReport.pageReadiness?.requiresWaitBeforeAssertions,
      introPresent:                 intro?.present === true,
      recommendedWaitMs:            intro?.recommendedWaitMs ?? null,
    },

    // ── NEW primary outputs ────────────────────────────────────────────────
    actionCandidates,
    assertionTargets,
    functionalPaths,

    // ── Legacy elements list (kept for backward compatibility) ────────────
    elements: briefElements,

    // ── Next-page candidates (enriched with source info) ──────────────────
    nextCandidates: briefCandidates,

    // ── Handoff policy: how to use this brief alongside site-summary.json ────
    // ALWAYS apply site-summary.json gating BEFORE expanding this brief.
    // Brief alone is the expansion layer — summary is the planning layer.
    //
    // Two-stage generation:
    //   Stage A (planning): read site-summary.json to decide which patterns
    //     are allowed for direct generation (directGenerationAllowed=true).
    //   Stage B (expansion): load this brief only after a pattern/page has
    //     been selected. Use actionCandidates WHERE autoScenarioEligible=true.
    //     Candidates where autoScenarioEligible=false must be rechecked or
    //     skipped.
    handoffPolicy: {
      summaryFirstRequired:                 true,
      directScenarioFromBriefAlone:         false,
      autoEligibleCandidateCount:           directCandidateCount,
      safeFunctionalPathCount,
      recheckRequiredCandidateCount:        recheckCandidateCount,
      note: 'Apply site-summary.json directGenerationAllowed / requiresPageBriefRecheck before consuming this brief. Prefer functionalPaths where safety.safeForAutoScenario=true. If functionalPaths are absent, filter actionCandidates to autoScenarioEligible=true. Candidates with autoScenarioEligible=false require manual review or summary-level recheck first.',
    },

    // ── Exploration policy ────────────────────────────────────────────────
    // Exploration phase only executes isolated safe-discovery probes. Any
    // unprobed deferred_dynamic_check element must still be validated by the
    // QA executor — its assertionHints describe what to look for.
    explorationPolicy: {
      dynamicExpansionDuringCrawl: false,
      safeDiscoveryProbeDuringCrawl: true,
      deferredDynamicCheckCount:   deferredDynamicCount,
      note: 'Exploration is safe candidate-discovery only. Navigation/modal/tab/dropdown probes run in isolated contexts when selected; destructive or data-mutating actions are not executed. Unprobed dynamic verification is deferred to the QA execution phase.',
    },

    counts: {
      totalElements:         elements.length,
      briefElements:         briefElements.length,
      actionCandidates:      actionCandidates.length,
      assertionTargets:      assertionTargets.length,
      functionalPaths:       functionalPaths.length,
      safeFunctionalPaths:   safeFunctionalPathCount,
      nextCandidates:        candidates.length,
      interactionBreakdown,
    },
  };
}
