const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * Build a robots.txt policy for one crawl origin.
 * Missing/unreachable robots.txt is treated as allow, while explicit Disallow
 * rules are enforced when the policy is enabled.
 *
 * @param {string} rootUrl
 * @param {{ enabled?: boolean, userAgent?: string, timeoutMs?: number }} [opts]
 */
export async function createRobotsTxtPolicy(rootUrl, opts = {}) {
  const enabled = opts.enabled !== false;
  const userAgent = String(opts.userAgent || 'AutoQA').trim() || 'AutoQA';
  const timeoutMs = Math.max(500, Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const origin = safeOrigin(rootUrl);

  const disabledPolicy = {
    enabled,
    userAgent,
    origin,
    robotsUrl: origin ? `${origin}/robots.txt` : null,
    fetched: false,
    status: enabled ? 'invalid_origin' : 'disabled',
    groups: [],
    async isAllowed(url) {
      return { allowed: true, reason: enabled ? 'invalid_origin' : 'robots_disabled', rule: null };
    },
    toReport() {
      return summarizePolicy(this);
    },
  };

  if (!enabled || !origin) return disabledPolicy;

  const robotsUrl = `${origin}/robots.txt`;
  let status = 'unavailable';
  let statusCode = null;
  let groups = [];

  let timer = null;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetch(robotsUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': userAgent },
    });
    statusCode = response.status;

    if (response.status === 404 || response.status === 410) {
      status = 'not_found';
    } else if (!response.ok) {
      status = `http_${response.status}`;
    } else {
      const text = await response.text();
      groups = parseRobotsTxt(text);
      status = 'loaded';
    }
  } catch (err) {
    status = err.name === 'AbortError' ? 'timeout' : 'fetch_failed';
  } finally {
    if (timer) clearTimeout(timer);
  }

  return {
    enabled,
    userAgent,
    origin,
    robotsUrl,
    fetched: status === 'loaded',
    status,
    statusCode,
    groups,
    async isAllowed(url) {
      const target = safeUrl(url);
      if (!target) return { allowed: true, reason: 'invalid_url', rule: null };
      if (target.origin !== origin) return { allowed: true, reason: 'different_origin', rule: null };
      if (status !== 'loaded') return { allowed: true, reason: status, rule: null };

      const decision = evaluateRobots(groups, userAgent, `${target.pathname}${target.search}`);
      return {
        allowed: decision.allowed,
        reason: decision.allowed ? 'allowed_by_robots' : 'disallowed_by_robots',
        rule: decision.rule,
      };
    },
    toReport() {
      return summarizePolicy(this);
    },
  };
}

export function parseRobotsTxt(text) {
  const groups = [];
  let current = null;
  let hasRules = false;

  const pushCurrent = () => {
    if (current && current.userAgents.length > 0) groups.push(current);
    current = null;
    hasRules = false;
  };

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const sep = line.indexOf(':');
    if (sep === -1) continue;

    const key = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();

    if (key === 'user-agent') {
      if (!current || hasRules) {
        if (hasRules) pushCurrent();
        current = { userAgents: [], rules: [], crawlDelay: null };
      }
      current.userAgents.push(value.toLowerCase());
      continue;
    }

    if (!current) continue;

    if (key === 'allow' || key === 'disallow') {
      hasRules = true;
      current.rules.push({ type: key, path: value });
    } else if (key === 'crawl-delay') {
      const delay = Number(value);
      if (Number.isFinite(delay) && delay >= 0) current.crawlDelay = delay;
    }
  }

  pushCurrent();
  return groups;
}

function evaluateRobots(groups, userAgent, pathWithSearch) {
  const matchingGroups = selectGroups(groups, userAgent);
  if (matchingGroups.length === 0) return { allowed: true, rule: null };

  let best = null;
  for (const group of matchingGroups) {
    for (const rule of group.rules) {
      if (!rule.path) continue;
      if (!matchesRobotPath(rule.path, pathWithSearch)) continue;
      const score = rule.path.replace(/[\*$]/g, '').length;
      if (!best || score > best.score || (score === best.score && rule.type === 'allow')) {
        best = { ...rule, score };
      }
    }
  }

  if (!best) return { allowed: true, rule: null };
  return { allowed: best.type !== 'disallow', rule: { type: best.type, path: best.path } };
}

function selectGroups(groups, userAgent) {
  const ua = userAgent.toLowerCase();
  let bestLength = -1;
  const selected = [];

  for (const group of groups) {
    const match = group.userAgents
      .filter(Boolean)
      .find(agent => agent === '*' || ua.includes(agent));
    if (!match) continue;
    const length = match === '*' ? 0 : match.length;
    if (length > bestLength) {
      selected.length = 0;
      bestLength = length;
    }
    if (length === bestLength) selected.push(group);
  }

  return selected;
}

function matchesRobotPath(pattern, pathWithSearch) {
  if (pattern === '/') return pathWithSearch.startsWith('/');
  const anchoredEnd = pattern.endsWith('$');
  const raw = anchoredEnd ? pattern.slice(0, -1) : pattern;
  const source = raw
    .split('*')
    .map(escapeRegex)
    .join('.*');
  const regex = new RegExp(`^${source}${anchoredEnd ? '$' : ''}`);
  return regex.test(pathWithSearch);
}

function summarizePolicy(policy) {
  return {
    enabled: policy.enabled,
    userAgent: policy.userAgent,
    origin: policy.origin,
    robotsUrl: policy.robotsUrl,
    status: policy.status,
    statusCode: policy.statusCode ?? null,
    groupCount: policy.groups?.length ?? 0,
    ruleCount: (policy.groups ?? []).reduce((sum, group) => sum + (group.rules?.length ?? 0), 0),
  };
}

function safeOrigin(value) {
  const url = safeUrl(value);
  return url?.origin ?? null;
}

function safeUrl(value) {
  try { return new URL(value); } catch { return null; }
}

function escapeRegex(value) {
  return value.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
}