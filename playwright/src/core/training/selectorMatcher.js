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
    const roleMatched = role && elementRole === role;
    if (roleMatched) add(4, 'role_match');
    if (roleMatched && name) {
      const textScore = textMatchScore(name, text);
      if (textScore.score > 0) add(textScore.score, `role_name_${textScore.reason}`);
      const accessibleNameScore = textMatchScore(name, normalize(element.accessibleName));
      if (accessibleNameScore.score > 0) add(accessibleNameScore.score, `accessible_name_${accessibleNameScore.reason}`);
    }
  }
  if (strategy === 'label' && value) {
    const match = textMatchScore(value, label);
    if (match.score > 0) add(Math.min(10, match.score + 4), `label_${match.reason}`);
  }
  if (strategy === 'placeholder' && value) {
    const match = textMatchScore(value, placeholder);
    if (match.score > 0) add(Math.min(10, match.score + 4), `placeholder_${match.reason}`);
  }
  if (strategy === 'text' && value) {
    const match = textMatchScore(value, text);
    if (match.score > 0) add(Math.min(8, match.score + 2), `text_${match.reason}`);
  }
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

function textMatchScore(expected, actual) {
  if (!expected || !actual) return { score: 0, reason: null };
  if (expected === actual) return { score: 6, reason: 'exact' };
  if (actual.includes(expected)) return { score: 2, reason: 'contains_expected' };
  if (!expected.includes(actual)) return { score: 0, reason: null };

  const expectedTokens = expected.split(/\s+/).filter(Boolean);
  const actualTokens = actual.split(/\s+/).filter(Boolean);
  const matched = actual.length >= 2
    && expected.length <= actual.length + 20
    && expectedTokens.length <= actualTokens.length + 2;
  return matched
    ? { score: 1, reason: 'expected_contains_actual' }
    : { score: 0, reason: null };
}

function normalize(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}
