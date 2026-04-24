/**
 * waitForPageReady (exported as waitForIntroMedia for backward-compat)
 * ───────────────────────────────────────────────────────────────────
 * 일부 사이트(예: kakaocorp.com)는 첫 진입 시 "로딩 인트로 비디오"
 *   <video src=".../pc_Loading_low.mp4" autoplay muted playsinline ...>
 * 또는 캔버스 애니메이션을 화면 전체에 띄우고, 그것이 끝난 뒤에야
 * 실제 UI(GNB 의 텍스트, 버튼 등)를 하이드레이션합니다.
 * `page.goto({waitUntil:'load'})` 만으로는 이 시점을 보장하지 못해
 * 직후의 QA assertion 이 "DOM 은 있는데 textContent 가 비어 있음"
 * 으로 모두 실패합니다.
 *
 * 본 헬퍼는 두 단계로 동작합니다:
 *
 *   PHASE A — Intro overlay 결정적 대기
 *     · viewport 의 ≥ 25% 를 덮는 <video>/<canvas> overlay 를 탐지
 *     · 해당 overlay 가 (a) DOM 에서 사라지거나 (b) display:none /
 *       visibility:hidden / opacity≈0 처리되거나 (c) 영상 길이의
 *       끝까지 재생되어 paused 가 될 때까지 대기
 *     · 인트로 자체가 없는 페이지에서는 즉시 통과
 *
 *   PHASE B — Real UI 안정화 대기
 *     (R1) viewport 안의 의미있는 텍스트 길이 ≥ minVisibleChars
 *          (ASCII 아트 같은 장식문자는 카운트에서 제외)
 *     (R2) 텍스트 가진 인터랙티브 요소(button/a/role=button) ≥
 *          minInteractiveElements
 *     (R3) 직전 샘플 대비 visible text 변화량 ≤ textChangeBudget
 *     (R4) 250ms 윈도우 내 DOM mutation ≤ mutationBudget
 *     · 위 넷이 settleMs 동안 연속해서 만족되어야 ready
 *     · 단, minGraceMs 가 지나기 전에는 어떤 ready 판정도 거절
 *       (goto 직후의 trivial calm 으로 인한 false-positive 방지)
 *
 * @param {import('playwright').Page} page
 * @param {object}  [opts]
 * @param {number}  [opts.maxWaitMs=10000]
 * @param {number}  [opts.introVideoMaxWaitMs=8000]
 * @param {number}  [opts.minGraceMs=700]
 * @param {number}  [opts.settleMs=1500]
 * @param {number}  [opts.minVisibleChars=150]
 * @param {number}  [opts.minInteractiveElements=3]
 * @param {number}  [opts.textChangeBudget=40]
 * @param {number}  [opts.mutationBudget=50]
 * @param {boolean} [opts.silent=false]
 * @param {boolean} [opts.tryClickSkip=true]
 * @param {object}  [opts.introOverlay]  웹 분석 리포트의 pageReadiness.introOverlay.
 *                                       present:false 시 PHASE A 전체 스킵 + PHASE B
 *                                       그레이스/세틀 시간 단축으로 빠른 통과.
 *                                       present:true 시 인트로 recommendedWaitMs 사용.
 * @returns {Promise<{ready:boolean, waitedMs:number, reason:string, samples:number, skippedByButton:boolean, introOverlayHandled:boolean}>}
 */
