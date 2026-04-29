/**
 * core/qa-analysis/crawl/siteSummary.js
 *
 * Build a compact, site-level QA scenario-planning summary from the per-page
 * analysis-summary.json artifacts produced by Phase 1.
 *
 * VERSION 1.1 — refined for AI scenario-generation handoff.
 *
 * Improvements over 1.0:
 *   - Pattern-level subtype + classificationConfidence + exampleQuality + reviewNeeded
 *   - Noisy examples are filtered with per-pattern quality predicates
 *     (so that, e.g., a section paragraph misclassified as "login" never
 *     leaks into the auth-entry examples list)
 *   - Per-pattern recommendedTestTypes / scenarioPriority / executionComplexity /
 *     recommendedScenarioCount / requiresAuth / requiresDeferredInteraction
 *   - Per-pattern page-group linkage: representativePageGroups + representativePaths
 *   - Refined scenarioClusters with deferredDynamic / authSensitive /
 *     externalNavigation / contentDiscovery buckets
 *   - Structured executionNotes for machine consumption alongside human notes
 *
 * DESIGN PRINCIPLE
 * ────────────────
 *   Inspect, do not concatenate. Output remains intentionally compact —
 *   pattern-level aggregation, not per-element enumeration.
 */

import fsp  from 'fs/promises';
import path from 'path';

const SUMMARY_VERSION = '1.2';

// Compactness limits — the WHOLE point of this file
const MAX_EXAMPLES_PER_GROUP   = 3;
const MAX_FUNCTIONAL_PATTERNS  = 14;
const MAX_NOTES                = 8;
const MAX_PAGE_GROUPS          = 10;
const MAX_CLUSTER_FLOWS        = 5;
const MAX_REPRESENTATIVE_PATHS = 3;

// ── Page-group classifier (route family) ─────────────────────────────────────
const PAGE_GROUP_RULES = [
  { group: 'home',            test: (p) => p === '/' || p === '/page' || p === '/page/' },
  { group: 'about',           test: (p) => /\/about\b/i.test(p) },
  { group: 'service',         test: (p) => /\/service\b/i.test(p) },
  { group: 'tech',            test: (p) => /\/tech\b/i.test(p) },
  { group: 'responsibility',  test: (p) => /\/responsib|\/esg|\/policy|\/socialvalue|\/dangol|\/activegreen/i.test(p) },
  { group: 'press',           test: (p) => /\/press|\/media|\/news/i.test(p) },
  { group: 'story',           test: (p) => /\/story\b/i.test(p) },
  { group: 'ir',              test: (p) => /\/ir(\/|$)/i.test(p) },
  { group: 'detail',          test: (p) => /\/detail|\/_id_|\/page\/.+\/.+\/.+/i.test(p) },
  { group: 'support',         test: (p) => /\/support|\/help|\/faq|\/contact/i.test(p) },
];

function classifyPageGroup(normalizedPath) {
  if (!normalizedPath) return 'misc';
  for (const rule of PAGE_GROUP_RULES) {
    if (rule.test(normalizedPath)) return rule.group;
  }
  return 'misc';
}

// ── Example-quality predicates ──────────────────────────────────────────────
const SKIP_LINK_RE       = /(바로가기|skip\s*to\s*content|skip\s*navigation)/i;
const AUTH_TEXT_RE       = /^(로그인|회원가입|가입하기|sign\s?in|log\s?in|sign\s?up|register|로그아웃|sign\s?out|log\s?out|kakao\s*corp\.?|kakao\s*account)$/i;
const STRONG_AUTH_TEXT_RE = /^(로그인|회원가입|가입하기|sign\s?in|log\s?in|sign\s?up|register|로그아웃|sign\s?out|log\s?out)$/i;
const SCROLL_TEXT_RE     = /(맨\s*위|최상단|위로\s*가|to\s*top|scroll\s*to\s*top|back\s*to\s*top|↑|^top$)/i;
const SUPPORT_TEXT_RE    = /(고객\s*센터|문의|도움말|support|help\b|faq|contact|inquiry)/i;
const PAGINATION_TEXT_RE = /^\s*(\d{1,3}|이전|다음|prev(ious)?|next|first|last|처음|마지막)\s*$/i;
const MORE_TEXT_RE       = /(더\s*보기|자세히|전체\s*보기|모두\s*보기|view\s*all|see\s*all|see\s*more|read\s*more|learn\s*more)/i;
const DOWNLOAD_TEXT_RE   = /(다운로드|download|받기|설치|\.pdf|\.zip|\.hwp)/i;
const CTA_TEXT_RE        = /(시작|신청|가입|문의하기|체험|도전|구독|join|start|try|get\s*started|apply|subscribe)/i;

