/**
 * core/qa-execution/report/buildMetrics.js
 *
 * QA 결과에서 사용자가 직관적으로 이해할 수 있는 품질 지표를 계산한다.
 *
 * 입력: buildSuiteReport()가 생성한 scenarioReports 배열
 * 출력: metrics 객체 (suiteReport에 포함되어 프론트엔드에 전달됨)
 *
 * 지표 구성:
 *   1. passRate            – 전체 시나리오 통과율 (%)
 *   2. flakyRate           – 재시도 후 통과한 step 비율 (%)
 *   3. assertionCoverage   – step 중 assertion이 있는 비율 (%) → 테스트 꼼꼼함
 *   4. locatorStability    – analysisRef로 직접 해결된 step 비율 (%) → UI 안정성
 *   5. selfHealingRate     – selfHealing이 적용된 step 비율 (%)
 *   6. errorDistribution   – 에러 유형별 빈도 (정렬, 상위 5개)
 *   7. featureCoverage     – 태그(기능) 단위 통과율 목록
 *   8. scenarioDepth       – 시나리오당 평균 step 수
 *   9. healthScore         – 0–100 종합 점수 (가중 평균)
 *  10. criticalPathPassed  – 'critical' 태그 시나리오 전부 통과 여부
 */

/**
 * 0–100 범위로 클램프
 * @param {number} v
 */
function clamp100(v) {
  return Math.max(0, Math.min(100, Math.round(v)));
}

/**
 * 비율(0–1)을 백분율 정수로 변환
 * @param {number} numerator
 * @param {number} denominator
 */
function pct(numerator, denominator) {
  if (denominator === 0) return null;
  return clamp100((numerator / denominator) * 100);
}

/**
 * 하나의 scenarioReport에서 step 단위 집계를 추출한다.
 * buildSummary()의 결과가 summary 필드에 있다.
 *
 * @param {object} report  – single scenario report
 * @returns {{
 *   total: number,
 *   retried: number,
 *   assertionTotal: number,
 *   directResolved: number,
 *   fallbackUsed: number,
 *   selfHealed: number,
 * }}
 */
function extractStepCounts(report) {
  const s = report.summary ?? {};
  const total         = s.total ?? 0;
  const retried       = s.retried ?? 0;
  const assertionTotal = (s.assertionPassedCount ?? 0) + (s.assertionFailedCount ?? 0);
  const fallbackUsed  = s.fallbackLocatorUsageCount ?? 0;
  const selfHealed    = s.selfHealingCount ?? 0;
  // "직접 해결" = fallback/selfHealing 없이 analysisRef로 해결된 step
  const directResolved = total - fallbackUsed;

  return { total, retried, assertionTotal, directResolved, fallbackUsed, selfHealed };
}

/**
 * 실행 계층 태그 — 테스트 분류용이므로 기능 커버리지와 분리한다.
 * 서비스 도메인 태그(@yogiyo 등)는 전체 suite 범위이므로 기능 분류에 포함하지 않는다.
 *
 * - TIER_TAGS: 실행 단계 분류 (@smoke, @regression, @baseline)
 * - DOMAIN_TAGS_PREFIX: 서비스 도메인 분류 (단어 하나짜리 서비스명 + @food_delivery 등)
 *
 * 위 패턴에 해당하지 않는 태그만 featureCoverage에 포함한다.
 */
const TIER_TAGS = new Set(['@smoke', '@regression', '@baseline', '@critical']);

/** 서비스·플랫폼 태그를 판별 (food_, delivery_ 등 도메인 접두어 패턴) */
function isDomainTag(tag) {
  return /^@(food_|delivery_|platform_|service_)/.test(tag)
    || /^@[a-z]{3,12}$/.test(tag) && !tag.includes('_');
  // 언더스코어 없는 짧은 단어(@yogiyo, @baemin 등)는 서비스명으로 간주
}

/**
 * scenarioReports 배열에서 기능 단위 태그별 통과율을 계산한다.
 * 실행 계층 태그(TIER_TAGS)와 서비스 도메인 태그는 제외한다.
 *
 * @param {object[]} scenarioReports
 * @returns {Array<{ tag: string, label: string, total: number, passed: number, passRate: number|null }>}
 */
function buildFeatureCoverage(scenarioReports) {
  /** @type {Map<string, { total: number, passed: number }>} */
  const map = new Map();

  for (const r of scenarioReports) {
    const rawTags = Array.isArray(r.tags) && r.tags.length > 0 ? r.tags : [];
    // 기능 태그만 필터링
    const featureTags = rawTags.filter(t => !TIER_TAGS.has(t) && !isDomainTag(t));
    const tags = featureTags.length > 0 ? featureTags : ['untagged'];
    const isPassed = r.status === 'passed' || r.status === 'partial';

    for (const tag of tags) {
      if (!map.has(tag)) map.set(tag, { total: 0, passed: 0 });
      const entry = map.get(tag);
      entry.total++;
      if (isPassed) entry.passed++;
    }
  }

  return [...map.entries()]
    .map(([tag, { total, passed }]) => ({
      tag,
      label: tag.replace(/^@/, '').replace(/_/g, ' '),
      total,
      passed,
      passRate: pct(passed, total),
    }))
    .sort((a, b) => (b.passRate ?? 0) - (a.passRate ?? 0));
}

/**
 * 실행 계층 태그(smoke/regression/baseline)별 통과율을 계산한다.
 *
 * @param {object[]} scenarioReports
 * @returns {Array<{ tag: string, label: string, total: number, passed: number, passRate: number|null }>}
 */
