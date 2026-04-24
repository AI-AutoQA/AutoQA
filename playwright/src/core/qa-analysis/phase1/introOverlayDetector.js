/**
 * core/qa-analysis/phase1/introOverlayDetector.js
 *
 * 분석 단계에서 사이트의 "로딩 인트로 오버레이"(전체화면 <video> /
 * <canvas> / 스플래시 패널)를 감지해 메타데이터로 기록한다.
 *
 * 왜 분석 단계에서 감지하는가?
 *   QA 실행(qa-execution) 쪽 waitForIntroMedia 는 매 goto 마다 동작하지만,
 *   사이트마다 인트로가 있는지/없는지 모르므로 보수적인 폴링/그레이스 시간을
 *   가져갈 수밖에 없다. 분석 단계에서 미리 "이 페이지는 인트로가 있다"라는
 *   사실과 그 형태(비디오 vs 캔버스, src, duration 등)를 잡아두면:
 *     1) AI 시나리오 생성기가 첫 step 으로 'wait_intro' 를 넣을지 결정 가능
 *     2) 실행기가 어떤 nudge 전략(seek-to-end, dispatch ended, force-hide)
 *        이 필요한지 미리 알 수 있음
 *     3) 인트로가 없는 페이지에서는 실행기가 detection 폴링을 더 짧게 가져갈
 *        수 있어 전체 QA 속도가 빨라짐
 *
 * 이 모듈은 부수효과가 없으며(인트로를 닫거나 비디오를 멈추지 않음)
 * 단순히 현재 DOM 의 1회 스냅샷만 본다.
 *
 * 별도로 노출되는 `dismissIntroOverlayForAnalysis` 는 감지 결과를 받아
 * 분석 진행 전에 인트로를 적극적으로 끊는 부수효과 함수다 — 분석 단계의
 * DOM 추출/스크린샷이 인트로에 가려지지 않도록 보장한다.
 */

const DEFAULT_MIN_COVERAGE = 0.25;

/**
 * 페이지에서 인트로 오버레이를 1회 스냅샷으로 감지한다.
 *
 * @param {import('playwright').Page} page
 * @param {object} [opts]
 * @param {number} [opts.minCoverageRatio=0.25]  뷰포트의 이만큼 이상을 덮어야
 *                                                인트로로 간주 (0~1)
 * @returns {Promise<{
 *   present: boolean,
 *   type?: 'video'|'canvas',
 *   src?: string|null,
 *   coverage?: number,
 *   durationSec?: number|null,
 *   paused?: boolean,
 *   muted?: boolean,
 *   autoplay?: boolean,
 *   loop?: boolean,
 *   hasEndedListener?: boolean,
 *   skipHints?: string[],
 *   recommendedWaitMs?: number,
 *   recommendedAction?: 'wait-ended'|'force-hide'|'click-skip'|'none',
 * }>}
 */
