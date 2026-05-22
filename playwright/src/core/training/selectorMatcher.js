const DEFAULT_MIN_CONFIDENCE = 0.65;

export function attachAnalysisMatches(actionSequence, analysisReport, options = {}) {
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const elements = Array.isArray(analysisReport?.elements) ? analysisReport.elements : [];
  if (!elements.length) {
    return {
      actionSequence,
      selectorMatchReport: buildReport(actionSequence.actions ?? [], false),
    };
  }

  const actions = (actionSequence.actions ?? []).map(action => {
    if (!action.selector) return action;

    const candidates = elements
      .map(element => scoreElement(action.selector, element))
      .filter(match => match.confidence > 0)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 3);

    const best = candidates[0] ?? null;
    const selector = {
      ...action.selector,
      candidateMatches: candidates.map(toCandidateMatch),
    };

    if (!best || best.confidence < minConfidence) {
      return { ...action, selector, unresolvedReason: 'no_analysis_element_match' };
    }

    return {
      ...action,
      selector,
      targetRef: {
        nodeId: nodeIdOf(best.element),
        rawRef: {
          elementId: nodeIdOf(best.element),
          qualifiedId: best.element.qualifiedId ?? null,
          pageUrl: best.element.pageUrl ?? null,
        },
        matchConfidence: best.confidence,
      },
    };
  });

  const matchedSequence = { ...actionSequence, actions };
  return {
    actionSequence: matchedSequence,
    selectorMatchReport: buildReport(actions, true),
  };
}

function buildReport(actions, analysisReportLoaded) {
  const actionable = actions.filter(action => action.selector);
  const matched = actionable.filter(action => action.targetRef?.nodeId);
  const unresolved = actionable.filter(action => !action.targetRef?.nodeId);
  return {
    schemaVersion: '1.0',
    artifactType: 'selector-match-report',
    analysisReportLoaded,
    actionCount: actions.length,
    selectorActionCount: actionable.length,
    matchedSelectorCount: matched.length,
    unresolvedSelectorCount: unresolved.length,
    matchRate: actionable.length ? Number((matched.length / actionable.length).toFixed(4)) : 1,
    unresolvedActions: unresolved.map(action => ({
      actionId: action.actionId,
      api: action.api,
      selector: action.selector,
      reason: action.unresolvedReason ?? 'missing_selector_or_match',
    })),
  };
}

function scoreElement(selector, element) {
  const reasons = [];
  let score = 0;
  const strategy = selector.strategy;
  const value = normalize(selector.value);
  const role = normalize(selector.role);
  const name = normalize(selector.name);

  const elementId = normalize(element.id ?? element.nodeId ?? element.qualifiedId);
  const elementRole = normalize(element.role ?? element.ariaRole ?? inferImplicitRole(element));
  const text = normalize(element.text ?? element.normalizedText ?? element.accessibleName);
  const label = normalize(element.label);
  const placeholder = normalize(element.placeholder);
  const attributes = element.attributes ?? {};
  const attrId = normalize(attributes.id);
  const testId = normalize(attributes['data-testid'] ?? attributes['data-test'] ?? attributes['data-qa']);
  const selectorValues = Array.isArray(element.selectors)
    ? element.selectors.map(sel => normalize(sel.value)).filter(Boolean)
    : [];
  const selectorHint = normalize(element.selectorHint);

  if (strategy === 'testId' && value && testId === value) add(10, 'testid_exact');
  if (strategy === 'role') {
    if (role && elementRole === role) add(4, 'role_match');
    if (name && textMatches(name, text)) add(6, 'role_name_match');
    if (name && textMatches(name, normalize(element.accessibleName))) add(6, 'accessible_name_match');
  }
  if (strategy === 'label' && value && textMatches(value, label)) add(10, 'label_match');
  if (strategy === 'placeholder' && value && textMatches(value, placeholder)) add(10, 'placeholder_match');
  if (strategy === 'text' && value && textMatches(value, text)) add(8, 'text_match');
  if (strategy === 'css' && value) {
    if (value.startsWith('#') && [elementId, attrId].includes(normalize(value.slice(1)))) add(9, 'css_id_match');
    if (selectorValues.includes(value) || selectorHint === value) add(8, 'selector_exact');
  }

  return {
    element,
    confidence: Math.min(1, Number((score / 10).toFixed(4))),
    reasons,
  };

  function add(points, reason) {
    score += points;
    reasons.push(reason);
  }
}

function toCandidateMatch(match) {
  return {
    nodeId: nodeIdOf(match.element),
    confidence: match.confidence,
    reasons: match.reasons,
  };
}

function nodeIdOf(element) {
  return element.qualifiedId ?? element.id ?? element.nodeId ?? null;
}

function inferImplicitRole(element) {
  const tag = normalize(element.tag ?? element.tagName);
  const type = normalize(element.attributes?.type ?? element.type);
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

function textMatches(expected, actual) {
  if (!expected || !actual) return false;
  if (expected === actual || actual.includes(expected)) return true;
  if (!expected.includes(actual)) return false;

  const expectedTokens = expected.split(/\s+/).filter(Boolean);
  const actualTokens = actual.split(/\s+/).filter(Boolean);
  return actual.length >= 2
    && expected.length <= actual.length + 20
    && expectedTokens.length <= actualTokens.length + 2;
}

function normalize(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}