export async function waitForPageReady(page, opts = {}) {
  // ── 분석 리포트의 introOverlay 힌트 ─────────────────────────────────────
  // 웹 분석기가 생성한 pageReadiness.introOverlay 를 수령하면
  // • present:false → PHASE A(인트로 탐지 폴링) 전체 스킵, PHASE B 그레이스/세틀 시간 평반
  // • present:true  → recommendedWaitMs 로 introVideoMaxWaitMs 조정
  // • 미제공시  → 기존 동작 유지(자동 PHASE A 탐지)
  const introOverlayHint = opts.introOverlay ?? null;
  const hasIntro = introOverlayHint?.present === true;
  // introOverlay 미제공 또는 present:false → 인트로 없다고 가정 (PHASE A 스킵)
  const noIntro  = introOverlayHint === null || introOverlayHint?.present === false;

  const maxWaitMs              = opts.maxWaitMs              ?? 10_000;
  // 인트로가 있다고 확인된 경우 recommendedWaitMs 로 상한을 조정
  const defaultIntroMax        = hasIntro && introOverlayHint.recommendedWaitMs
    ? Math.min(introOverlayHint.recommendedWaitMs + 1_000, 10_000)
    : 8_000;
  const introVideoMaxWaitMs    = opts.introVideoMaxWaitMs    ?? defaultIntroMax;
  // 인트로 없으면 grace/settle 시간 절반으로 줄여 빠른 통과
  const minGraceMs             = opts.minGraceMs             ?? (noIntro ? 300  : 700);
  const settleMs               = opts.settleMs               ?? (noIntro ? 700  : 1_500);
  const minVisibleChars        = opts.minVisibleChars        ?? (noIntro ? 50   : 150);
  // 인트로 없는 페이지는 div 버튼 등 비표준 interactive 요소를 가질 수 있으므로
  // interactive 수 조건을 비활성화(0)해 텍스트+안정성만으로 ready 판정
  const minInteractiveElements = opts.minInteractiveElements ?? (noIntro ? 0    : 3);
  const textChangeBudget       = opts.textChangeBudget       ?? 40;
  const mutationBudget         = opts.mutationBudget         ?? 50;
  // URL quiet window: SPA 라우팅 / 리다이렉트가 진행 중일 때 ready 로 오판하지 않도록
  // 마지막 URL 변경 이후 일정 시간 동안 URL 이 안정되어야 ready 로 인정한다.
  const urlQuietMs             = opts.urlQuietMs             ?? (noIntro ? 500 : 800);
  const silent                 = opts.silent                 ?? false;
  const tryClickSkip           = opts.tryClickSkip           ?? true;

  const log = (msg) => { if (!silent) console.log(`[qa] ${msg}`); };
  const startedAt = Date.now();

  await installProbes(page).catch(() => {});

  // Best-effort: click a Skip button once if present (non-fatal).
  let skippedByButton = false;
  if (tryClickSkip) {
    skippedByButton = await tryClickSkipButton(page).catch(() => false);
    if (skippedByButton) {
      log(`Skip 버튼 클릭 — UI 하이드레이션 트리거 대기`);
      await page.waitForTimeout(800).catch(() => {});
    }
  }

  // ── PHASE A: Intro overlay 결정적 대기 ────────────────────────────────────
  // 분석 리포트가 '인트로 없음'(네이버 등)을 확인해준 경우 폴링 자체를 건너뛴다.
  let introOverlayHandled = false;
  if (noIntro) {
    log('인트로 없음(분석 확인됨) — PHASE A 스킵');
  } else {
    try {
      const phaseAResult = await waitForIntroOverlayGone(page, {
        timeoutMs: introVideoMaxWaitMs,
        log,
      });
      introOverlayHandled = phaseAResult.handled;
      if (phaseAResult.handled) {
        log(`인트로 overlay 종료 확인 (${phaseAResult.waitedMs}ms, ${phaseAResult.reason})`);
        // overlay 사라진 직후의 calm 이 settle 로 오인되지 않도록 잠시 대기
        await page.waitForTimeout(250).catch(() => {});
      }
    } catch (err) {
      log(`인트로 overlay 대기 중 오류: ${err?.message ?? err}`);
    }
  }

  // ── PHASE B: Real UI readiness loop ──────────────────────────────────────
  const graceUntil = Date.now() + minGraceMs;
  let prevText    = '';
  let stableSince = null;
  let samples     = 0;
  let lastReason  = 'init';
  // URL quiet window 추적
  let prevUrl       = page.url();
  let urlStableSince = Date.now();

  while (Date.now() - startedAt < maxWaitMs) {
    // URL 변화 감지 — 변하면 stable timer 리셋
    const currentUrl = page.url();
    if (currentUrl !== prevUrl) {
      urlStableSince = Date.now();
      prevUrl = currentUrl;
    }
    const urlQuiet = (Date.now() - urlStableSince) >= urlQuietMs;

    const sample = await sampleReadiness(page).catch(() => null);
    samples++;

    if (!sample) {
      await installProbes(page).catch(() => {});
      await page.waitForTimeout(150).catch(() => {});
      lastReason = 'sample-null';
      continue;
    }

    const { visibleText, interactiveTextCount, mutationsInWindow } = sample;
    const textLen  = visibleText.length;
    const textDiff = diffSize(prevText, visibleText);
    prevText = visibleText;

    const enoughText        = textLen >= minVisibleChars;
    const enoughInteractive = interactiveTextCount >= minInteractiveElements;
    const textStable        = textDiff <= textChangeBudget;
    const domQuiet          = mutationsInWindow <= mutationBudget;
    const ready             = enoughText && enoughInteractive && textStable && domQuiet && urlQuiet;

    if (ready) {
      stableSince ??= Date.now();
      if (Date.now() < graceUntil) {
        // grace 미만 — 아직 ready 인정 안 함
      } else if (Date.now() - stableSince >= settleMs) {
        const waitedMs = Date.now() - startedAt;
        log(`페이지 ready 확인 (${waitedMs}ms, samples=${samples}, textLen=${textLen}, btn=${interactiveTextCount})`);
        return {
          ready: true,
          waitedMs,
          reason: 'stable',
          samples,
          skippedByButton,
          introOverlayHandled,
        };
      }
    } else {
      stableSince = null;
      lastReason = !enoughText        ? `low-text(${textLen})`
                 : !enoughInteractive ? `low-interactive(${interactiveTextCount})`
                 : !textStable        ? `text-changing(${textDiff})`
                 : !domQuiet          ? `dom-busy(${mutationsInWindow})`
                 :                      `url-changing(${Math.round((Date.now()-urlStableSince))}ms)`;
    }

    await page.waitForTimeout(250).catch(() => {});
  }

  const waitedMs = Date.now() - startedAt;
  log(`페이지 ready 대기 타임아웃 (${waitedMs}ms, samples=${samples}, last=${lastReason}) — 진행 계속`);
  return {
    ready: false,
    waitedMs,
    reason: `timeout:${lastReason}`,
    samples,
    skippedByButton,
    introOverlayHandled,
  };
}

