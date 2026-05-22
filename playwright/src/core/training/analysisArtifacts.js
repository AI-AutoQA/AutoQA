const DSL_ELEMENT_LIMIT = 45;
const DSL_ACTION_LIMIT = 36;
const DSL_ASSERTION_LIMIT = 18;
const DSL_MAX_ACTIONS_PER_TYPE = 8;
const DSL_ACTION_TYPE_CAPS = {
  auth_entry: 3,
  primary_cta: 5,
  secondary_cta: 3,
  global_nav: 4,
  section_nav: 4,
  search_submit: 2,
  search_input: 2,
  tab_switch: 8,
};

export function buildAnalysisRawV2(analysisReport, options = {}) {
  const page = analysisReport?.page ?? {};
  const pageUrl = page.url ?? page.finalUrl ?? analysisReport?.finalUrl ?? analysisReport?.requestUrl ?? analysisReport?.originalUrl ?? '';
  const rootUrl = page.rootUrl ?? analysisReport?.site?.rootUrl ?? analysisReport?.originalUrl ?? originOf(pageUrl) ?? '';
  const elements = normalizeElements(analysisReport);

  return {
    schemaVersion: '2.0',
    artifactType: 'analysis-raw-v2',
    jobId: analysisReport?.jobId ?? analysisReport?.metadata?.jobId ?? options.jobId ?? 'unknown-analysis-job',
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    page: {
      url: pageUrl,
      rootUrl,
      title: page.title ?? analysisReport?.site?.rootHost ?? analysisReport?.rootHost ?? null,
      hostname: page.hostname ?? analysisReport?.rootHost ?? hostOf(rootUrl || pageUrl) ?? null,
      path: page.normalizedPath ?? pathOf(pageUrl) ?? null,
      viewport: page.viewport ?? analysisReport?.viewport ?? null,
      document: page.document ?? analysisReport?.document ?? null,
    },
    site: analysisReport?.site ?? compactObject({
      rootUrl,
      rootHost: analysisReport?.rootHost ?? hostOf(rootUrl || pageUrl),
      crawlSummary: analysisReport?.crawlSummary,
      graphStats: analysisReport?.graphStats,
    }),
    pageReadiness: analysisReport?.pageReadiness ?? { ready: true },
    screenshotPath: options.screenshotPath
      ?? analysisReport?.screenshotPath
      ?? analysisReport?.screenshot_path
      ?? page.screenshots?.baseline
      ?? '',
    elements,
    actionCandidates: analysisReport?.actionCandidates ?? undefined,
    assertionTargets: analysisReport?.assertionTargets ?? undefined,
    functionalPaths: analysisReport?.functionalPaths ?? undefined,
    graph: analysisReport?.graph ?? undefined,
    metadata: {
      ...(analysisReport?.metadata ?? {}),
      sourceArtifactType: analysisReport?.artifactType ?? 'final-report',
    },
  };
}

export function buildAnalysisDslV1(analysisReport, options = {}) {
  const raw = options.analysisRaw ?? buildAnalysisRawV2(analysisReport, options);
  const elements = raw.elements ?? [];
  const pageRefs = buildPageRefs(analysisReport, raw, elements);
  const context = buildDslContext(pageRefs, raw);
  const actionCandidates = Array.isArray(analysisReport?.actionCandidates)
    ? analysisReport.actionCandidates
    : elements.map(toActionCandidate).filter(Boolean);
  const assertionTargets = Array.isArray(analysisReport?.assertionTargets)
    ? analysisReport.assertionTargets
    : elements.map(toAssertionTarget).filter(Boolean);
  const selectedActions = selectActionCandidates(actionCandidates, options.actionLimit ?? DSL_ACTION_LIMIT);
  const selectedAssertions = selectAssertionTargets(assertionTargets, options.assertionLimit ?? DSL_ASSERTION_LIMIT);
  const selectedElements = selectElementsForDsl(elements, selectedActions, selectedAssertions, options.elementLimit ?? DSL_ELEMENT_LIMIT);

  return {
    schemaVersion: '1.0',
    artifactType: 'analysis-dsl',
    source: {
      analysisRawRef: options.analysisRawRef ?? 'analysis-raw-v2.json',
      analysisSummaryRef: options.analysisSummaryRef,
      siteSummaryRef: options.siteSummaryRef,
      jobId: raw.jobId,
      generatedAt: options.generatedAt ?? new Date().toISOString(),
    },
    Page: {
      url: raw.page?.url ?? '',
      title: raw.page?.title ?? '',
      host: raw.page?.hostname ?? '',
      path: raw.page?.path ?? '',
      summary: compactPageSummary(raw),
    },
    Pages: pageRefs,
    Readiness: {
      ready: raw.pageReadiness?.ready ?? !raw.pageReadiness?.requiresWaitBeforeAssertions,
      introOverlayPresent: raw.pageReadiness?.introOverlay?.present === true || raw.pageReadiness?.introPresent === true,
      notes: readinessNotes(raw.pageReadiness),
    },
    Elements: selectedElements.map(element => toDslElement(element, context)),
    Actions: selectedActions.map(candidate => toDslAction(candidate, context)),
    Assertions: selectedAssertions.map(target => toDslAssertion(target, context)),
    Risks: buildRisks(raw, analysisReport),
    FunctionalPaths: Array.isArray(analysisReport?.functionalPaths)
      ? analysisReport.functionalPaths.slice(0, 20)
      : undefined,
  };
}

