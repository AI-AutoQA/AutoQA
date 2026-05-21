/**
 * resolveInFrames.js
 *
 * Iframe-aware fallback resolver.
 *
 * 같은 오리진의 iframe 안에 있는 요소는 main page locator 로는 잡히지 않는다.
 * 모든 base resolver 가 실패한 후 마지막 단계로 호출되어, 페이지의 모든
 * frame 을 순회하며 같은 fallback 로케이터를 시도한다.
 *
 * cross-origin iframe 은 접근 시도 시 Playwright 가 자동으로 처리한다
 * (frameLocator 는 cross-origin 도 지원). 다만 same-origin 을 우선 시도한다.
 */

import { buildLocator, safeCount } from './locatorBuilders.js';

/**
 * Try to resolve a fallback locator inside any of the page's frames.
 *
 * @param {import('playwright').Page} page
 * @param {object|object[]} locatorFallback
 * @param {string|null} nodeId
 * @returns {Promise<{ locator, resolutionResult } | null>}
 */
export async function resolveInFrames(page, locatorFallback, nodeId = null) {
  if (!locatorFallback) return null;

  const candidates = Array.isArray(locatorFallback) ? locatorFallback : [locatorFallback];
  // page.frames() 는 main frame 도 포함하므로 첫 번째는 제외
  const frames = page.frames().slice(1);
  if (frames.length === 0) return null;

  for (const frame of frames) {
    for (const fb of candidates) {
      if (!fb?.strategy || !fb?.value) continue;
      try {
        let locator = buildLocator(frame, fb.strategy, fb.value);
        const count = await safeCount(locator);
        if (count > 0) {
          if (count > 1) locator = locator.first();
          return {
            locator,
            resolutionResult: {
              method:               'frameLocator',
              nodeId,
              locatorKind:          fb.strategy,
              locatorValue:         fb.value,
              frameUrl:             safeFrameUrl(frame),
              frameName:            frame.name() || null,
              wasFallbackUsed:      true,
              resolvedElementCount: count,
            },
          };
        }
      } catch {
        // cross-origin 접근 실패 등은 무시하고 다음 frame 시도
      }
    }
  }

  return null;
}

function safeFrameUrl(frame) {
  try { return frame.url(); } catch { return null; }
}