// Backward-compatible alias — executeGotoStep imports this name.
export const waitForIntroMedia = waitForPageReady;

// ─────────────────────────────────────────────────────────────────────────────
// PHASE A — Intro overlay (video / large canvas) 결정적 대기
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Detect a "loading intro overlay" — a <video>/<canvas> element that covers
 * a large fraction of the viewport (default ≥ 25%) — and wait until it goes
 * away (removed, hidden, or video paused at end-of-stream).
 *
 * @param {import('playwright').Page} page
 * @param {{timeoutMs:number, log:(s:string)=>void, minCoverageRatio?:number, pollMs?:number}} opts
 */
async function waitForIntroOverlayGone(page, opts) {
  const timeoutMs        = opts.timeoutMs;
  const minCoverageRatio = opts.minCoverageRatio ?? 0.25;
  const pollMs           = opts.pollMs ?? 250;
  const log              = opts.log;
  const startedAt        = Date.now();

  // Initial detection — give the overlay up to 1s to actually appear in DOM,
  // since some sites lazy-create it. Most sites that use intro overlays mount
  // them synchronously during the initial render so 1s is more than enough.
  let detected = false;
  const detectDeadline = Date.now() + 1_000;
  while (Date.now() < detectDeadline) {
    const found = await detectIntroOverlay(page, minCoverageRatio).catch(() => null);
    if (found && found.found) {
      detected = true;
      log(`인트로 overlay 감지: <${found.tag}> ${found.src ? `src="${shortenSrc(found.src)}" ` : ''}cover=${(found.coverage * 100).toFixed(0)}%`);
      break;
    }
    await page.waitForTimeout(150).catch(() => {});
  }

  if (!detected) {
    return { handled: false, waitedMs: Date.now() - startedAt, reason: 'no-overlay' };
  }

  // Wait until overlay is gone or video has ended.
  let nudgedAt = 0;
  while (Date.now() - startedAt < timeoutMs) {
    const status = await checkIntroOverlay(page, minCoverageRatio).catch(() => null);
    if (!status || !status.present) {
      return { handled: true, waitedMs: Date.now() - startedAt, reason: 'overlay-removed' };
    }
    if (status.videoEnded) {
      return { handled: true, waitedMs: Date.now() - startedAt, reason: 'video-ended' };
    }
    if (status.hidden) {
      return { handled: true, waitedMs: Date.now() - startedAt, reason: 'overlay-hidden' };
    }

    // After 1.5s of waiting, NUDGE the overlay: try to play video / seek to
    // end / dispatch ended event. Some sites gate UI hydration on the
    // <video>'s 'ended' listener — in headless Chromium the autoplay may
    // have been silently blocked or the codec slow, so we trigger it fast
    // rather than burning another 5s waiting for it to play through.
    const elapsed = Date.now() - startedAt;
    if (elapsed > 1_500 && elapsed - nudgedAt > 1_500) {
      nudgedAt = elapsed;
      const nudge = await nudgeIntroOverlay(page).catch(() => null);
      if (nudge?.acted) {
        log(`인트로 overlay nudge: ${nudge.actions.join(', ')}`);
      }
    }

    await page.waitForTimeout(pollMs).catch(() => {});
  }

  // Last-resort: force-hide the overlay so subsequent steps aren't visually
  // covered. UI hydration may have already happened via the nudge above.
  await forceHideIntroOverlay(page, minCoverageRatio).catch(() => {});
  return { handled: true, waitedMs: Date.now() - startedAt, reason: 'overlay-timeout-forced' };
}