export function toYaml(value) {
  return `${renderYaml(value, 0)}\n`;
}

function normalizeElements(analysisReport) {
  const source = Array.isArray(analysisReport?.elements)
    ? analysisReport.elements
    : Array.isArray(analysisReport?.nodes)
      ? analysisReport.nodes
      : [];

  return source.map((element, index) => {
    const id = element.qualifiedId ?? element.id ?? element.nodeId ?? `element-${index + 1}`;
    const tag = element.tag ?? element.tagName ?? 'unknown';
    const selectors = normalizeSelectors(element);
    const bbox = normalizeBox(element.bbox ?? element.bounding_box ?? element.boundingBox);
    return {
      id,
      qualifiedId: element.qualifiedId ?? id,
      nodeId: element.nodeId ?? element.id ?? id,
      sourceNodeId: element.sourceNodeId ?? undefined,
      pageUrl: element.pageUrl ?? analysisReport?.page?.url ?? analysisReport?.page?.finalUrl ?? undefined,
      tag,
      tagName: element.tagName ?? tag,
      text: element.text ?? '',
      normalizedText: normalizeText(element.normalizedText ?? element.text),
      accessibleName: element.accessibleName ?? element.name ?? element.ariaLabel ?? undefined,
      role: element.role ?? element.ariaRole ?? null,
      ariaRole: element.ariaRole ?? element.role ?? null,
      href: element.href ?? null,
      targetUrl: element.targetUrl ?? element.href ?? null,
      placeholder: element.placeholder ?? element.attributes?.placeholder ?? null,
      label: element.label ?? null,
      attributes: element.attributes ?? {},
      aria: element.aria ?? {},
      state: element.state ?? {},
      selectors,
      locators: selectors,
      selectorHint: element.selectorHint ?? selectors[0]?.value ?? null,
      bounding_box: bbox ?? undefined,
      bbox: bbox ?? undefined,
      is_visible: element.is_visible ?? element.visibility?.visible ?? true,
      visibility: element.visibility ?? { visible: element.is_visible ?? true },
      neighbors: element.neighbors ?? undefined,
      frame: element.frame ?? undefined,
      quality: element.quality ?? undefined,
      focus: element.focus ?? undefined,
      category: element.category ?? element.functionalCategory ?? undefined,
      importance: element.importance ?? undefined,
      purpose: element.purpose ?? undefined,
      actionType: element.actionType ?? undefined,
      pageIndex: element.pageIndex ?? undefined,
      pageTitle: element.pageTitle ?? undefined,
      pageArtifactSafeName: element.pageArtifactSafeName ?? undefined,
      pageReportPath: element.pageReportPath ?? undefined,
      interactionModel: element.interactionModel ?? undefined,
    };
  });
}