function looksLikeShortLabel(text) {
  if (!text || typeof text !== 'string') return false;
  const t = text.trim();
  return t.length > 0 && t.length <= 30;
}

const EXAMPLE_PREDICATES = {
  'global-navigation':   (t) => looksLikeShortLabel(t) && !SKIP_LINK_RE.test(t) && !AUTH_TEXT_RE.test(t),
  'skip-link':           (t) => SKIP_LINK_RE.test(t),
  'auth-entry':          (t) => AUTH_TEXT_RE.test(t),
  'search':              () => false,
  'detail-entry':        (t) => looksLikeShortLabel(t) && !SKIP_LINK_RE.test(t) && !AUTH_TEXT_RE.test(t) && !SCROLL_TEXT_RE.test(t),
  'expand-more':         (t) => MORE_TEXT_RE.test(t),
  'tabs-and-accordions': (t) => looksLikeShortLabel(t) && !PAGINATION_TEXT_RE.test(t),
  'dropdowns':           (t) => looksLikeShortLabel(t),
  'modals':              (t) => looksLikeShortLabel(t),
  'carousels':           () => false,
  'pagination':          (t) => PAGINATION_TEXT_RE.test(t),
  'support-entry':       (t) => SUPPORT_TEXT_RE.test(t),
  'footer-navigation':   (t) => looksLikeShortLabel(t) && !AUTH_TEXT_RE.test(t),
  'scroll-controls':     (t) => SCROLL_TEXT_RE.test(t),
  'primary-cta':         (t) => looksLikeShortLabel(t) && (CTA_TEXT_RE.test(t) || MORE_TEXT_RE.test(t)),
  'downloads':           (t) => DOWNLOAD_TEXT_RE.test(t),
  'external-links':      (t) => looksLikeShortLabel(t),
};

