const URL_ATTRIBUTE_NAMES = new Set(['href']);

export function compareUrlAttributeValues(attribute, actual, expected, baseUrl = null) {
  if (!URL_ATTRIBUTE_NAMES.has(String(attribute ?? '').toLowerCase())) return null;
  if (actual == null || expected == null) return null;

  const actualNormalized   = normalizeUrlForAttributeCompare(actual, baseUrl);
  const expectedNormalized = normalizeUrlForAttributeCompare(expected, baseUrl);
  if (!actualNormalized || !expectedNormalized) return null;
  if (actualNormalized !== expectedNormalized) return null;

  return {
    matchMode: 'urlEquivalent',
    actualNormalized,
    expectedNormalized,
  };
}

export function readPageUrl(page) {
  try { return page?.url?.() ?? null; } catch { return null; }
}

function normalizeUrlForAttributeCompare(value, baseUrl = null) {
  const raw = String(value ?? '').trim();
  if (!raw) return raw;

  for (const base of buildBaseCandidates(baseUrl)) {
    try { return new URL(raw, base).href; } catch { /* try next base */ }
  }

  try { return encodeURI(decodeURI(raw)); } catch {
    try { return encodeURI(raw); } catch { return raw; }
  }
}

function buildBaseCandidates(baseUrl) {
  const candidates = [];
  const rawBase = String(baseUrl ?? '').trim();
  if (rawBase) candidates.push(rawBase);
  candidates.push('http://autoqa.local/');
  return candidates;
}