function normalizeSelectors(element) {
  const source = Array.isArray(element.selectors)
    ? element.selectors
    : Array.isArray(element.locators)
      ? element.locators
      : [];
  const selectors = [];
  const addSelector = (selector) => {
    const strategy = selector.strategy ?? 'css';
    const value = String(selector.value ?? selector.role ?? selector.name ?? '').trim();
    if (!strategy || !value) return;
    const normalized = compactObject({
      strategy,
      value,
      role: selector.role,
      name: selector.name,
      confidence: selector.confidence ?? 0.8,
      uniqueness: selector.uniqueness ?? null,
      source: selector.source ?? 'analysis',
      stabilityReasons: selector.stabilityReasons ?? [],
    });
    const key = `${normalized.strategy}\0${normalized.value}\0${normalized.role ?? ''}\0${normalized.name ?? ''}`;
    if (!selectors.some(item => `${item.strategy}\0${item.value}\0${item.role ?? ''}\0${item.name ?? ''}` === key)) {
      selectors.push(normalized);
    }
  };

  for (const selector of source) addSelector(selector);

  const attributes = element.attributes ?? {};
  const testId = attributes['data-testid'] ?? attributes['data-test'] ?? attributes['data-qa'];
  if (testId) addSelector({ strategy: 'testId', value: String(testId), confidence: 0.95, source: 'attribute' });

  const role = element.role ?? element.ariaRole ?? inferImplicitRole(element);
  const name = element.accessibleName ?? element.name ?? element.ariaLabel ?? element.label ?? element.text;
  const safeName = truncate(name, 80);
  if (role && safeName) {
    addSelector({ strategy: 'role', value: role, role, name: safeName, confidence: 0.9, source: 'semantic' });
  }
  if (element.label) addSelector({ strategy: 'label', value: element.label, confidence: 0.85, source: 'semantic' });
  if (element.placeholder ?? attributes.placeholder) {
    addSelector({ strategy: 'placeholder', value: element.placeholder ?? attributes.placeholder, confidence: 0.85, source: 'semantic' });
  }

  const tag = String(element.tag ?? element.tagName ?? '').toLowerCase();
  const safeText = truncate(element.text ?? element.accessibleName ?? element.label, 80);
  if (safeText && ['a', 'button', 'summary', 'label'].includes(tag)) {
    addSelector({ strategy: 'text', value: safeText, confidence: 0.75, source: 'semantic' });
  }

  const selectorHint = String(element.selectorHint ?? '').trim();
  if (selectorHint && isLikelyCssSelector(selectorHint)) {
    addSelector({ strategy: 'css', value: selectorHint, confidence: 0.5, uniqueness: null, source: 'selectorHint' });
  }
  return selectors;
}

function inferImplicitRole(element) {
  const tag = String(element.tag ?? element.tagName ?? '').toLowerCase();
  const type = String(element.attributes?.type ?? element.type ?? '').toLowerCase();
  if (tag === 'a' && (element.href || element.targetUrl)) return 'link';
  if (tag === 'button') return 'button';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'select') return 'combobox';
  if (tag === 'input') {
    if (['button', 'submit', 'reset'].includes(type)) return 'button';
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'range') return 'slider';
    if (type === 'search') return 'searchbox';
    return 'textbox';
  }
  return null;
}