// ── Functional pattern definitions ───────────────────────────────────────────
const PATTERN_DEFINITIONS = [
  {
    patternId:      'global-navigation',
    type:           'navigation',
    subtype:        'internal_section_navigation',
    purposes:       ['global_nav', 'section_nav'],
    description:    'Top-level header navigation entries that route to major site sections.',
    scenarioHints:  ['header_navigation'],
    assertionHints: ['url_changed', 'page_title_changed'],
    recommendedTestTypes:        ['smoke', 'regression'],
    recommendedScenarioCount:    2,
    scenarioPriority:            'high',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'skip-link',
    type:           'accessibility',
    subtype:        'skip_link',
    purposes:       ['detail_link'],
    purposeTextFilter: SKIP_LINK_RE,
    description:    'Accessibility skip links ("본문/메뉴 바로가기") that jump focus past the header.',
    scenarioHints:  ['accessibility_navigation'],
    assertionHints: ['focus_changed'],
    recommendedTestTypes:        ['regression'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'low',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'auth-entry',
    type:           'auth',
    subtype:        'auth_entry',
    purposes:       ['auth_entry', 'auth_action'],
    purposeTextFilter: AUTH_TEXT_RE,
    description:    'Login / signup / logout entry points. Requires authenticated execution.',
    scenarioHints:  ['auth_entry_flow'],
    assertionHints: ['auth_redirected', 'url_changed'],
    recommendedTestTypes:        ['smoke', 'authSensitive'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'high',
    executionComplexity:         'moderate',
    requiresAuth:                true,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'search',
    type:           'form',
    subtype:        'search_flow',
    purposes:       ['search_input', 'search_submit'],
    description:    'Search input + submit pattern that produces a result page.',
    scenarioHints:  ['search_flow'],
    assertionHints: ['url_changed', 'visible_content_changed'],
    recommendedTestTypes:        ['smoke', 'e2e'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'high',
    executionComplexity:         'moderate',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'detail-entry',
    type:           'navigation',
    subtype:        'content_detail_link',
    purposes:       ['detail_link'],
    purposeTextRejector: SKIP_LINK_RE,
    description:    'Static links that lead from a listing/section into a content detail page.',
    scenarioHints:  ['content_discovery'],
    assertionHints: ['url_changed'],
    recommendedTestTypes:        ['regression', 'contentDiscovery'],
    recommendedScenarioCount:    2,
    scenarioPriority:            'medium',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'expand-more',
    type:           'navigation',
    subtype:        'expand_more_link',
    purposes:       ['expand_more'],
    description:    '"더보기 / 자세히 보기" links that lead to a more comprehensive listing.',
    scenarioHints:  ['content_discovery'],
    assertionHints: ['url_changed', 'visible_content_changed'],
    recommendedTestTypes:        ['regression'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'medium',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'tabs-and-accordions',
    type:           'deferred_dynamic',
    subtype:        'deferred_tab_or_accordion',
    purposes:       ['tab_switch', 'accordion_toggle'],
    description:    'Tab and accordion toggles. Validation of revealed content is deferred to QA execution.',
    scenarioHints:  ['interaction_state_change'],
    assertionHints: ['tab_content_changed', 'region_expanded'],
    recommendedTestTypes:        ['regression', 'deferredDynamic'],
    recommendedScenarioCount:    2,
    scenarioPriority:            'medium',
    executionComplexity:         'moderate',
    requiresAuth:                false,
    requiresDeferredInteraction: true,
  },
  {
    patternId:      'dropdowns',
    type:           'deferred_dynamic',
    subtype:        'deferred_dropdown_toggle',
    purposes:       ['dropdown_toggle'],
    description:    'Dropdown / select toggles. Option enumeration is deferred to QA execution.',
    scenarioHints:  ['interaction_state_change'],
    assertionHints: ['dropdown_opened'],
    recommendedTestTypes:        ['regression', 'deferredDynamic'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'medium',
    executionComplexity:         'moderate',
    requiresAuth:                false,
    requiresDeferredInteraction: true,
  },
  {
    patternId:      'modals',
    type:           'deferred_dynamic',
    subtype:        'deferred_modal_open',
    purposes:       ['modal_open', 'modal_close'],
    description:    'Modal open/close. Modal internals are validated by QA execution.',
    scenarioHints:  ['interaction_state_change'],
    assertionHints: ['modal_opened', 'modal_closed'],
    recommendedTestTypes:        ['regression', 'deferredDynamic'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'medium',
    executionComplexity:         'moderate',
    requiresAuth:                false,
    requiresDeferredInteraction: true,
  },
  {
    patternId:      'carousels',
    type:           'deferred_dynamic',
    subtype:        'deferred_carousel_navigation',
    purposes:       ['carousel_next', 'carousel_prev'],
    description:    'Carousel/slider next/prev navigation. Slide change is verified at QA execution.',
    scenarioHints:  ['interaction_state_change'],
    assertionHints: ['slide_index_changed'],
    recommendedTestTypes:        ['regression', 'deferredDynamic'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'low',
    executionComplexity:         'moderate',
    requiresAuth:                false,
    requiresDeferredInteraction: true,
  },
  {
    patternId:      'pagination',
    type:           'navigation',
    subtype:        'pagination_navigation',
    purposes:       ['pagination_next', 'pagination_prev'],
    description:    'Pagination controls that change the current listing page.',
    scenarioHints:  ['pagination_navigation'],
    assertionHints: ['url_changed', 'visible_content_changed'],
    recommendedTestTypes:        ['regression'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'medium',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'support-entry',
    type:           'navigation',
    subtype:        'support_entry',
    purposes:       ['support_entry'],
    description:    'Help / FAQ / support / contact entry points.',
    scenarioHints:  ['support_navigation'],
    assertionHints: ['url_changed', 'page_title_changed'],
    recommendedTestTypes:        ['regression'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'medium',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'footer-navigation',
    type:           'navigation',
    subtype:        'footer_navigation',
    purposes:       ['footer_navigation'],
    description:    'Footer information / policy / company links.',
    scenarioHints:  ['footer_navigation'],
    assertionHints: ['url_changed'],
    recommendedTestTypes:        ['regression'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'low',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'scroll-controls',
    type:           'utility',
    subtype:        'utility_scroll_control',
    purposes:       ['scroll_to_top'],
    purposeTextFilter: SCROLL_TEXT_RE,
    description:    'Floating scroll-to-top utility buttons.',
    scenarioHints:  ['scroll_navigation'],
    assertionHints: ['scroll_position_changed'],
    recommendedTestTypes:        ['regression'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'low',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'primary-cta',
    type:           'cta',
    subtype:        'primary_cta',
    purposes:       ['primary_cta'],
    description:    "Hero / primary CTA buttons that drive the page's main intent.",
    scenarioHints:  ['hero_banner_interaction'],
    assertionHints: ['visible_content_changed', 'url_changed'],
    recommendedTestTypes:        ['smoke', 'regression'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'high',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'downloads',
    type:           'navigation',
    subtype:        'download_link',
    purposes:       ['download_link'],
    description:    'Direct file downloads (pdf/zip/hwp/etc.).',
    scenarioHints:  ['content_discovery'],
    assertionHints: ['download_started'],
    recommendedTestTypes:        ['regression'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'low',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
  {
    patternId:      'external-links',
    type:           'navigation',
    subtype:        'external_partner_link',
    purposes:       ['external_link'],
    description:    'Links that leave the analyzed host (partner / subsidiary sites).',
    scenarioHints:  ['external_navigation'],
    assertionHints: ['url_changed'],
    recommendedTestTypes:        ['regression', 'externalNavigation'],
    recommendedScenarioCount:    1,
    scenarioPriority:            'low',
    executionComplexity:         'simple',
    requiresAuth:                false,
    requiresDeferredInteraction: false,
  },
];

// ── Helpers ──────────────────────────────────────────────────────────────────

async function listBriefs(jobDir) {
  const pagesDir = path.join(jobDir, 'pages');
  let entries;
  try {
    entries = await fsp.readdir(pagesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const briefs = [];
  await Promise.all(entries
    .filter((e) => e.isDirectory())
    .map(async (e) => {
      const briefPath = await findPageAnalysisSummaryPath(pagesDir, e.name);
      if (!briefPath) return;
      try {
        const raw = await fsp.readFile(briefPath, 'utf8');
        briefs.push({ slug: e.name, brief: JSON.parse(raw) });
      } catch { /* not all pages will have a brief */ }
    }));
  return briefs;
}

async function findPageAnalysisSummaryPath(pagesDir, artifactSafeName) {
  const preferred = path.join(pagesDir, artifactSafeName, 'analysis-summary.json');
  try {
    await fsp.access(preferred);
    return preferred;
  } catch {
    // Backward compatibility for old local outputs.
  }

  const legacy = path.join(pagesDir, artifactSafeName, 'scenario-brief.json');
  try {
    await fsp.access(legacy);
    return legacy;
  } catch {
    return null;
  }
}

function pickSiteName(briefs) {
  const home = briefs.find(({ brief }) =>
    brief?.page?.normalizedPath === '/' || brief?.page?.normalizedPath === '/page'
  );
  if (home?.brief?.page?.title) return home.brief.page.title;
  return briefs[0]?.brief?.page?.title ?? null;
}

function topN(map, n) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k]) => k);
}

// ── Pattern observation index ────────────────────────────────────────────────
function indexObservations(briefs) {
  const purposeIndex = new Map();
  for (const def of PATTERN_DEFINITIONS) {
    for (const p of def.purposes) {
      if (!purposeIndex.has(p)) purposeIndex.set(p, []);
      purposeIndex.get(p).push(def);
    }
  }

  const observations = new Map();
  for (const def of PATTERN_DEFINITIONS) {
    observations.set(def.patternId, {
      total:           0,
      pages:           new Set(),
      pageGroups:      new Map(),
      groupPaths:      new Map(),
      exampleTexts:    new Map(),
      qualityExamples: new Map(),
    });
  }

  for (const { brief } of briefs) {
    const pagePath = brief?.page?.normalizedPath ?? brief?.page?.url ?? 'unknown';
    const pageGrp  = classifyPageGroup(brief?.page?.normalizedPath);
    const cands    = Array.isArray(brief?.actionCandidates) ? brief.actionCandidates : [];

    for (const c of cands) {
      const matchingDefs = purposeIndex.get(c.purpose) ?? [];
      const text = (c.text ?? '').trim();

      for (const def of matchingDefs) {
        if (def.purposeTextFilter   && !def.purposeTextFilter.test(text))   continue;
        if (def.purposeTextRejector &&  def.purposeTextRejector.test(text)) continue;

        const obs = observations.get(def.patternId);
        obs.total++;
        obs.pages.add(pagePath);
        obs.pageGroups.set(pageGrp, (obs.pageGroups.get(pageGrp) ?? 0) + 1);

        if (!obs.groupPaths.has(pageGrp)) obs.groupPaths.set(pageGrp, new Set());
        obs.groupPaths.get(pageGrp).add(pagePath);

        if (text) {
          obs.exampleTexts.set(text, (obs.exampleTexts.get(text) ?? 0) + 1);
          const pred = EXAMPLE_PREDICATES[def.patternId];
          if (!pred || pred(text)) {
            obs.qualityExamples.set(text, (obs.qualityExamples.get(text) ?? 0) + 1);
          }
        }
      }
    }
  }

  return observations;
}

// ── Confidence + grading ────────────────────────────────────────────────────
function computeConfidence({ total, pageCount, qualityExampleCount, allExampleCount }) {
  if (total === 0) return 0;
  const exampleRatio = allExampleCount > 0 ? qualityExampleCount / allExampleCount : 0;
  const breadth      = Math.min(1, pageCount / 5);
  const hasExamples  = qualityExampleCount > 0 ? 1 : 0.5;
  const score = 0.55 * exampleRatio + 0.30 * breadth + 0.15 * hasExamples;
  return Math.round(score * 100) / 100;
}

function gradeExampleQuality(qualityExampleCount, allExampleCount) {
  if (allExampleCount === 0) return 'low';
  const ratio = qualityExampleCount / allExampleCount;
  if (ratio >= 0.7) return 'high';
  if (ratio >= 0.3) return 'medium';
  return 'low';
}

// ── Per-pattern projection ──────────────────────────────────────────────────
function projectPattern(def, obs, briefCount) {
  const total               = obs.total;
  const pageCount           = obs.pages.size;
  const allExampleCount     = [...obs.exampleTexts.values()].reduce((s, n) => s + n, 0);
  const qualityExampleCount = [...obs.qualityExamples.values()].reduce((s, n) => s + n, 0);

  const examples           = topN(obs.qualityExamples, MAX_EXAMPLES_PER_GROUP);
  const exampleQuality     = gradeExampleQuality(qualityExampleCount, allExampleCount);
  const classificationConfidence = computeConfidence({
    total, pageCount, qualityExampleCount, allExampleCount,
  });

  const representativePageGroups = topN(obs.pageGroups, 4);
  // Round-robin: one path per group for diversity, then fill remaining slots
  const representativePaths = [];
  for (const grp of representativePageGroups) {
    if (representativePaths.length >= MAX_REPRESENTATIVE_PATHS) break;
    const ps = obs.groupPaths.get(grp);
    if (!ps) continue;
    const [first] = ps;
    if (first && !representativePaths.includes(first)) representativePaths.push(first);
  }
  if (representativePaths.length < MAX_REPRESENTATIVE_PATHS) {
    for (const grp of representativePageGroups) {
      const ps = obs.groupPaths.get(grp);
      if (!ps) continue;
      for (const p of ps) {
        if (representativePaths.length >= MAX_REPRESENTATIVE_PATHS) break;
        if (!representativePaths.includes(p)) representativePaths.push(p);
      }
      if (representativePaths.length >= MAX_REPRESENTATIVE_PATHS) break;
    }
  }

  // Sparse-evidence priority downgrade
  let scenarioPriority = def.scenarioPriority;
  if (pageCount <= 1 && def.scenarioPriority === 'high')   scenarioPriority = 'medium';
  if (pageCount <= 1 && def.scenarioPriority === 'medium') scenarioPriority = 'low';

  let recommendedScenarioCount = def.recommendedScenarioCount;
  if (pageCount === 1) recommendedScenarioCount = 1;

  // Auth-entry: penalize confidence when only brand-name examples are found (no 로그인/sign in etc.)
  let confidencePenalized = false;
  let adjustedConfidence  = classificationConfidence;
  if (def.patternId === 'auth-entry' && qualityExampleCount > 0) {
    const hasStrongAuth = [...obs.qualityExamples.keys()].some((t) => STRONG_AUTH_TEXT_RE.test(t));
    if (!hasStrongAuth) {
      adjustedConfidence  = Math.min(adjustedConfidence, 0.65);
      confidencePenalized = true;
    }
  }

  const reviewNeeded =
    adjustedConfidence < 0.5 ||
    exampleQuality === 'low' ||
    (allExampleCount > 0 && qualityExampleCount === 0);

  const lowConfidenceReason = reviewNeeded
    ? (allExampleCount > 0 && qualityExampleCount === 0
        ? 'No example text passed the pattern-quality predicate; pattern may be inferred only from class/role hints.'
        : (pageCount <= 1
            ? 'Pattern observed on a single page — limited cross-page evidence.'
            : 'Mixed example quality; downstream AI should validate before generating many scenarios.'))
    : null;

  // ── Generation policy ────────────────────────────────────────────────────
  const confidenceTier =
    adjustedConfidence >= 0.85 && !reviewNeeded ? 'high'   :
    adjustedConfidence >= 0.5  && !reviewNeeded ? 'medium' :
    'low';

  const directGenerationAllowed  = confidenceTier === 'high';
  const requiresPageBriefRecheck = confidenceTier === 'low' || reviewNeeded || confidencePenalized;

  const recommendationStrength =
    confidenceTier === 'high'   ? 'strong'   :
    confidenceTier === 'medium' ? 'moderate' :
    'weak';

  const recommendedExpansionMode =
    directGenerationAllowed               ? 'direct_summary_to_scenario'     :
    adjustedConfidence < 0.3              ? 'manual_review_recommended'       :
    'summary_then_page_brief_recheck';

  const commonAcrossPages = briefCount > 0 && pageCount / briefCount >= 0.5;

  const nextActionForGenerator =
    directGenerationAllowed                                         ? 'generate_directly'                       :
    (adjustedConfidence < 0.3 && !commonAcrossPages)               ? 'avoid_auto_generation'                   :
    (confidenceTier === 'low' && obs.pageGroups.size > 2)          ? 'fetch_multiple_page_briefs_then_compare' :
    'fetch_representative_page_brief_then_generate';

  // ── Example selection reason ─────────────────────────────────────────────
  const topExFreq = examples.length > 0 ? (obs.qualityExamples.get(examples[0]) ?? 0) : 0;
  const exampleSelectionReason =
    examples.length === 0
      ? 'no_quality_examples_available'
      : (confidencePenalized
          ? 'brand_name_only_match'
          : (topExFreq >= pageCount && pageCount >= 3
              ? 'repeated_across_pages'
              : (adjustedConfidence >= 0.85
                  ? 'high_semantic_confidence'
                  : 'clear_text_match')));

  const preferredBriefFetchTargets = requiresPageBriefRecheck
    ? representativePaths.slice(0, 2)
    : undefined;

  return {
    patternId:                   def.patternId,
    type:                        def.type,
    subtype:                     def.subtype,
    description:                 def.description,
    observedCount:               total,
    observedPageCount:           pageCount,
    commonAcrossPages,
    representativePageGroups,
    representativePaths,
    ...(examples.length ? { examples, exampleSelectionReason } : { exampleSelectionReason }),
    classificationConfidence:    adjustedConfidence,
    exampleQuality,
    reviewNeeded,
    ...(lowConfidenceReason ? { lowConfidenceReason } : {}),
    // ── Generation policy ──
    confidenceTier,
    directGenerationAllowed,
    requiresPageBriefRecheck,
    recommendationStrength,
    recommendedExpansionMode,
    nextActionForGenerator,
    ...(preferredBriefFetchTargets ? { preferredBriefFetchTargets } : {}),
    // ── Scenario planning ──
    scenarioHints:               def.scenarioHints,
    assertionHints:              def.assertionHints,
    recommendedTestTypes:        def.recommendedTestTypes,
    recommendedScenarioCount,
    scenarioPriority,
    executionComplexity:         def.executionComplexity,
    requiresAuth:                def.requiresAuth,
    requiresDeferredInteraction: def.requiresDeferredInteraction,
  };
}

// ── Main builder ─────────────────────────────────────────────────────────────

/**
 * Build the site-level summary by inspecting per-page briefs.
 *
 * @param {object} opts
 * @param {string} opts.jobDir       - absolute path to the crawl output dir
 * @param {object} opts.finalReport  - parsed final-report.json (for crawl meta)
 * @returns {Promise<object>}        - summary JSON (also written to disk)
 */
export async function buildSiteSummary({ jobDir, finalReport }) {
  const briefs = await listBriefs(jobDir);
  const briefCount = briefs.length;

  // ── Page groups (route families) ───────────────────────────────────────────
  const groupBuckets  = new Map();
  const groupHasIntro = new Map();
  const groupHasAuth  = new Map();
  for (const { brief } of briefs) {
    const p = brief?.page?.normalizedPath ?? null;
    const g = classifyPageGroup(p);
    if (!groupBuckets.has(g)) groupBuckets.set(g, []);
    groupBuckets.get(g).push(p);

    if (brief?.pageReadiness?.introPresent) groupHasIntro.set(g, true);
    const cands = Array.isArray(brief?.actionCandidates) ? brief.actionCandidates : [];
    if (cands.some((c) =>
      c.interactionModel === 'auth_required_action' &&
      AUTH_TEXT_RE.test((c.text ?? '').trim())
    )) {
      groupHasAuth.set(g, true);
    }
  }
  const pageGroups = [...groupBuckets.entries()]
    .map(([group, paths]) => ({
      group,
      count:    paths.length,
      examples: paths.slice(0, MAX_EXAMPLES_PER_GROUP),
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, MAX_PAGE_GROUPS);

  // ── Functional patterns ────────────────────────────────────────────────────
  const observations = indexObservations(briefs);
  const functionalPatterns = [];
  for (const def of PATTERN_DEFINITIONS) {
    const obs = observations.get(def.patternId);
    if (!obs || obs.total === 0) continue;
    functionalPatterns.push(projectPattern(def, obs, briefCount));
  }
  functionalPatterns.sort((a, b) =>
    (b.observedPageCount - a.observedPageCount) ||
    (b.observedCount - a.observedCount) ||
    (b.classificationConfidence - a.classificationConfidence)
  );
  functionalPatterns.length = Math.min(functionalPatterns.length, MAX_FUNCTIONAL_PATTERNS);
  const observedPatternIds = new Set(functionalPatterns.map((p) => p.patternId));

  // ── Assertion vocabulary actually observed ────────────────────────────────
  const assertionVocab = new Set();
  for (const p of functionalPatterns) for (const a of p.assertionHints) assertionVocab.add(a);

  // ── Scenario clusters (confidence-gated) ───────────────────────────────────
  const smoke             = [];
  const regression        = [];
  const e2e               = [];
  const deferredDynamic   = [];
  const authSensitive     = [];
  const externalNavigation = [];
  const contentDiscovery  = [];
  const reviewFirst       = [];   // medium-tier patterns that need recheck before expansion
  const needsBriefRecheck = [];   // low-tier patterns that require page-brief fetch first

  for (const p of functionalPatterns) {
    // Route weak patterns away from primary clusters
    if (p.confidenceTier === 'low') {
      needsBriefRecheck.push(p.patternId);
    } else if (p.requiresPageBriefRecheck) {
      reviewFirst.push(p.patternId);
    }
    // Primary clusters: gate on directGenerationAllowed / confidenceTier
    if (p.directGenerationAllowed && p.recommendedTestTypes.includes('smoke') && p.scenarioPriority !== 'low') {
      smoke.push(p.patternId);
    }
    if (p.confidenceTier !== 'low' && p.recommendedTestTypes.includes('regression')) {
      regression.push(p.patternId);
    }
    if (p.directGenerationAllowed && p.recommendedTestTypes.includes('e2e')) {
      e2e.push(p.patternId);
    }
    if (p.requiresDeferredInteraction)                 deferredDynamic.push(p.patternId);
    if (p.requiresAuth)                                authSensitive.push(p.patternId);
    if (p.subtype === 'external_partner_link')         externalNavigation.push(p.patternId);
    if (p.scenarioHints.includes('content_discovery')) contentDiscovery.push(p.patternId);
  }

  // e2e: add search/auth-entry/detail-entry only when directly generatable
  for (const pid of ['search', 'auth-entry', 'detail-entry']) {
    if (observedPatternIds.has(pid)) {
      const pat = functionalPatterns.find((p) => p.patternId === pid);
      if (pat?.directGenerationAllowed && !e2e.includes(pid)) e2e.push(pid);
    }
  }

  const scenarioClusters = {
    smoke:              [...new Set(smoke)].slice(0, MAX_CLUSTER_FLOWS),
    regression:         [...new Set(regression)].slice(0, MAX_CLUSTER_FLOWS),
    e2e:                [...new Set(e2e)].slice(0, MAX_CLUSTER_FLOWS),
    deferredDynamic:    [...new Set(deferredDynamic)].slice(0, MAX_CLUSTER_FLOWS),
    authSensitive:      [...new Set(authSensitive)].slice(0, MAX_CLUSTER_FLOWS),
    externalNavigation: [...new Set(externalNavigation)].slice(0, MAX_CLUSTER_FLOWS),
    contentDiscovery:   [...new Set(contentDiscovery)].slice(0, MAX_CLUSTER_FLOWS),
    reviewFirst:        [...new Set(reviewFirst)].slice(0, MAX_CLUSTER_FLOWS),
    needsBriefRecheck:  [...new Set(needsBriefRecheck)].slice(0, MAX_CLUSTER_FLOWS),
  };

  // ── Structured executionNotes ─────────────────────────────────────────────
  const introOverlayPageGroups  = [...groupHasIntro.keys()].sort();
  const authSensitivePageGroups = [...groupHasAuth.keys()].sort();
  const deferredDynamicPatterns = functionalPatterns.filter((p) => p.requiresDeferredInteraction).map((p) => p.patternId);
  const lowConfidencePatterns   = [...new Set([...needsBriefRecheck, ...reviewFirst])];

  const executionNotes = {
    introOverlayPresent:            introOverlayPageGroups.length > 0,
    introOverlayPageGroups,
    authSensitivePatterns:          authSensitive,
    authSensitivePageGroups,
    deferredDynamicPatternCount:    deferredDynamicPatterns.length,
    deferredDynamicPatterns,
    routeFamilyCount:               pageGroups.length,
    externalNavigationPatternCount: externalNavigation.length,
    lowConfidencePatterns,
  };

  // ── Human-readable notes (concise) ────────────────────────────────────────
  const notes = [];
  if (introOverlayPageGroups.length > 0) {
    notes.push(`Intro overlay observed in route families: ${introOverlayPageGroups.join(', ')}. Scenarios for these must wait for intro to clear.`);
  }
  if (authSensitive.length > 0) {
    notes.push(`Auth-sensitive patterns: ${authSensitive.join(', ')}. Run with an authenticated session.`);
  }
  if (deferredDynamicPatterns.length > 0) {
    notes.push(`${deferredDynamicPatterns.length} deferred_dynamic pattern(s) require runtime verification by the QA executor (tabs, accordions, dropdowns, modals, carousels).`);
  }
  if (lowConfidencePatterns.length > 0) {
    notes.push(`Low-confidence patterns flagged for review: ${lowConfidencePatterns.join(', ')}. Avoid over-generating scenarios from these.`);
  }
  if (observedPatternIds.has('search') && !observedPatternIds.has('detail-entry')) {
    notes.push('Search exists without obvious detail-entry — expect search → result-listing flows rather than search → detail-page flows.');
  }
  notes.length = Math.min(notes.length, MAX_NOTES);

  // ── Site metadata ─────────────────────────────────────────────────────────
  const siteName = pickSiteName(briefs);
  const summary = {
    summaryVersion: SUMMARY_VERSION,
    site: {
      name:               siteName,
      rootHost:           finalReport?.rootHost ?? null,
      jobId:              finalReport?.jobId ?? null,
      analyzedPageCount:  finalReport?.crawlSummary?.totalPagesAnalyzed ?? briefCount,
      briefedPageCount:   briefCount,
    },
    pageGroups,
    functionalPatterns,
    assertionVocabulary: [...assertionVocab].sort(),
    scenarioClusters,
    explorationPolicy: {
      dynamicExpansionDuringCrawl: false,
      deferredDynamicTotal:        functionalPatterns
        .filter((p) => p.requiresDeferredInteraction)
        .reduce((s, p) => s + p.observedCount, 0),
      note: 'Exploration is candidate-discovery only. All deferred_dynamic patterns must be validated by the QA executor.',
    },
    executionNotes,
    notes,
  };

  await fsp.writeFile(
    path.join(jobDir, 'site-summary.json'),
    JSON.stringify(summary, null, 2),
    'utf8',
  );

  return summary;
}