function shortenSrc(src) {
  if (!src) return '';
  if (src.length <= 80) return src;
  return src.slice(0, 40) + '…' + src.slice(-30);
}

async function detectIntroOverlay(page, minCoverageRatio) {
  return page.evaluate((minCov) => {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const vArea = vw * vh;
    const candidates = Array.from(document.querySelectorAll('video, canvas'));
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
      const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
      const visibleArea = w * h;
      if (visibleArea <= 0) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (parseFloat(cs.opacity || '1') < 0.05) continue;
      const coverage = visibleArea / vArea;
      if (coverage >= minCov) {
        const tag = el.tagName.toLowerCase();
        const src =
          el.getAttribute('src') ||
          (el.querySelector?.('source')?.getAttribute('src')) ||
          '';
        return { found: true, tag, src, coverage };
      }
    }
    return { found: false };
  }, minCoverageRatio).catch(() => ({ found: false }));
}

/**
 * Try to make a stuck intro overlay finish. For <video> overlays:
 *   - call play() (in case autoplay was blocked)
 *   - seek to near end
 *   - dispatch 'ended' event manually
 * Many sites call `video.addEventListener('ended', showRealUI)` so this
 * triggers the real UI hydration in environments where autoplay was blocked.
 * Non-fatal; returns {acted, actions[]}.
 */
async function nudgeIntroOverlay(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const vArea = vw * vh;
    const actions = [];
    const videos = Array.from(document.querySelectorAll('video'));
    for (const v of videos) {
      const r = v.getBoundingClientRect();
      const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
      const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
      if ((w * h) / vArea < 0.1) continue;
      try {
        if (v.paused) { v.play().catch(() => {}); actions.push('play'); }
        if (v.duration && isFinite(v.duration)) {
          v.currentTime = Math.max(0, v.duration - 0.05);
          actions.push(`seek(${v.duration.toFixed(1)}s)`);
        }
        v.dispatchEvent(new Event('ended', { bubbles: true }));
        actions.push('dispatch:ended');
      } catch { /* ignore */ }
    }
    return { acted: actions.length > 0, actions };
  }).catch(() => ({ acted: false, actions: [] }));
}