export async function detectIntroOverlayForAnalysis(page, opts = {}) {
  const minCoverageRatio = opts.minCoverageRatio ?? DEFAULT_MIN_COVERAGE;

  const detection = await page.evaluate((minCov) => {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const vArea = vw * vh;

    /** @returns {number} 0~1 비율 */
    function viewportCoverage(el) {
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
      const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
      return (w * h) / vArea;
    }

    function isVisible(el) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (parseFloat(cs.opacity || '1') < 0.05) return false;
      return true;
    }

    // Skip / dismiss 버튼 후보 — 인트로 오버레이 위에 있는 'Skip', '건너뛰기'
    // 등의 텍스트를 가진 버튼/링크. 분석 단계에서 selector 를 잡아두면
    // 실행기가 즉시 클릭해 인트로를 끊을 수 있음.
    function findSkipHints() {
      const hints = [];
      const SKIP_RE = /(skip|건너뛰기|건너뛰다|스킵|넘기기|닫기|close|dismiss)/i;
      const els = document.querySelectorAll(
        'button, a, [role="button"], [data-skip], .skip, .btn-skip'
      );
      for (const el of els) {
        const text = (el.textContent || '').trim();
        const aria = (el.getAttribute('aria-label') || '').trim();
        const cls = el.className || '';
        const id = el.id || '';
        if (
          SKIP_RE.test(text) ||
          SKIP_RE.test(aria) ||
          SKIP_RE.test(cls) ||
          SKIP_RE.test(id)
        ) {
          let sel = el.tagName.toLowerCase();
          if (id) sel += `#${CSS.escape(id)}`;
          else if (typeof cls === 'string' && cls.trim()) {
            sel += '.' + cls.trim().split(/\s+/).slice(0, 2).map((c) => CSS.escape(c)).join('.');
          }
          hints.push(sel);
          if (hints.length >= 3) break;
        }
      }
      return hints;
    }

    const candidates = Array.from(document.querySelectorAll('video, canvas'));
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const coverage = viewportCoverage(el);
      if (coverage < minCov) continue;

      const tag = el.tagName.toLowerCase();
      const result = {
        present: true,
        type: tag,
        coverage,
      };

      if (tag === 'video') {
        const v = /** @type {HTMLVideoElement} */ (el);
        const src =
          v.getAttribute('src') ||
          v.querySelector?.('source')?.getAttribute('src') ||
          null;
        result.src = src;
        result.durationSec = isFinite(v.duration) ? Number(v.duration.toFixed(2)) : null;
        result.paused = v.paused;
        result.muted = v.muted;
        result.autoplay = v.hasAttribute('autoplay');
        result.loop = v.hasAttribute('loop');

        // 'ended' 이벤트로 UI 하이드레이션을 트리거하는지 휴리스틱으로 판단:
        //   onended 속성 또는 inline addEventListener('ended', ...) 호출이
        //   소스 코드에 존재하는지를 직접 검사할 수는 없으나, autoplay+!loop
        //   조합이면 거의 확실히 ended 기반이라 가정 가능.
        result.hasEndedListener = !!(result.autoplay && !result.loop);

        if (result.loop) {
          result.recommendedAction = 'force-hide';
          result.recommendedWaitMs = 0;
        } else if (result.hasEndedListener) {
          result.recommendedAction = 'wait-ended';
          // duration 이 있으면 그만큼, 없으면 보수적으로 5s
          result.recommendedWaitMs =
            result.durationSec && result.durationSec > 0
              ? Math.min(Math.ceil(result.durationSec * 1000) + 500, 8_000)
              : 5_000;
        } else {
          result.recommendedAction = 'force-hide';
          result.recommendedWaitMs = 1_500;
        }
      } else {
        // canvas — duration 개념이 없으니 force-hide 권장
        result.src = null;
        result.durationSec = null;
        result.paused = null;
        result.muted = null;
        result.autoplay = null;
        result.loop = null;
        result.hasEndedListener = false;
        result.recommendedAction = 'force-hide';
        result.recommendedWaitMs = 2_000;
      }

      const skipHints = findSkipHints();
      if (skipHints.length > 0) {
        result.skipHints = skipHints;
        result.recommendedAction = 'click-skip';
      }
      return result;
    }

    return { present: false };
  }, minCoverageRatio).catch(() => ({ present: false }));

  return detection;
}

// ─────────────────────────────────────────────────────────────────────────────
// Dismiss helper — 분석 단계에서 감지된 인트로를 적극적으로 끊는다.
// 이 함수는 부수효과가 있다(클릭/play/seek/dispatch ended/force-hide).
// 분석기의 DOM 추출 / baseline 스크린샷 단계 직전에 호출해야 한다.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 감지된 인트로를 닫고, 본문 UI 가 노출될 때까지 짧게 대기한다.
 *
 * 전략 (recommendedAction 기반):
 *   - click-skip   : skipHints[] 의 selector 를 순서대로 클릭 시도
 *   - wait-ended   : 비디오 play() + currentTime=duration-0.05 로 강제 종료
 *   - force-hide   : 인라인 display:none 으로 강제 숨김
 *   - none         : 아무 것도 하지 않음
 *
 * 모든 동작은 best-effort 이며 어떤 단계에서 실패해도 다음 단계로 fallback
 * 한다. 마지막 단계에서는 항상 force-hide 가 시도된다.
 *
 * @param {import('playwright').Page} page
 * @param {object|null} introOverlay  detectIntroOverlayForAnalysis 결과
 * @param {object} [opts]
 * @param {number} [opts.maxWaitMs=6000]  본문 노출까지 최대 대기
 * @param {(s:string)=>void} [opts.log]
 * @returns {Promise<{handled:boolean, action:string, waitedMs:number, hidden:boolean}>}
 */
