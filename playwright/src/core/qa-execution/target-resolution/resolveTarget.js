import { resolveAnalysisRef }   from './resolveAnalysisRef.js';
import { resolveLocatorFallback } from './resolveLocatorFallback.js';
import { resolveInFrames }       from './resolveInFrames.js';
import { resolveWithHealing }    from './resolveWithHealing.js';

const FAILED_RESULT = {
  method:               'failed',
  nodeId:               null,
  locatorKind:          null,
  locatorValue:         null,
  wasFallbackUsed:      false,
  resolvedElementCount: 0,
};

/**
 * Resolve a step's targetRef to a Playwright locator.
 *
 * Resolution order:
 *   1. analysisRef      – nodeId로 분석 리포트의 로케이터 목록 시도
 *   2. bboxCoordinate   – analysisRef 로케이터 전부 실패 시 bbox 좌표 기반 XPath 해석 (analysisRef 내부 자동 폴백)
 *   3. locatorFallback  – 스텝에 선언된 fallback 로케이터 시도
 *   4. iframe fallback  – 같은 오리진 iframe 내 요소 시도
 *   5. selfHealing      – 라이브 DOM 재스캔 후 원본 요소 정체성(텍스트·역할·레이블)으로 유사 매칭
 *   6. Failed           – 모두 실패 시 { locator: null, resolutionResult: { method: 'failed' } }
 *
 * The step.resolution.preferred field can override the order:
 *   'analysisRef' (default) | 'locatorFallback'
 *
 * @param {import('playwright').Page} page
 * @param {object} step               – the full step object
 * @param {object|null} elementMap    – nodeId → element, from resolveAnalysisRef.buildAnalysisElementMap
 * @returns {Promise<{ locator: import('playwright').Locator|null, resolutionResult: object }>}
 */
export async function resolveTarget(page, step, elementMap) {
  const targetRef  = step.targetRef ?? step.assertion?.targetRef ?? null;
  const resolution = step.resolution ?? step.assertion?.resolution ?? {};

  if (!targetRef) {
    return { locator: null, resolutionResult: null };
  }

  const nodeId    = targetRef.nodeId ?? null;
  const preferred = resolution.preferred ?? 'analysisRef';
  const fallback  = resolution.locatorFallback ?? null;

  // ── 1. Try analysisRef first (unless caller prefers fallback) ────────────
  if (preferred !== 'locatorFallback' && nodeId && elementMap) {
    const hit = await resolveAnalysisRef(page, nodeId, elementMap);
    if (hit) return hit;
  }

  // ── 2. Try declared locatorFallback ─────────────────────────────────────
  if (fallback) {
    const hit = await resolveLocatorFallback(page, fallback, nodeId);
    if (hit) return hit;
  }

  // ── 3. If preferred was locatorFallback but nothing found, try analysisRef ──
  if (preferred === 'locatorFallback' && nodeId && elementMap) {
    const hit = await resolveAnalysisRef(page, nodeId, elementMap);
    if (hit) return hit;
  }

  // ── 4. iframe fallback (L1) ─────────────────────────────────────────────
  // 같은 오리진 iframe 안에 있는 요소는 main page locator 로는 잡히지 않는다.
  // 모든 시도가 실패한 후 최후의 수단으로 frame 들에서 동일한 fallback 을 시도.
  if (fallback) {
    const hit = await resolveInFrames(page, fallback, nodeId);
    if (hit) return hit;
  }

  // ── 5. Self-healing: live DOM re-scan with identity matching ─────────────
  // UI 변경으로 인해 기존 선택자가 모두 실패한 경우, 현재 페이지 DOM을
  // 재스캔하여 원본 요소의 텍스트·역할·레이블을 기반으로 유사 매칭을 시도한다.
  if (nodeId && elementMap) {
    const hit = await resolveWithHealing(page, nodeId, elementMap);
    if (hit) return hit;
  }

  return {
    locator:          null,
    resolutionResult: { ...FAILED_RESULT, nodeId },
  };
}