function buildTierCoverage(scenarioReports) {
  const map = new Map();

  for (const r of scenarioReports) {
    const tierTags = (r.tags ?? []).filter(t => TIER_TAGS.has(t));
    if (tierTags.length === 0) continue;
    const isPassed = r.status === 'passed' || r.status === 'partial';

    for (const tag of tierTags) {
      if (!map.has(tag)) map.set(tag, { total: 0, passed: 0 });
      const entry = map.get(tag);
      entry.total++;
      if (isPassed) entry.passed++;
    }
  }

  const TIER_LABELS = {
    '@smoke':      '스모크 테스트',
    '@regression': '회귀 테스트',
    '@baseline':   '기준선 검증',
    '@critical':   '크리티컬 패스',
  };

  return [...map.entries()]
    .map(([tag, { total, passed }]) => ({
      tag,
      label: TIER_LABELS[tag] ?? tag.replace(/^@/, ''),
      total,
      passed,
      passRate: pct(passed, total),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ko'));
}

/**
 * 에러 유형 분포를 집계하고 상위 N개를 반환한다.
 *
 * @param {object[]} scenarioReports
 * @param {number}   topN
 * @returns {Array<{ code: string, count: number }>}
 */
function buildErrorDistribution(scenarioReports, topN = 5) {
  /** @type {Map<string, number>} */
  const totals = new Map();

  for (const r of scenarioReports) {
    const dist = r.summary?.errorClassification ?? {};
    for (const [code, count] of Object.entries(dist)) {
      if (count > 0) {
        totals.set(code, (totals.get(code) ?? 0) + count);
      }
    }
  }

  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([code, count]) => ({ code, count }));
}

/**
 * 종합 건강 점수를 계산한다 (0–100).
 *
 * 가중치:
 *   passRate            40%  – 가장 중요한 지표
 *   assertionCoverage   25%  – 테스트 꼼꼼함
 *   locatorStability    20%  – UI 선택자 안정성
 *   flakyPenalty        15%  – flakyRate가 높을수록 감점
 *
 * @param {{ passRate, assertionCoverage, locatorStability, flakyRate }} metrics
 * @returns {number}
 */
function computeHealthScore({ passRate, assertionCoverage, locatorStability, flakyRate }) {
  const pr  = passRate          ?? 0;
  const ac  = assertionCoverage ?? 0;
  const ls  = locatorStability  ?? 0;
  const fr  = flakyRate         ?? 0;

  // flakyRate는 높을수록 나쁨 → 100에서 뺀 후 가중치 적용
  const flakyBonus = Math.max(0, 100 - fr * 2); // flakyRate 50% → bonus=0

  const score = pr * 0.40 + ac * 0.25 + ls * 0.20 + flakyBonus * 0.15;
  return clamp100(score);
}

/**
 * Suite 단위 QA 품질 지표를 계산한다.
 *
 * @param {object[]} scenarioReports  – buildSuiteReport의 scenarioReports
 * @returns {object}  metrics
 */
export function buildMetrics(scenarioReports) {
  if (!Array.isArray(scenarioReports) || scenarioReports.length === 0) {
    return {
      passRate:           null,
      flakyRate:          null,
      assertionCoverage:  null,
      locatorStability:   null,
      selfHealingRate:    null,
      scenarioDepth:      null,
      criticalPathPassed: null,
      healthScore:        null,
      featureCoverage:    [],
      errorDistribution:  [],
    };
  }

  const total     = scenarioReports.length;
  const passed    = scenarioReports.filter(r => r.status === 'passed').length;
  const partial   = scenarioReports.filter(r => r.status === 'partial').length;

  // Pass Rate: passed + partial을 통과로 간주
  const passRate = pct(passed + partial, total);

  // Step-level 집계
  let sumSteps = 0, sumRetried = 0, sumAssertions = 0;
  let sumDirect = 0, sumFallback = 0, sumSelfHealed = 0;

  for (const r of scenarioReports) {
    const c = extractStepCounts(r);
    sumSteps      += c.total;
    sumRetried    += c.retried;
    sumAssertions += c.assertionTotal;
    sumDirect     += c.directResolved;
    sumFallback   += c.fallbackUsed;
    sumSelfHealed += c.selfHealed;
  }

  const flakyRate         = pct(sumRetried,    sumSteps);
  const assertionCoverage = pct(sumAssertions, sumSteps);
  const locatorStability  = pct(sumDirect,     sumSteps);
  const selfHealingRate   = pct(sumSelfHealed, sumSteps);
  const scenarioDepth     = total > 0 ? Math.round(sumSteps / total) : null;

  // Critical path: 'critical' 태그가 달린 시나리오가 모두 통과했는가
  const criticalScenarios = scenarioReports.filter(r =>
    Array.isArray(r.tags) && r.tags.includes('critical')
  );
  const criticalPathPassed =
    criticalScenarios.length === 0
      ? null  // critical 태그 없으면 측정 불가
      : criticalScenarios.every(r => r.status === 'passed' || r.status === 'partial');

  const featureCoverage   = buildFeatureCoverage(scenarioReports);
  const tierCoverage      = buildTierCoverage(scenarioReports);
  const errorDistribution = buildErrorDistribution(scenarioReports);

  const healthScore = computeHealthScore({
    passRate:          passRate ?? 0,
    assertionCoverage: assertionCoverage ?? 0,
    locatorStability:  locatorStability ?? 0,
    flakyRate:         flakyRate ?? 0,
  });

  return {
    passRate,
    flakyRate,
    assertionCoverage,
    locatorStability,
    selfHealingRate,
    scenarioDepth,
    criticalPathPassed,
    healthScore,
    featureCoverage,
    tierCoverage,
    errorDistribution,
  };
}