export async function dismissIntroOverlayForAnalysis(page, introOverlay, opts = {}) {
  const maxWaitMs = opts.maxWaitMs ?? 6_000;
  const log = opts.log ?? (() => {});
  const startedAt = Date.now();

  if (!introOverlay || !introOverlay.present) {
    return { handled: false, action: 'none', waitedMs: 0, hidden: false };
  }

  const action = introOverlay.recommendedAction ?? 'wait-ended';
  let executed = action;

  // 1) click-skip — Skip 버튼이 있으면 그게 가장 안전하고 빠르다
  if (action === 'click-skip' && Array.isArray(introOverlay.skipHints)) {
    for (const sel of introOverlay.skipHints) {
      try {
        const handle = await page.$(sel);
        if (!handle) continue;
        const visible = await handle.isVisible().catch(() => false);
        if (!visible) continue;
        await handle.click({ timeout: 1_500 }).catch(() => {});
        log(`[intro-dismiss] Skip 버튼 클릭: ${sel}`);
        break;
      } catch { /* try next */ }
    }
  }

  // 2) wait-ended — 비디오를 강제로 끝까지 재생시켜 ended 이벤트 발생
  if (action === 'wait-ended' || action === 'click-skip') {
    await page.evaluate(() => {
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      const vArea = vw * vh;
      for (const v of document.querySelectorAll('video')) {
        const r = v.getBoundingClientRect();
        const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
        const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
        if ((w * h) / vArea < 0.1) continue;
        try {
          if (v.paused) v.play().catch(() => {});
          if (isFinite(v.duration) && v.duration > 0) {
            v.currentTime = Math.max(0, v.duration - 0.05);
          }
          v.dispatchEvent(new Event('ended', { bubbles: true }));
        } catch { /* ignore */ }
      }
    }).catch(() => {});
  }

  // 3) 본문이 노출될 때까지 짧게 폴링 — 오버레이가 사라졌거나 hidden 처리되면 OK
  let stillVisible = true;
  while (Date.now() - startedAt < maxWaitMs) {
    const status = await page.evaluate(() => {
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      const vArea = vw * vh;
      let maxCov = 0;
      for (const el of document.querySelectorAll('video, canvas')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        if (parseFloat(cs.opacity || '1') < 0.05) continue;
        const r = el.getBoundingClientRect();
        const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
        const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
        const cov = (w * h) / vArea;
        if (cov > maxCov) maxCov = cov;
      }
      return { maxCov };
    }).catch(() => ({ maxCov: 1 }));

    if (status.maxCov < 0.25) {
      stillVisible = false;
      break;
    }
    await page.waitForTimeout(200).catch(() => {});
  }

  // 4) 최후의 수단 — 아직도 인트로가 화면을 덮고 있으면 force-hide
  let hidden = false;
  if (stillVisible) {
    const result = await page.evaluate(() => {
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      const vArea = vw * vh;
      let n = 0;
      for (const el of document.querySelectorAll('video, canvas')) {
        const r = el.getBoundingClientRect();
        const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
        const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
        if ((w * h) / vArea < 0.25) continue;
        el.style.setProperty('display', 'none', 'important');
        // 부모 오버레이 컨테이너도 같이 숨김 (인트로는 보통 wrapper 가 있음)
        let parent = el.parentElement;
        for (let depth = 0; parent && depth < 3; depth++) {
          const pr = parent.getBoundingClientRect();
          const pw = Math.max(0, Math.min(vw, pr.right) - Math.max(0, pr.left));
          const ph = Math.max(0, Math.min(vh, pr.bottom) - Math.max(0, pr.top));
          if ((pw * ph) / vArea >= 0.5) {
            parent.style.setProperty('display', 'none', 'important');
          }
          parent = parent.parentElement;
        }
        n++;
      }
      return n;
    }).catch(() => 0);
    hidden = result > 0;
    executed = 'force-hide';
    log(`[intro-dismiss] force-hide 적용 (${result} 요소)`);
  }

  return {
    handled: true,
    action: executed,
    waitedMs: Date.now() - startedAt,
    hidden,
  };
}