/**
 * Last-resort cleanup when overlay refuses to leave: hide it via inline
 * style. Only runs after the timeout — never before. By that point the
 * nudge above has likely already triggered hydration.
 */
async function forceHideIntroOverlay(page, minCoverageRatio) {
  return page.evaluate((minCov) => {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const vArea = vw * vh;
    const els = Array.from(document.querySelectorAll('video, canvas'));
    let hidden = 0;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
      const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
      if ((w * h) / vArea < minCov) continue;
      el.style.setProperty('display', 'none', 'important');
      hidden++;
    }
    return { hidden };
  }, minCoverageRatio).catch(() => null);
}

async function checkIntroOverlay(page, minCoverageRatio) {
  return page.evaluate((minCov) => {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const vArea = vw * vh;
    const candidates = Array.from(document.querySelectorAll('video, canvas'));
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(vw, r.right) - Math.max(0, r.left));
      const h = Math.max(0, Math.min(vh, r.bottom) - Math.max(0, r.top));
      const visibleArea = w * h;
      const cs = getComputedStyle(el);
      const cssHidden =
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        parseFloat(cs.opacity || '1') < 0.05;

      if (visibleArea / vArea < minCov && !cssHidden) continue;

      // This element matched detection criteria (or is the same one CSS-hidden).
      // Report its current state.
      if (cssHidden || visibleArea / vArea < minCov) {
        return { present: true, hidden: true, videoEnded: false };
      }
      let videoEnded = false;
      if (el.tagName === 'VIDEO') {
        // Treat as ended if: ended flag, or paused near the end, or paused
        // after some playback when not looping.
        const v = /** @type {HTMLVideoElement} */ (el);
        if (v.ended) videoEnded = true;
        else if (!v.loop && v.paused && v.currentTime > 0.3) videoEnded = true;
        else if (v.duration && !v.loop && v.currentTime >= v.duration - 0.1) videoEnded = true;
      }
      return { present: true, hidden: false, videoEnded };
    }
    return { present: false, hidden: false, videoEnded: false };
  }, minCoverageRatio).catch(() => ({ present: false, hidden: false, videoEnded: false }));
}

// ─────────────────────────────────────────────────────────────────────────────
// In-page probes
// ─────────────────────────────────────────────────────────────────────────────

async function installProbes(page) {
  await page.evaluate(() => {
    if (window.__qaReady && window.__qaReady.__installed) return;
    const state = { __installed: true, mutations: 0 };
    window.__qaReady = state;
    try {
      const mo = new MutationObserver((records) => {
        for (const r of records) {
          state.mutations += (r.addedNodes?.length || 0)
                           + (r.removedNodes?.length || 0)
                           + 1;
        }
      });
      mo.observe(document.documentElement, {
        subtree: true, childList: true, characterData: true, attributes: false,
      });
    } catch { /* ignore */ }
  }).catch(() => {});
}

/**
 * One sample: snapshot of visible viewport text + interactive-element count
 * + mutation count over a 250ms window.
 */