function isLikelyCssSelector(value) {
  const selector = String(value ?? '').trim();
  if (!selector) return false;
  if (/^[#.\[]/.test(selector)) return true;
  if (/^[a-z][a-z0-9-]*(?:[.#:[\s>+~]|$)/i.test(selector)) return true;
  return false;
}

function toDslElement(element, context) {
  const rawRef = rawRefFor(element, context);
  const state = compactObject({
    visible: (element.visibility?.visible ?? element.is_visible) === false ? false : undefined,
    disabled: element.state?.disabled,
    checked: element.state?.checked,
    expanded: element.state?.expanded,
  });
  return compactObject({
    id: element.id,
    type: element.category ?? element.tag ?? 'element',
    label: elementDisplayLabel(element) ?? humanizeToken(element.purpose ?? element.category ?? element.tag ?? 'element'),
    role: element.role ?? null,
    state: Object.keys(state).length ? state : undefined,
    action: mapDslElementAction(element.actionType ?? inferActionType(element)),
    importance: element.importance ?? inferImportance(element),
    rawRef,
  });
}

function toDslAction(candidate, context) {
  const nodeId = candidate.nodeId ?? candidate.id ?? candidate.rawRef?.elementId;
  const safety = compactObject({
    autoScenarioEligible: candidate.autoScenarioEligible === false ? false : undefined,
    reviewNeeded: candidate.reviewNeeded,
    exclusionReason: candidate.exclusionReason,
  });
  return compactObject({
    id: `action-${nodeId ?? hashLabel(candidate.text ?? candidate.purpose ?? 'candidate')}`,
    type: candidate.purpose ?? candidate.category ?? 'interaction',
    elementId: nodeId ?? 'unknown-element',
    label: actionDisplayLabel(candidate),
    recommendedStepType: mapRecommendedStepType(candidate.actionType),
    expectedSignals: expectedSignalsFor(candidate),
    inputHint: candidate.inputHint,
    rawRef: rawRefFor({ id: nodeId ?? 'unknown-element', pageUrl: candidate.pageUrl, pageArtifactSafeName: candidate.pageArtifactSafeName }, context),
    safety: Object.keys(safety).length ? safety : undefined,
  });
}

function toDslAssertion(target, context) {
  const nodeId = target.nodeId ?? target.id ?? target.rawRef?.elementId;
  return compactObject({
    id: `assert-${nodeId ?? hashLabel(target.text ?? 'target')}`,
    targetElementId: nodeId,
    matcher: 'toBeVisible',
    valueHint: truncate(target.text ?? target.label ?? '', 200),
    rawRef: rawRefFor({ id: nodeId ?? 'unknown-element', pageUrl: target.pageUrl, pageArtifactSafeName: target.pageArtifactSafeName }, context),
  });
}

function toActionCandidate(element) {
  const actionType = element.actionType ?? inferActionType(element);
  if (!['click', 'fill', 'select', 'check', 'uncheck', 'press'].includes(actionType)) return null;
  return {
    nodeId: element.id,
    category: element.category ?? element.tag,
    purpose: element.purpose ?? `${actionType}_${element.category ?? element.tag}`,
    actionType,
    importance: element.importance ?? inferImportance(element),
    text: element.text || element.accessibleName || element.label || element.placeholder,
    targetUrl: element.targetUrl ?? element.href,
    pageUrl: element.pageUrl,
    pageArtifactSafeName: element.pageArtifactSafeName,
    candidateConfidence: element.quality?.candidateConfidence,
    autoScenarioEligible: true,
  };
}

function toAssertionTarget(element) {
  if (!element.text && !element.accessibleName) return null;
  if (['input', 'button', 'a', 'select', 'textarea'].includes(String(element.tag).toLowerCase())) return null;
  return {
    nodeId: element.id,
    category: element.category ?? element.tag,
    tag: element.tag,
    text: element.text || element.accessibleName,
    importance: element.importance ?? inferImportance(element),
  };
}

function buildPageRefs(analysisReport, raw, elements) {
  const pages = new Map();
  const pageReports = Array.isArray(analysisReport?.pageReports) ? analysisReport.pageReports : [];
  const pageSummaries = Array.isArray(analysisReport?.pageSummaries) ? analysisReport.pageSummaries : [];

  for (const report of pageReports) {
    const key = report.artifactSafeName ?? report.pageArtifactSafeName ?? pageIdFromUrl(report.url ?? report.page?.url);
    addPage(key, {
      url: report.url ?? report.page?.url,
      title: report.title ?? report.page?.title,
      path: report.normalizedPath ?? report.page?.normalizedPath,
      authMode: report.authMode,
    });
  }
  for (const summary of pageSummaries) {
    const key = summary.artifactSafeName ?? summary.pageArtifactSafeName ?? pageIdFromUrl(summary.url ?? summary.page?.url);
    addPage(key, {
      url: summary.url ?? summary.page?.url,
      title: summary.title ?? summary.page?.title,
      path: summary.normalizedPath ?? summary.page?.normalizedPath,
      authMode: summary.authMode,
    });
  }
  for (const element of elements) {
    const key = element.pageArtifactSafeName ?? pageIdFromElementId(element.id) ?? pageIdFromUrl(element.pageUrl);
    addPage(key, {
      url: element.pageUrl,
      title: element.pageTitle,
      path: pathOf(element.pageUrl),
    });
  }
  if (pages.size === 0) {
    addPage('page-1', { url: raw.page?.url, title: raw.page?.title, path: raw.page?.path });
  }

  return [...pages.values()]
    .filter(page => page.url || page.title || page.path)
    .slice(0, 20);

  function addPage(key, page) {
    if (!key) return;
    const existing = pages.get(key) ?? { pageId: key };
    pages.set(key, compactObject({
      ...existing,
      pageId: key,
      url: existing.url ?? page.url,
      title: existing.title ?? page.title,
      path: existing.path ?? page.path,
      authMode: existing.authMode ?? page.authMode,
    }));
  }
}

function buildDslContext(pageRefs, raw) {
  const pageIdByUrl = new Map();
  for (const page of pageRefs) {
    if (page.url) pageIdByUrl.set(normalizeUrlKey(page.url), page.pageId);
  }
  return { defaultPageUrl: raw.page?.url ?? null, pageIdByUrl };
}

function selectActionCandidates(candidates, limit) {
  const selected = [];
  const seen = new Set();
  const typeCounts = new Map();
  const sorted = [...candidates].filter(shouldKeepActionCandidate).sort((a, b) => actionScore(b) - actionScore(a));

  for (const candidate of sorted) {
    const type = candidate.purpose ?? candidate.category ?? candidate.actionType ?? 'action';
    const count = typeCounts.get(type) ?? 0;
    if (count >= (DSL_ACTION_TYPE_CAPS[type] ?? DSL_MAX_ACTIONS_PER_TYPE)) continue;
    const key = actionSemanticKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    typeCounts.set(type, count + 1);
    selected.push(candidate);
    if (selected.length >= limit) break;
  }
  return selected.sort((a, b) => stablePageOrder(a) - stablePageOrder(b) || actionScore(b) - actionScore(a));
}

function selectAssertionTargets(targets, limit) {
  const seen = new Set();
  const result = [];
  for (const target of [...targets].sort((a, b) => importanceScore(b.importance) - importanceScore(a.importance))) {
    const label = meaningfulText(target.text ?? target.label);
    if (!label) continue;
    const key = `${pageKeyOf(target)}|${normalizeKey(label)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(target);
    if (result.length >= limit) break;
  }
  return result;
}

function selectElementsForDsl(elements, selectedActions, selectedAssertions, limit) {
  const wanted = new Set([
    ...selectedActions.map(action => action.nodeId ?? action.id).filter(Boolean),
    ...selectedAssertions.map(assertion => assertion.nodeId ?? assertion.id).filter(Boolean),
  ]);
  const selected = [];
  const seen = new Set();
  const categoryCounts = new Map();

  for (const element of elements) {
    if (!wanted.has(element.id)) continue;
    const key = elementSemanticKey(element);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(element);
    if (selected.length >= limit) break;
  }

  if (selected.length >= limit) return selected;

  const fillers = elements
    .filter(element => !wanted.has(element.id) && elementDisplayLabel(element))
    .sort((a, b) => importanceScore(b.importance) - importanceScore(a.importance));
  for (const element of fillers) {
    const category = element.category ?? element.tag ?? 'element';
    const count = categoryCounts.get(category) ?? 0;
    if (count >= 4) continue;
    const key = elementSemanticKey(element);
    if (seen.has(key)) continue;
    seen.add(key);
    categoryCounts.set(category, count + 1);
    selected.push(element);
    if (selected.length >= limit) break;
  }
  return selected;
}

function shouldKeepActionCandidate(candidate) {
  const type = candidate.purpose ?? candidate.category ?? '';
  const label = meaningfulText(candidate.text ?? candidate.label);
  if (candidate.autoScenarioEligible === false && !label) return false;
  if (candidate.reviewNeeded && !label) return false;
  if (['auth_entry', 'search_submit', 'global_nav', 'secondary_cta', 'primary_cta'].includes(type) && !label) return false;
  return true;
}

function actionScore(candidate) {
  let score = importanceScore(candidate.importance);
  if (candidate.autoScenarioEligible) score += 3;
  if (meaningfulText(candidate.text ?? candidate.label)) score += 2;
  if (candidate.candidateConfidence) score += Number(candidate.candidateConfidence);
  if (candidate.reviewNeeded) score -= 2;
  if (candidate.exclusionReason) score -= 2;
  return score;
}

function actionSemanticKey(candidate) {
  const type = candidate.purpose ?? candidate.category ?? candidate.actionType ?? 'action';
  const label = normalizeKey(meaningfulText(candidate.text ?? candidate.label) ?? type);
  return `${pageKeyOf(candidate)}|${type}|${label}`;
}

function elementSemanticKey(element) {
  const label = normalizeKey(elementDisplayLabel(element) ?? element.category ?? element.tag ?? element.id);
  return `${pageKeyOf(element)}|${element.category ?? element.tag}|${label}`;
}

function elementDisplayLabel(element) {
  return meaningfulText(element.accessibleName)
    ?? meaningfulText(element.label)
    ?? meaningfulText(element.placeholder)
    ?? meaningfulText(element.text);
}

function actionDisplayLabel(candidate) {
  return meaningfulText(candidate.text ?? candidate.label)
    ?? humanizeToken(candidate.purpose ?? candidate.category ?? candidate.actionType ?? 'action');
}

function meaningfulText(value) {
  const text = truncate(value, 160);
  if (!text || isGeneratedNodeLabel(text)) return null;
  return text;
}

function isGeneratedNodeLabel(value) {
  return /^p\d+_.+:node-\d+$/i.test(value) || /^node-\d+$/i.test(value);
}

function rawRefFor(item, context) {
  return compactObject({ elementId: item.id, pageId: pageIdFor(item, context) });
}

function pageIdFor(item, context) {
  if (item.pageArtifactSafeName) return item.pageArtifactSafeName;
  if (item.pageUrl) return context.pageIdByUrl.get(normalizeUrlKey(item.pageUrl)) ?? pageIdFromUrl(item.pageUrl);
  return pageIdFromElementId(item.id);
}

function pageKeyOf(item) {
  return item.pageArtifactSafeName ?? pageIdFromElementId(item.nodeId ?? item.id) ?? normalizeUrlKey(item.pageUrl ?? '') ?? 'page';
}

function pageIdFromElementId(value) {
  const match = String(value ?? '').match(/^(p\d+[^:]*):/);
  return match?.[1] ?? null;
}

function pageIdFromUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const suffix = `${url.hostname}${url.pathname}`.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    return suffix ? `page_${suffix.slice(0, 60)}` : null;
  } catch {
    return null;
  }
}

function stablePageOrder(item) {
  const match = String(item.nodeId ?? item.id ?? '').match(/^p(\d+)_/);
  return match ? Number(match[1]) : 9999;
}

function normalizeUrlKey(value) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname.replace(/\/+$/, '') || '/'}`;
  } catch {
    return String(value ?? '');
  }
}

function normalizeKey(value) {
  return normalizeText(value).toLowerCase();
}

function importanceScore(value) {
  return { high: 3, medium: 2, low: 1 }[value] ?? 0;
}

function humanizeToken(value) {
  return normalizeText(value).replace(/[_-]+/g, ' ') || 'item';
}

function mapRecommendedStepType(actionType) {
  const type = String(actionType ?? '').toLowerCase();
  if (type === 'navigate') return 'click';
  if (type === 'toggle') return 'check';
  if (type === 'scrolltoelement') return 'scrollToElement';
  if (type === 'waitfor') return 'waitFor';
  if (['goto', 'fill', 'click', 'expect', 'capture', 'scroll', 'select', 'check', 'uncheck', 'press', 'action', 'flow'].includes(type)) return type;
  return 'click';
}

function mapDslElementAction(actionType) {
  const type = String(actionType ?? '').toLowerCase();
  if (type === 'navigate') return 'navigate';
  if (type === 'toggle') return 'toggle';
  return mapRecommendedStepType(type);
}

function buildRisks(raw, analysisReport) {
  const risks = [];
  for (const warning of analysisReport?.warnings ?? raw.warnings ?? []) {
    risks.push({ type: 'analysis_warning', severity: 'warning', message: truncate(String(warning), 500) });
  }
  for (const risk of raw.pageReadiness?.risks ?? []) {
    risks.push({ type: 'readiness_risk', severity: 'warning', message: truncate(String(risk), 500) });
  }
  if (raw.pageReadiness?.introOverlay?.present) {
    risks.push({ type: 'intro_overlay', severity: 'warning', message: 'Intro overlay may need to clear before assertions.' });
  }
  return risks;
}

function expectedSignalsFor(candidate) {
  if (candidate.targetUrl) return ['urlChangedOptional'];
  if (candidate.interactionModel === 'form_interaction') return ['domChanged'];
  return [];
}

function readinessNotes(pageReadiness) {
  const notes = [];
  if (!pageReadiness) return notes;
  if (pageReadiness.requiresWaitBeforeAssertions) notes.push('Wait before assertions is recommended.');
  if (pageReadiness.introOverlay?.present || pageReadiness.introPresent) notes.push('Intro overlay detected.');
  return notes;
}

function compactPageSummary(raw) {
  const host = raw.page?.hostname ?? raw.site?.rootHost ?? null;
  const title = raw.page?.title && raw.page.title !== host ? raw.page.title : null;
  const path = raw.page?.path && raw.page.path !== '/' ? raw.page.path : null;
  const analyzed = raw.site?.crawlSummary?.totalPagesAnalyzed;
  const pieces = [title, host, path, analyzed ? `${analyzed} analyzed pages` : null].filter(Boolean);
  return truncate(pieces.join(' / '), 1000);
}

function normalizeBox(box) {
  if (!box) return null;
  const source = box.document ?? box;
  const normalized = {
    x: Number(source.x),
    y: Number(source.y),
    width: Number(source.width),
    height: Number(source.height),
  };
  return Object.values(normalized).every(Number.isFinite) ? normalized : null;
}

function inferActionType(element) {
  const category = String(element.category ?? '').toLowerCase();
  const tag = String(element.tag ?? '').toLowerCase();
  if (['input', 'search'].includes(category) || ['input', 'textarea'].includes(tag)) return 'fill';
  if (category === 'dropdown' || tag === 'select') return 'select';
  if (category === 'checkbox') return 'check';
  return 'click';
}

function inferImportance(element) {
  const category = String(element.category ?? '').toLowerCase();
  if (['button', 'form', 'input', 'search'].includes(category)) return 'high';
  if (['nav', 'tab', 'dropdown', 'checkbox'].includes(category)) return 'medium';
  return 'low';
}

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function truncate(value, max) {
  const normalized = normalizeText(value);
  return normalized.length > max ? normalized.slice(0, Math.max(0, max - 1)) + '…' : normalized;
}

function compactObject(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined && value !== null));
}

function originOf(value) {
  try { return value ? new URL(value).origin : null; } catch { return null; }
}

function hostOf(value) {
  try { return value ? new URL(value).host : null; } catch { return null; }
}

function pathOf(value) {
  try { return value ? new URL(value).pathname : null; } catch { return null; }
}

function hashLabel(value) {
  let hash = 0;
  for (const char of String(value)) hash = ((hash << 5) - hash) + char.charCodeAt(0);
  return Math.abs(hash).toString(36);
}

function renderYaml(value, indent) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return value.map(item => {
      if (isInlineValue(item)) return `${pad}- ${yamlScalar(item)}`;
      return `${pad}-\n${renderYaml(item, indent + 2)}`;
    }).join('\n');
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return '{}';
    return entries.map(([key, item]) => {
      if (isInlineValue(item)) return `${pad}${key}: ${yamlScalar(item)}`;
      return `${pad}${key}:\n${renderYaml(item, indent + 2)}`;
    }).join('\n');
  }
  return `${pad}${yamlScalar(value)}`;
}

function isInlineValue(value) {
  if (value == null || ['string', 'number', 'boolean'].includes(typeof value)) return true;
  if (Array.isArray(value)) return value.length === 0 || (value.length <= 4 && value.every(isInlineValue));
  if (value && typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

function yamlScalar(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(yamlScalar).join(', ')}]`;
  if (value && typeof value === 'object') return '{}';
  return JSON.stringify(String(value));
}