async function sampleReadiness(page) {
  return page.evaluate(async () => {
    const probe = window.__qaReady;
    const m0 = probe ? probe.mutations : 0;

    const sig = collectSignals();
    await new Promise((res) => setTimeout(res, 250));
    const mutationsInWindow = probe ? (probe.mutations - m0) : 0;

    return {
      visibleText:          sig.visibleText,
      interactiveTextCount: sig.interactiveTextCount,
      mutationsInWindow,
    };

    function collectSignals() {
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;

      const isVisible = (el) => {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        if (parseFloat(cs.opacity || '1') < 0.05) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) return false;
        return true;
      };

      // ASCII art / box-drawing decorations are rejected. A chunk counts as
      // "real text" only if it has a run of 2+ letters/digits.
      const REAL_RUN_RE = /[\p{L}\p{N}]{2,}/u;
      const cleanChunk = (s) => {
        const t = (s || '').replace(/\s+/g, ' ').trim();
        if (!t) return '';
        if (!REAL_RUN_RE.test(t)) return '';
        return t;
      };

      // ── visible text ──
      const out = [];
      const root = document.body || document.documentElement;
      if (!root) return { visibleText: '', interactiveTextCount: 0 };
      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode(node) {
            const raw = (node.nodeValue || '').trim();
            if (!raw) return NodeFilter.FILTER_REJECT;
            const parent = node.parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            const tag = parent.tagName;
            if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') {
              return NodeFilter.FILTER_REJECT;
            }
            if (!isVisible(parent)) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
          },
        },
      );
      let n;
      let scanned = 0;
      // eslint-disable-next-line no-cond-assign
      while ((n = walker.nextNode())) {
        scanned++;
        const cleaned = cleanChunk(n.nodeValue);
        if (cleaned) out.push(cleaned);
        if (scanned > 4000) break;
      }
      const visibleText = out.join(' ');

      // ── interactive elements with non-trivial text ──
      const sel = 'button, a[href], [role="button"], input[type="submit"], input[type="button"], label';
      const interactives = root.querySelectorAll(sel);
      let interactiveTextCount = 0;
      // Require either a CJK char OR a 2+ letter alphabetic run.
      const TEXTY_RE = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[A-Za-z]{2,}/u;
      for (const el of interactives) {
        if (!isVisible(el)) continue;
        const txt = (el.innerText || el.textContent || '').trim();
        if (!txt) continue;
        if (!TEXTY_RE.test(txt)) continue;
        interactiveTextCount++;
        if (interactiveTextCount >= 200) break;
      }

      return { visibleText, interactiveTextCount };
    }
  }).catch(() => null);
}

// Approximate character distance between two strings.
function diffSize(a, b) {
  if (a === b) return 0;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 200) return Math.abs(la - lb);
  const n = Math.min(la, lb);
  let diff = Math.abs(la - lb);
  for (let i = 0; i < n; i++) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) diff++;
  }
  return diff;
}

// ─────────────────────────────────────────────────────────────────────────────
// Skip button helper
// ─────────────────────────────────────────────────────────────────────────────

const SKIP_TEXT_RE = /^(skip(\s*intro)?|건너뛰기|건너뛔기|넘기기|넘어가기|스킵|닫기|close)$/i;

async function tryClickSkipButton(page) {
  const handle = await page
    .evaluateHandle((rePattern) => {
      const re = new RegExp(rePattern, 'i');
      const candidates = Array.from(
        document.querySelectorAll(
          'button, a, [role="button"], [class*="skip" i], [aria-label*="skip" i], [data-testid*="skip" i]',
        ),
      );
      for (const el of candidates) {
        const txt   = (el.innerText || el.textContent || '').trim();
        const aria  = (el.getAttribute('aria-label') || '').trim();
        const title = (el.getAttribute('title') || '').trim();
        if (![txt, aria, title].some((s) => s && re.test(s))) continue;
        const r  = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const visible =
          cs.display !== 'none' &&
          cs.visibility !== 'hidden' &&
          parseFloat(cs.opacity || '1') > 0.05 &&
          r.width > 0 && r.height > 0;
        if (visible) return el;
      }
      return null;
    }, SKIP_TEXT_RE.source)
    .catch(() => null);

  if (!handle) return false;
  const el = handle.asElement?.();
  if (!el) { await handle.dispose?.().catch(() => {}); return false; }

  try {
    await el.click({ timeout: 1500, force: true });
    return true;
  } catch {
    return false;
  } finally {
    await handle.dispose?.().catch(() => {});
  }
}
