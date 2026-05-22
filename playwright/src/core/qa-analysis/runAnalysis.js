/**
 * core/runAnalysis.js
 *
 * Orchestrates a single-page analysis: Phase 1 (DOM extraction + trigger
      if (result.newNodes?.length > 0 || result.mutationCount > 0 || result.domChanged || result.modalOpened || result.dropdownOpened || result.tabChanged) changedCount++;
 *
 * One URL in → artifacts + graph update out.
 * Does NOT recurse into discovered URLs — that is crawlRunner's job.
 */

import fs   from 'fs/promises';
import path from 'path';

import { launchBrowser, createFreshContext, navigateTo, waitForPageSettled } from './browser.js';

import { stabilizePage }                                 from './phase1/pageStabilizer.js';
import { detectIntroOverlayForAnalysis,
         dismissIntroOverlayForAnalysis }                from './phase1/introOverlayDetector.js';
import { installPopupAutoCloser }                        from '../shared/popupDismisser.js';
import { checkRenderReadiness,
         detectAutomationChallenge,
         inspectFrames }                                 from './phase1/renderReadinessChecker.js';
import { extractStaticNodes,
         getPageMeta,
         getPageLinks,
         extractStaticNodesLite,
         extractStaticNodesLocatorFallback,
         extractStaticNodesCdpSnapshotFallback }         from './phase1/staticAnalysis.js';
import { installNavigationDefense,
         lockNavigationDefense,
         getDefenseState,
         waitForPostAuthStability,
         probePostAuthReadiness }                        from './phase1/spaNavigationDefense.js';
import { computePhase1Quality,
         buildHumanReadableNotes,
         selectAnnotationNodes }                         from './phase1/analysisQuality.js';
import { buildAnalysisSummary, buildCompactReport }                          from './phase1/compactOutput.js';
import { buildAnalysisDslV1, buildAnalysisRawV2, toYaml }                    from '../training/analysisArtifacts.js';

import { annotateScreenshot }                            from './annotate.js';
import { classifyNodes, buildLegend }                    from './functionalClassifier.js';
import { applyLabelFilter }                              from './labelFilter.js';
import { jobOutputDir, toRelPath }                       from './utils.js';

import { extractUrls }                                   from './phase3/extractUrls.js';
import { filterUrls }                                    from './phase3/filterUrls.js';
import { normalizeUrl }                                  from './phase3/normalizeUrl.js';
import { checkReachability }                             from './phase3/reachabilityChecker.js';
import { loadAuthRules,
         matchAuthRule,
         retryWithStorageState }                         from './phase3/authRuleEngine.js';
import { buildQueue }                                    from './phase3/buildQueue.js';

import { computePageIdentity }                           from './graph/graphModel.js';
import { saveSnapshot, createGraph }                     from './graph/graphStore.js';
import { findNode, upsertNode, upsertEdge,
         markNodeAnalyzed,
         updateNodeReachability }                        from './graph/graphUpdater.js';

import { request as playwrightRequest }                  from 'playwright';

const CONFIG = {
  ANNOTATION_LIMIT:               parseInt(process.env.ANNOTATION_LIMIT    || '400', 10),
  MAX_URLS:                       parseInt(process.env.MAX_URLS            || '50',  10),
  MAX_REACHABILITY_CHECKS:        parseInt(process.env.MAX_CHECKS          || '20',  10),
  AUTH_DETECTION_ENABLED:         process.env.AUTH_DETECTION_ENABLED       !== 'false',
  AUTH_SCORE_THRESHOLD:           parseInt(process.env.AUTH_SCORE_THRESHOLD || '5', 10),
  AUTH_MAYBE_THRESHOLD:           parseInt(process.env.AUTH_MAYBE_THRESHOLD || '3', 10),
  STABILIZE_PAGE:                 process.env.STABILIZE_PAGE               !== 'false',
  STABILIZE_COVERAGE_THRESHOLD:   parseFloat(process.env.STABILIZE_COVERAGE_THRESHOLD || '0.30'),
  STABILIZE_MIN_ZINDEX:           parseInt(process.env.STABILIZE_MIN_ZINDEX || '50', 10),
  NODE_FILTER: {
    minTextLength:    parseInt(process.env.NODE_MIN_TEXT  || '3',   10),
    minArea:          parseInt(process.env.NODE_MIN_AREA  || '200', 10),
    qualityThreshold: parseInt(process.env.NODE_MIN_SCORE || '3',   10),
    debugDrop:        process.env.DEBUG_NODES === 'true',
  },
  LABEL_FILTER: {
    labelMode:                               process.env.LABEL_MODE              || 'balanced',
    labelMinScore:                           process.env.LABEL_MIN_SCORE != null && process.env.LABEL_MIN_SCORE !== ''
                                               ? parseInt(process.env.LABEL_MIN_SCORE, 10) : null,
    suppressChildLabelsWhenParentIsSufficient: process.env.SUPPRESS_CHILD_LABELS !== 'false',
    preferGroupLabelingForRepeatedItems:       process.env.PREFER_GROUP_LABELS   !== 'false',
    maxLabelsPerViewport:                      parseInt(process.env.MAX_LABELS_VIEWPORT || '200', 10),
    debugFilter:                              process.env.DEBUG_LABEL_FILTER     === 'true',
  },
  MAX_PARALLEL_PREFLIGHT_CHECKS:  parseInt(process.env.MAX_PARALLEL_PREFLIGHT_CHECKS || '8', 10),
  // addInitScript-based nav defense — patches pushState/location.assign/etc. to
  // block SPA navigation after the analysis lock is activated
  NAV_DEFENSE_ENABLED:            process.env.NAV_DEFENSE_ENABLED          !== 'false',
  POST_AUTH_SETTLE_MS:            parseInt(process.env.POST_AUTH_SETTLE_MS          || '15000', 10),
  ANALYSIS_READY_QUIET_WINDOW_MS: parseInt(process.env.ANALYSIS_READY_QUIET_WINDOW  || '2000',  10),
  MAX_AUTH_STABILIZATION_MS:      parseInt(process.env.MAX_AUTH_STABILIZATION_MS    || '20000', 10),
  // After URL stabilizes, re-navigate to the settled URL so the SPA starts fresh
  // under a fully locked nav defense context, preventing boot-time redirects
  SECOND_PASS_REENTRY:            process.env.SECOND_PASS_REENTRY          !== 'false',
  POST_AUTH_DOM_PROBE_ENABLED:    process.env.POST_AUTH_DOM_PROBE          !== 'false',
  POST_AUTH_READY_QUIET_WINDOW_MS:        parseInt(process.env.POST_AUTH_READY_QUIET_WINDOW || '600',   10),
  MIN_EVALUATE_SUCCESSES_BEFORE_ANALYSIS: parseInt(process.env.MIN_EVALUATE_SUCCESSES       || '2',     10),
  MAX_POST_AUTH_READINESS_WAIT_MS:        parseInt(process.env.MAX_POST_AUTH_READINESS_WAIT  || '12000', 10),
  POST_AUTH_MAX_EVALUATE_FAILURES:        parseInt(process.env.POST_AUTH_MAX_EVALUATE_FAILURES || '5',   10),
  AUTOMATION_CHALLENGE_DETECTION_ENABLED: process.env.AUTOMATION_CHALLENGE_DETECTION !== 'false',
  STOP_ON_AUTOMATION_CHALLENGE: process.env.STOP_ON_AUTOMATION_CHALLENGE !== 'false',
  NAV_TRIGGER_DISCOVERY_ENABLED: process.env.NAV_TRIGGER_DISCOVERY !== 'false',
  NAV_TRIGGER_MODE:              parseNavTriggerMode(process.env.NAV_TRIGGER_MODE),
  MAX_NAV_TRIGGER_PROBES:        parseInt(process.env.MAX_NAV_TRIGGER_PROBES || '3', 10),
  NAV_TRIGGER_TIMEOUT_MS:        parseInt(process.env.NAV_TRIGGER_TIMEOUT_MS || '2500', 10),
  NAV_TRIGGER_PROBE_CONCURRENCY: clampInt(parseInt(process.env.NAV_TRIGGER_PROBE_CONCURRENCY || '2', 10), 1, 4),
  // Attempt one fresh-context retry when DOM extraction returns 0 nodes
  ANALYSIS_RETRY_ON_EMPTY_DOM:    process.env.ANALYSIS_RETRY_ON_EMPTY_DOM !== 'false',
  // Output mode: 'compact' (default, QA-oriented) | 'debug' (full extraction detail)
  OUTPUT_MODE:                    process.env.OUTPUT_MODE || 'compact',
};

function parseNavTriggerMode(value) {
  return String(value ?? 'fast').trim().toLowerCase() === 'deep' ? 'deep' : 'fast';
}

function clampInt(value, min, max) {
  const parsed = Number.isFinite(value) ? value : min;
  return Math.max(min, Math.min(max, parsed));
}

// ── Entry point ────────────────────────────────────────────────────────────────

/**
 * Analyze one page — the core Analyze Worker behavior.
 *
 * @param {{ jobId: string, originalUrl: string, requestUrl: string }} params
 *   originalUrl — defines the root exploration scope (rootHost)
 *   requestUrl  — the specific page being analyzed in this execution
 * @returns {Promise<{ outputPath: string, currentPageStatus: string, finalReport?: object, summary: object }>}
 */
export async function runAnalysis({
  jobId,
  originalUrl,
  requestUrl,
  // ── Crawl mode overrides (all optional — safe to omit for single-page use) ──
  // sharedBrowser:    reuse an existing Browser instance; skip launchBrowser/close
  // sharedGraph:      reuse an existing in-memory graph object; a new empty
  //                   graph is created per request when this is not provided
  // pageOutDir:       override output directory (default: jobOutputDir(jobId))
  // storageStatePath: Playwright storageState file for authenticated sessions
  sharedBrowser    = null,
  sharedGraph      = null,
  pageOutDir       = null,
  storageStatePath = null,
  blockResources   = null,
  allowAuthDomainAnalysis = false,
  // ── Async worker count overrides (null → fall back to CONFIG / env defaults) ─
  // maxParallelPreflightChecks: concurrent preflight HTTP checks for this page
  maxParallelPreflightChecks = null,
}) {
  // Resolve effective worker counts: request-level override > env default
  const effectiveMaxPreflightChecks = maxParallelPreflightChecks ?? CONFIG.MAX_PARALLEL_PREFLIGHT_CHECKS;
  const outDir        = pageOutDir ?? jobOutputDir(jobId);
  const startedAt     = new Date().toISOString();

  await fs.mkdir(outDir, { recursive: true });

  const rootHost    = new URL(originalUrl).hostname;
  const requestHost = new URL(requestUrl).hostname;
  const authDomainScopeAllowed = allowAuthDomainAnalysis && requestHost !== rootHost && isAuthLikeUrl(requestUrl, rootHost);
  const requestAllowedByScope = requestHost === rootHost || authDomainScopeAllowed;

  console.log(`[runAnalysis] job=${jobId}  rootHost=${rootHost}  requestUrl=${requestUrl}`);

  // Scope guard — requestHost must match rootHost exactly, except bounded auth/login providers.
  if (!requestAllowedByScope) {
    const stopReason = `요청 호스트 ${requestHost}가 루트 호스트 ${rootHost}와 일치하지 않습니다`;
    console.log(`[scope] STOP — ${stopReason}`);

    const stoppedReport = {
      jobId,
      startedAt,
      finishedAt:        new Date().toISOString(),
      currentPageStatus: 'stopped_out_of_scope',
      input:             { originalUrl, requestUrl },
      scope: {
        rootHost,
        requestHost,
        requestAllowed:       false,
        scopeException:       null,
        finalRenderedHost:    null,
        finalRenderedAllowed: null,
        stopReason,
      },
      phase1:           null,
      phase3:           null,
      graphUpdate:      null,
      candidateSummary: null,
      queueSummary:     null,
    };

    await writeJson(path.join(outDir, 'final-report.json'), stoppedReport);

    return {
      outputPath:        outDir,
      currentPageStatus: 'stopped_out_of_scope',
      originalUrl,
      requestUrl,
      rootHost,
      requestHost,
      reason:            stopReason,
      offendingUrl:      requestUrl,
      summary:           { phase1: null, phase3: null, graphUpdate: null },
    };
  }

  if (authDomainScopeAllowed) {
    console.log(`[scope] auth-domain exception allowed — ${requestHost}`);
  }

  const graph = sharedGraph ?? createGraph();
  console.log(`[graph] ${sharedGraph ? 'shared' : 'new'}  nodes=${Object.keys(graph.nodes).length}  edges=${Object.keys(graph.edges).length}`);

  const inputIdentity = computePageIdentity(requestUrl);
  if (!inputIdentity) throw new Error(`Cannot compute page identity for: ${requestUrl}`);
  console.log(`[graph] input dedupKey=${inputIdentity.dedupKey}`);

  const existingInputNode = findNode(graph, inputIdentity.dedupKey);
  if (existingInputNode?.analyzed) {
    console.log(`[graph] SKIP — page already analyzed at ${existingInputNode.analyzedAt}`);

    const skipReason = `page ${inputIdentity.dedupKey} was already fully analyzed on ${existingInputNode.analyzedAt}`;
    const skippedReport = {
      jobId,
      startedAt,
      finishedAt:        new Date().toISOString(),
      currentPageStatus: 'skipped_existing_page',
      input:             { originalUrl, requestUrl },
      scope: {
        rootHost,
        requestHost,
        requestAllowed:       true,
        scopeException:       authDomainScopeAllowed ? 'auth_domain' : null,
        finalRenderedHost:    null,
        finalRenderedAllowed: null,
        stopReason:           null,
      },
      inputPage: {
        requestUrl,
        ...inputIdentity,
        nodeId:           existingInputNode.nodeId,
        graphNodeCreated: false,
        skipReason,
      },
      phase1:           null,
      phase3:           null,
      graphUpdate:      { graphNodeCreated: false, graphNodeReused: true, graphEdgeCreatedCount: 0, graphEdgeReusedCount: 0 },
      candidateSummary: null,
      queueSummary:     null,
    };

    await writeJson(path.join(outDir, 'final-report.json'), skippedReport);
    await saveSnapshot(outDir, graph);

    return {
      outputPath:        outDir,
      currentPageStatus: 'skipped_existing_page',
      originalUrl,
      requestUrl,
      rootHost,
      requestHost,
      reason:            skipReason,
      summary: {
        phase1:      null,
        phase3:      null,
        graphUpdate: { graphNodeCreated: false, graphNodeReused: true },
      },
    };
  }

  // In crawl mode (sharedBrowser provided) we must NOT close it when we are done.
  let browser      = sharedBrowser ?? null;
  let _ownsBrowser = !sharedBrowser;
  let baseCtx      = null;
  let baseCtxClosed = false;
  if (!browser) {
    browser      = await launchBrowser();
    _ownsBrowser = true;
  }
  try {

    console.log('[phase1] starting');

    const navDefenseEnabled      = CONFIG.NAV_DEFENSE_ENABLED;
    let navDefenseApplied        = false;
    let blockedNavigationCount   = 0;
    const postAuthMode           = !!storageStatePath;
    let postAuthStabilizationResult = null;
    let analysisContextReused    = false;
    let finalEffectiveAnalysisUrl = requestUrl;
    let analysisQualityNote      = null;
    // URL/timestamp tracking: detect drift between screenshot and DOM extraction steps
    let screenshotCapturedAtUrl   = null;
    let screenshotCapturedAtTime  = null;
    let staticNodesExtractedAtUrl = null;
    let staticNodesExtractedAtTime= null;
    let linksExtractedAtUrl       = null;
    let linksExtractedAtTime      = null;
    let postAuthDomProbeResult    = null;
    let preferCdpSnapshotExtraction = false;

    baseCtx = await createFreshContext(browser, { storageState: storageStatePath, blockResources });
    // Nav defense starts in ALLOW mode — SPA can redirect freely during initial load
    if (navDefenseEnabled) await installNavigationDefense(baseCtx);

    const basePage = await baseCtx.newPage();
    await navigateTo(basePage, requestUrl);

    if (postAuthMode) {
      console.log('[post-auth] storageState active — waiting for URL to stabilize before analysis …');
      postAuthStabilizationResult = await waitForPostAuthStability(basePage, {
        quietWindowMs:  CONFIG.ANALYSIS_READY_QUIET_WINDOW_MS,
        maxWaitMs:      CONFIG.POST_AUTH_SETTLE_MS,
        pollIntervalMs: 250,
        requireBody:    true,
      });

      finalEffectiveAnalysisUrl = postAuthStabilizationResult.finalUrl;

      if (!postAuthStabilizationResult.stable) {
        console.log(`[post-auth] WARNING — page did not fully stabilize: ${postAuthStabilizationResult.reason}`);
        analysisQualityNote = 'SPA auto-navigation caused instability during post-auth settle; results may be degraded';
      } else {
        console.log(`[post-auth] page stable at: ${finalEffectiveAnalysisUrl}`);
      }

      // Second-pass re-entry: re-navigate to the settled URL so the SPA boots
      // under an already-locked defense, preventing boot-time auto-redirects
      if (CONFIG.SECOND_PASS_REENTRY) {
        const reentryUrl = postAuthStabilizationResult.finalUrl ?? requestUrl;
        console.log(`[post-auth] second-pass re-entry → ${reentryUrl}`);
        try {
          await basePage.goto(reentryUrl, { waitUntil: 'load', timeout: 35_000 });
          await waitForPageSettled(basePage, { networkIdleTimeoutMs: 6_000, stabilityTimeoutMs: 2_000 });
          analysisContextReused = true;
          finalEffectiveAnalysisUrl = basePage.url();
          console.log(`[post-auth] re-entry complete — final URL: ${finalEffectiveAnalysisUrl}`);
        } catch (reentryErr) {
          console.log(`[post-auth] second-pass re-entry failed (${reentryErr.message}) — continuing with current page`);
        }
      }

      if (navDefenseEnabled) {
        navDefenseApplied = await lockNavigationDefense(basePage);
        if (navDefenseApplied) console.log('[nav-defense] locked — SPA navigation blocked for analysis');
      }

      if (CONFIG.POST_AUTH_DOM_PROBE_ENABLED) {
        console.log('[post-auth-readiness] running DOM readiness probe …');
        postAuthDomProbeResult = await probePostAuthReadiness(basePage, {
          minElementCount:      10,
          minEvaluateSuccesses: CONFIG.MIN_EVALUATE_SUCCESSES_BEFORE_ANALYSIS,
          maxWaitMs:            CONFIG.MAX_POST_AUTH_READINESS_WAIT_MS,
          quietWindowMs:        CONFIG.POST_AUTH_READY_QUIET_WINDOW_MS,
          expectedUrl:          finalEffectiveAnalysisUrl,
          maxEvaluateFailuresBeforeFallback: CONFIG.POST_AUTH_MAX_EVALUATE_FAILURES,
        });
        if (!postAuthDomProbeResult.ready) {
          console.log(`[post-auth-readiness] WARNING — DOM not ready: ${postAuthDomProbeResult.reason}`);
          if (!analysisQualityNote) {
            analysisQualityNote = postAuthDomProbeResult.preferCdpSnapshot
              ? `post-auth evaluate context unstable (${postAuthDomProbeResult.reason}); CDP snapshot extraction preferred`
              : `post-auth DOM readiness probe failed (${postAuthDomProbeResult.reason}); ` +
                `evaluate failures=${postAuthDomProbeResult.evaluateFailures} — extraction may be empty`;
          }
        } else {
          console.log(`[post-auth-readiness] ready — score=${postAuthDomProbeResult.score} waited=${postAuthDomProbeResult.waitedMs}ms`);
        }
        preferCdpSnapshotExtraction = postAuthDomProbeResult.preferCdpSnapshot === true;
      }
    }

    // Render readiness check — gates Phase 1 until the page has settled sufficiently
    let readinessResult;
    if (preferCdpSnapshotExtraction) {
      console.log('[render-readiness] skipped — post-auth evaluate context is unstable; CDP snapshot fallback preferred');
      readinessResult = {
        degradedMode: true,
        readinessScore: 0,
        passedSignals: 0,
        totalSignals: 0,
        message: 'skipped because post-auth evaluate context is unstable; CDP snapshot fallback preferred',
        warnings: [postAuthDomProbeResult?.reason ?? 'post-auth evaluate context unstable'],
      };
    } else {
      console.log('[render-readiness] checking …');
      readinessResult = await checkRenderReadiness(basePage);
    }
    if (CONFIG.OUTPUT_MODE !== 'compact') {
      await writeJson(path.join(outDir, 'render-readiness.json'), readinessResult);
    }

    let automationChallenge = null;
    if (CONFIG.AUTOMATION_CHALLENGE_DETECTION_ENABLED) {
      automationChallenge = await detectAutomationChallenge(basePage);
      if (automationChallenge.present) {
        console.log(`[challenge] detected ${automationChallenge.challengeTypes.join(', ') || 'automation challenge'} — manual verification required`);
        await writeJson(path.join(outDir, 'automation-challenge.json'), automationChallenge).catch(() => {});

        if (CONFIG.STOP_ON_AUTOMATION_CHALLENGE) {
          const jobDirName = path.basename(outDir);
          const challengeScreenshot = path.join(outDir, 'challenge.png');
          const challengeFinalUrl = (() => { try { return basePage.url(); } catch { return requestUrl; } })();
          await basePage.screenshot({ path: challengeScreenshot, fullPage: false, animations: 'disabled' }).catch(() => {});
          await baseCtx.close().catch(() => {});
          baseCtxClosed = true;

          const challengeReport = buildManualVerificationReport({
            jobId,
            startedAt,
            originalUrl,
            requestUrl,
            rootHost,
            requestHost,
            finalUrl: challengeFinalUrl,
            allowAuthDomainAnalysis,
            readinessResult,
            automationChallenge,
            jobDirName,
          });
          await writeJson(path.join(outDir, 'final-report.json'), challengeReport);
          console.log(`[challenge] stopped → ${outDir}`);

          return {
            outputPath:              outDir,
            finalReport:             challengeReport,
            currentPageStatus:       'manual_verification_required',
            originalUrl,
            requestUrl,
            rootHost,
            requestHost,
            reason:                  `자동화 차단 감지: ${automationChallenge.challengeTypes.join(', ') || '알 수 없는 유형'}`,
            challengeScreenshotPath: challengeScreenshot,
            nextQueueUrls:           [],
            authGatedUrls:           [],
            inputPage:               null,
            summary: {
              phase1: { automationChallenge, rawNodeCount: 0, finalLabeledNodeCount: 0 },
              phase3: { discoveredUrlCount: 0, filteredUrlCount: 0, queueReadyCount: 0, holdCount: 0 },
              graphUpdate: { inputNodeCreated: false, candidateNodeCreated: 0, graphEdgeCreatedCount: 0 },
            },
          };
        }
      }
    }

    if (readinessResult.degradedMode) {
      console.log(`[render-readiness] DEGRADED — proceeding anyway: ${readinessResult.message}`);
      // In post-auth mode we have already performed the second-pass re-entry above,
      // so we skip the re-navigate here to avoid undoing the defense lock.
      // In non-auth mode, attempt a re-navigate to get a stable context.
      if (!postAuthMode) {
        console.log('[render-readiness] waiting for current navigation to settle …');
        await basePage.waitForLoadState('domcontentloaded', { timeout: 12_000 }).catch(() => {});
        await waitForPageSettled(basePage, { networkIdleTimeoutMs: 3_000, stabilityTimeoutMs: 2_000 });

        console.log(`[render-readiness] re-navigating to ${requestUrl} for stable context …`);
        try {
          await basePage.goto(requestUrl, { waitUntil: 'load', timeout: 30_000 });
          await waitForPageSettled(basePage, { networkIdleTimeoutMs: 6_000, stabilityTimeoutMs: 2_000 });
        } catch (navErr) {
          console.log(`[render-readiness] re-navigate failed (${navErr.message}) — continuing`);
        }
        console.log(`[render-readiness] stable context at: ${basePage.url()}`);
      } else {
        console.log('[render-readiness] skipping re-navigate (post-auth second-pass already performed)');
        if (!analysisQualityNote) analysisQualityNote = 'render readiness degraded after post-auth stabilization; results may be partial';
      }
    } else {
      console.log(`[render-readiness] OK — score=${readinessResult.readinessScore} signals=${readinessResult.passedSignals}/${readinessResult.totalSignals}`);
    }

    console.log('[stabilize] starting');
    const stabResult = await stabilizePage(basePage, {
      enabled:           CONFIG.STABILIZE_PAGE,
      coverageThreshold: CONFIG.STABILIZE_COVERAGE_THRESHOLD,
      minZIndex:         CONFIG.STABILIZE_MIN_ZINDEX,
    });
    if (CONFIG.OUTPUT_MODE !== 'compact') {
      await writeJson(path.join(outDir, 'initial-stabilization.json'), stabResult);
    }
    console.log(
      `[stabilize] done — blockers=${stabResult.blockerCount}` +
      ` dismissed=${stabResult.dismissedCount} hidden=${stabResult.hiddenCount}` +
      ` mediaPaused=${stabResult.pausedMediaCount} ok=${stabResult.stabilizationSucceeded}`
    );

    // Intro overlay detection — 어떠한 side-effect 도 없는 1회 스냅샷.
    // 이 메타는 compact report 의 pageReadiness.introOverlay 로 나가고
    // AI 시나리오 생성기/실행기가 이를 참고해 첫 step 으로
    // 인트로 대기 행동을 넣을지 결정한다.
    let introOverlay = null;
    try {
      introOverlay = await detectIntroOverlayForAnalysis(basePage);
      if (introOverlay?.present) {
        console.log(
          `[intro-overlay] 감지됨 type=${introOverlay.type}` +
          ` cover=${(introOverlay.coverage * 100).toFixed(0)}%` +
          (introOverlay.durationSec ? ` dur=${introOverlay.durationSec}s` : '') +
          ` action=${introOverlay.recommendedAction}` +
          (introOverlay.skipHints ? ` skipHints=${introOverlay.skipHints.length}` : '')
        );

        // 인트로를 적극적으로 끊고 대기 — 이게 없으면 DOM 추출과 baseline
        // 스크린샷이 인트로에 가려진 미수화 상태에서 수행된다.
        // recommendedWaitMs + 약간의 여유(1.5s) 로 상한 계산.
        const dismissTimeout = Math.min(
          (introOverlay.recommendedWaitMs ?? 5_000) + 1_500,
          8_000,
        );
        const dismissResult = await dismissIntroOverlayForAnalysis(basePage, introOverlay, {
          maxWaitMs: dismissTimeout,
          log:       (m) => console.log(m),
        });
        console.log(
          `[intro-overlay] dismiss 완료 — action=${dismissResult.action}` +
          ` waited=${dismissResult.waitedMs}ms hidden=${dismissResult.hidden}`
        );
        await waitForPageSettled(basePage, { networkIdleTimeoutMs: 3_000, stabilityTimeoutMs: 2_000 });
      } else {
        console.log('[intro-overlay] 감지되지 않음');
      }
    } catch (introErr) {
      console.log(`[intro-overlay] 처리 실패 (${introErr?.message ?? introErr}) — 계속`);
    }

    // Install background popup auto-closer so modals that appear AFTER the
    // initial stabilization pass (e.g. delayed welcome coupons, cookie banners
    // triggered by scroll, late-init ad overlays) are cleared automatically
    // throughout the entire analysis lifetime of this page.
    installPopupAutoCloser(basePage, { intervalMs: 3000 });

    const frameSummary = await inspectFrames(basePage);
    if (CONFIG.OUTPUT_MODE !== 'compact') {
      await writeJson(path.join(outDir, 'frame-summary.json'), frameSummary);
    }
    console.log(`[frames] ${frameSummary.totalFrameCount} frame(s) (${frameSummary.crossOriginCount} cross-origin, ${frameSummary.sameOriginCount} same-origin)`);

    const baselinePng = path.join(outDir, 'baseline.png');

    // page.evaluate() may RESOLVE undefined (not throw) when mid-navigation — apply ?? fallback after await
    const dimensions = (
      await basePage.evaluate(() => ({
        width:  Math.max(document.body.scrollWidth,  document.documentElement.scrollWidth,  document.body.offsetWidth,  document.documentElement.offsetWidth,  document.documentElement.clientWidth),
        height: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, document.body.offsetHeight, document.documentElement.offsetHeight, document.documentElement.clientHeight),
      })).catch(() => null)
    ) ?? { width: 1920, height: 1080 };

    console.log(`[phase1] page dimensions: ${dimensions.width}x${dimensions.height}`);

    // fullPage screenshot with size guard (SkBitmap allocation crashes above ~15000px)
    try {
      if (dimensions.height > 15000 || dimensions.width > 8000) {
        console.log('[phase1] page too large for fullPage screenshot, using viewport screenshot');
        await basePage.screenshot({ path: baselinePng, fullPage: false, animations: 'disabled' });
      } else {
        try {
          await basePage.screenshot({ path: baselinePng, fullPage: true, animations: 'disabled' });
        } catch (err) {
          console.log(`[phase1] fullPage screenshot failed (${err.message}), retrying with viewport screenshot...`);
          await basePage.screenshot({ path: baselinePng, fullPage: false, animations: 'disabled' });
        }
      }
    } catch (screenshotErr) {
      // Page navigated or context was destroyed mid-screenshot.  Write an empty
      // placeholder so downstream code always finds baseline.png.
      console.log(`[phase1] screenshot failed entirely (${screenshotErr.message}) — writing placeholder`);
      await fs.writeFile(baselinePng, Buffer.alloc(0));
    }
    // Record URL/time at screenshot capture (detect cross-step URL drift)
    screenshotCapturedAtUrl  = (() => { try { return basePage.url(); } catch { return finalEffectiveAnalysisUrl; } })();
    screenshotCapturedAtTime = new Date().toISOString();
    console.log('[phase1] baseline.png saved');

    // Secondary network-level navigation block (complements addInitScript JS-level block).
    // route() catches server-triggered redirects; JS pushState/replaceState are
    // already handled by the init script defense installed above.
    console.log('[phase1] installing secondary network-level navigation block …');
    await basePage.route('**/*', (route) => {
      if (route.request().isNavigationRequest()) {
        blockedNavigationCount++;
        console.log(`[phase1] BLOCKED network navigation: ${route.request().url()}`);
        return route.abort('aborted');
      }
      return route.continue();
    });

    // DOM extraction with degradation metadata.
    // Each call is wrapped independently so a failure in one does not block the others.
    const _NAV_ERRS = ['refs.set', 'Execution context was destroyed',
                       'Target page, context or browser has been closed',
                       'navigation', 'detached'];
    const _isNavErr = (err) => _NAV_ERRS.some((s) => err.message?.toLowerCase().includes(s.toLowerCase()));

    // Degradation tracking — populated by failed evaluate calls below
    const evaluateDegradation = {
      getPageMeta:          { degraded: false, reason: null },
      extractStaticNodes:   { degraded: false, reason: null },
      getPageLinks:         { degraded: false, reason: null },
    };
    let liteExtractionUsed = false;
    let locatorFallbackExtractionUsed = false;
    let cdpSnapshotExtractionUsed = false;

    console.log('[phase1] extracting static nodes, metadata and links …');
    let pageMeta = { finalUrl: finalEffectiveAnalysisUrl || requestUrl, title: '', description: '', lang: '', canonical: null,
                     ogUrl: null, viewport: null, robots: null, metaTags: [] };
    let nodeResult = { nodes: [], droppedNodes: [], visibilityMismatches: [] };
    let pageLinks = { anchors: [], areas: [], formActions: [] };

    if (preferCdpSnapshotExtraction) {
      const reason = postAuthDomProbeResult?.reason ?? 'post-auth evaluate context unstable';
      console.log(`[phase1-cdp] post-auth evaluate unstable — skipping JS DOM extraction and using CDP snapshot first (${reason})`);
      evaluateDegradation.getPageMeta = { degraded: true, reason: `skipped_due_to_unstable_evaluate_context:${reason}` };
      evaluateDegradation.extractStaticNodes = { degraded: true, reason: `cdp_snapshot_preferred:${reason}` };
      evaluateDegradation.getPageLinks = { degraded: true, reason: `skipped_due_to_unstable_evaluate_context:${reason}` };
      const cdpResult = await extractStaticNodesCdpSnapshotFallback(basePage);
      if (cdpResult.nodes.length > 0) {
        nodeResult = cdpResult;
        cdpSnapshotExtractionUsed = true;
        evaluateDegradation.extractStaticNodes.cdpSnapshotRecovery = true;
        console.log(`[phase1-cdp] recovered ${cdpResult.nodes.length} nodes via early CDP DOMSnapshot (layout=${cdpResult.cdpSnapshotStats?.layoutCount ?? 0})`);
      } else {
        nodeResult = cdpResult;
        console.log(`[phase1-cdp] early CDP snapshot yielded 0 nodes (${cdpResult.extractedVia}) — falling back to JS extraction`);
      }
    }

    if (!cdpSnapshotExtractionUsed) {
      pageMeta = (await getPageMeta(basePage).catch((err) => {
        if (_isNavErr(err)) {
          const msg = `navigation mid-evaluate (${err.message.slice(0, 80)})`;
          console.log(`[phase1] getPageMeta: ${msg} — using fallback`);
          evaluateDegradation.getPageMeta = { degraded: true, reason: msg };
          return null;
        }
        throw err;
      })) ?? pageMeta;

      nodeResult = (await extractStaticNodes(basePage, CONFIG.NODE_FILTER).catch((err) => {
        if (_isNavErr(err)) {
          const msg = `navigation mid-evaluate (${err.message.slice(0, 80)})`;
          console.log(`[phase1] extractStaticNodes: ${msg} — using empty result`);
          evaluateDegradation.extractStaticNodes = { degraded: true, reason: msg };
          return null;
        }
        throw err;
      })) ?? { nodes: [], droppedNodes: [], visibilityMismatches: [] };
    }
    // Record URL/time after static node extraction
    staticNodesExtractedAtUrl  = (() => { try { return basePage.url(); } catch { return finalEffectiveAnalysisUrl; } })();
    staticNodesExtractedAtTime = new Date().toISOString();

    if (!preferCdpSnapshotExtraction || !cdpSnapshotExtractionUsed) {
      pageLinks = (await getPageLinks(basePage).catch((err) => {
        if (_isNavErr(err)) {
          const msg = `navigation mid-evaluate (${err.message.slice(0, 80)})`;
          console.log(`[phase1] getPageLinks: ${msg} — using empty result`);
          evaluateDegradation.getPageLinks = { degraded: true, reason: msg };
          return null;
        }
        throw err;
      })) ?? pageLinks;
    }
    // Record URL/time after link extraction
    linksExtractedAtUrl  = (() => { try { return basePage.url(); } catch { return finalEffectiveAnalysisUrl; } })();
    linksExtractedAtTime = new Date().toISOString();

    // Summarize degradation for quality classification
    const anyDegraded = Object.values(evaluateDegradation).some((v) => v.degraded);
    if (anyDegraded) {
      const degradedSteps = Object.entries(evaluateDegradation)
        .filter(([, v]) => v.degraded).map(([k]) => k).join(', ');
      console.log(`[phase1] DEGRADED evaluate steps: ${degradedSteps}`);
      if (!analysisQualityNote) {
        analysisQualityNote =
          `execution-context destruction during DOM extraction (${degradedSteps}); ` +
          'analysis retried in defended context but page remained unstable';
      }
    }

    // Lite-mode fallback: when full extraction degraded, try fast semantic-only extraction on same page.
    if (nodeResult.nodes.length === 0 && evaluateDegradation.extractStaticNodes.degraded) {
      console.log('[phase1-lite] full extraction degraded — trying lite semantic fallback on same page …');
      const liteResult = await extractStaticNodesLite(basePage);
      if (liteResult.nodes.length > 0) {
        nodeResult.nodes        = liteResult.nodes;
        nodeResult.droppedNodes = [];
        nodeResult.extractedVia = liteResult.extractedVia;
        liteExtractionUsed      = true;
        staticNodesExtractedAtUrl  = (() => { try { return basePage.url(); } catch { return finalEffectiveAnalysisUrl; } })();
        staticNodesExtractedAtTime = new Date().toISOString();
        // Lite recovery counts as a partial clear of the full-extraction degradation
        evaluateDegradation.extractStaticNodes.liteRecovery = true;
        console.log(`[phase1-lite] recovered ${liteResult.nodes.length} semantic nodes via lite extraction`);
      } else {
        console.log(`[phase1-lite] lite extraction also yielded 0 nodes (${liteResult.extractedVia}) — trying locator fallback`);
        const locatorResult = await extractStaticNodesLocatorFallback(basePage);
        if (locatorResult.nodes.length > 0) {
          nodeResult.nodes        = locatorResult.nodes;
          nodeResult.droppedNodes = [];
          nodeResult.extractedVia = locatorResult.extractedVia;
          locatorFallbackExtractionUsed = true;
          staticNodesExtractedAtUrl  = (() => { try { return basePage.url(); } catch { return finalEffectiveAnalysisUrl; } })();
          staticNodesExtractedAtTime = new Date().toISOString();
          evaluateDegradation.extractStaticNodes.locatorRecovery = true;
          console.log(`[phase1-locator] recovered ${locatorResult.nodes.length} nodes via locator fallback (errors=${locatorResult.locatorErrors})`);
        } else {
          console.log(`[phase1-locator] locator fallback also yielded 0 nodes (errors=${locatorResult.locatorErrors}) — trying CDP snapshot fallback`);
          const cdpResult = await extractStaticNodesCdpSnapshotFallback(basePage);
          if (cdpResult.nodes.length > 0) {
            nodeResult.nodes        = cdpResult.nodes;
            nodeResult.droppedNodes = [];
            nodeResult.extractedVia = cdpResult.extractedVia;
            cdpSnapshotExtractionUsed = true;
            staticNodesExtractedAtUrl  = (() => { try { return basePage.url(); } catch { return finalEffectiveAnalysisUrl; } })();
            staticNodesExtractedAtTime = new Date().toISOString();
            evaluateDegradation.extractStaticNodes.cdpSnapshotRecovery = true;
            console.log(`[phase1-cdp] recovered ${cdpResult.nodes.length} nodes via CDP DOMSnapshot (layout=${cdpResult.cdpSnapshotStats?.layoutCount ?? 0})`);
          } else {
            console.log(`[phase1-cdp] CDP snapshot fallback also yielded 0 nodes (${cdpResult.extractedVia}) — will try full retry`);
          }
        }
      }
    }

    // Warn if URL changed between screenshot and DOM extraction
    if (screenshotCapturedAtUrl && staticNodesExtractedAtUrl &&
        screenshotCapturedAtUrl !== staticNodesExtractedAtUrl) {
      console.log(
        `[phase1] WARNING — URL drift: screenshot@${screenshotCapturedAtUrl} ` +
        `vs DOM@${staticNodesExtractedAtUrl}`
      );
      if (!analysisQualityNote) {
        analysisQualityNote =
          'screenshot was captured on final page state, but DOM extraction happened after execution context changed';
      }
    }

    // Quality gate (first pass) — determines whether to retry
    const screenshotExists = (await fs.stat(baselinePng).then((s) => s.size > 0).catch(() => false));
    const firstPassQuality = computePhase1Quality({
      evaluateDegradation,
      allNodes: nodeResult.nodes,
      pageLinks,
      screenshotExists,
      postAuthMode,
    });
    console.log(
      `[phase1] quality gate (first pass): ${firstPassQuality.phase1QualityState}` +
      ` nodes=${firstPassQuality.rawNodeCount} links=${firstPassQuality.totalLinks}` +
      ` domOk=${firstPassQuality.domExtractionSucceeded}` +
      (firstPassQuality.emptyResultCause ? ` cause=${firstPassQuality.emptyResultCause}` : '') +
      (liteExtractionUsed ? ' [lite-mode]' : '') +
      (locatorFallbackExtractionUsed ? ' [locator-fallback]' : '') +
      (cdpSnapshotExtractionUsed ? ' [cdp-snapshot]' : '')
    );

    // Analysis retry — when first pass yielded 0 nodes, attempt once more in a fresh defended context
    let analysisRetryAttempted    = false;
    let analysisRetrySucceeded    = false;
    let analysisRetryImprovedNodeCount = 0;
    const _shouldRetry = CONFIG.ANALYSIS_RETRY_ON_EMPTY_DOM &&
      storageStatePath &&   // only when we have auth credentials to reuse
      firstPassQuality.rawNodeCount === 0 &&   // lite fallback also failed
      ['screenshot_only_no_dom', 'context_destroyed_mid_analysis', 'post_auth_unstable']
        .includes(firstPassQuality.phase1QualityState);

    if (_shouldRetry) {
      console.log(`[phase1-retry] Attempting DOM re-extraction in fresh defended context (cause: ${firstPassQuality.emptyResultCause}) …`);
      analysisRetryAttempted = true;
      const retryUrl = finalEffectiveAnalysisUrl || requestUrl;

      let retryCtx = null;
      try {
        retryCtx = await createFreshContext(browser, { storageState: storageStatePath, blockResources });
        if (navDefenseEnabled) {
          await installNavigationDefense(retryCtx);
        }

        const retryPage = await retryCtx.newPage();
        await navigateTo(retryPage, retryUrl);

        // Wait for URL to settle with a stricter quiet window
        const retryStability = await waitForPostAuthStability(retryPage, {
          quietWindowMs:  Math.max(CONFIG.ANALYSIS_READY_QUIET_WINDOW_MS, 3000),
          maxWaitMs:      CONFIG.POST_AUTH_SETTLE_MS,
          pollIntervalMs: 250,
          requireBody:    true,
        });
        console.log(`[phase1-retry] URL stability: stable=${retryStability.stable} url=${retryStability.finalUrl}`);

        // Lock nav defense
        if (navDefenseEnabled) {
          await lockNavigationDefense(retryPage).catch(() => {});
        }

        // Stricter DOM readiness probe
        const retryReadiness = await probePostAuthReadiness(retryPage, {
          minElementCount:      10,
          minEvaluateSuccesses: Math.max(CONFIG.MIN_EVALUATE_SUCCESSES_BEFORE_ANALYSIS, 3),
          maxWaitMs:            CONFIG.MAX_POST_AUTH_READINESS_WAIT_MS,
          quietWindowMs:        CONFIG.POST_AUTH_READY_QUIET_WINDOW_MS,
          expectedUrl:          retryStability.finalUrl,
          maxEvaluateFailuresBeforeFallback: CONFIG.POST_AUTH_MAX_EVALUATE_FAILURES,
        });
        console.log(`[phase1-retry] DOM probe: ready=${retryReadiness.ready} score=${retryReadiness.score}`);

        // Install secondary network block
        await retryPage.route('**/*', (route) => {
          if (route.request().isNavigationRequest()) return route.abort('aborted');
          return route.continue();
        });

        // Re-extract DOM
        const retryMeta = await getPageMeta(retryPage).catch(() => null);
        let retryNodeResult = await extractStaticNodes(retryPage, CONFIG.NODE_FILTER).catch(() => null);
        if ((retryNodeResult?.nodes?.length ?? 0) === 0) {
          const retryLiteResult = await extractStaticNodesLite(retryPage).catch(() => null);
          if ((retryLiteResult?.nodes?.length ?? 0) > 0) {
            retryNodeResult = retryLiteResult;
            liteExtractionUsed = true;
            console.log(`[phase1-retry] lite fallback recovered ${retryLiteResult.nodes.length} nodes`);
          } else {
            const retryLocatorResult = await extractStaticNodesLocatorFallback(retryPage).catch(() => null);
            if ((retryLocatorResult?.nodes?.length ?? 0) > 0) {
              retryNodeResult = retryLocatorResult;
              locatorFallbackExtractionUsed = true;
              console.log(`[phase1-retry] locator fallback recovered ${retryLocatorResult.nodes.length} nodes (errors=${retryLocatorResult.locatorErrors ?? 0})`);
            } else {
              const retryCdpResult = await extractStaticNodesCdpSnapshotFallback(retryPage).catch(() => null);
              if ((retryCdpResult?.nodes?.length ?? 0) > 0) {
                retryNodeResult = retryCdpResult;
                cdpSnapshotExtractionUsed = true;
                console.log(`[phase1-retry] CDP snapshot fallback recovered ${retryCdpResult.nodes.length} nodes (layout=${retryCdpResult.cdpSnapshotStats?.layoutCount ?? 0})`);
              }
            }
          }
        }
        const retryLinks      = await getPageLinks(retryPage).catch(() => null);

        const retryNodes     = retryNodeResult?.nodes ?? [];
        const retryPageLinks = retryLinks ?? { anchors: [], areas: [], formActions: [] };
        const retryLinkCount = (retryPageLinks.anchors?.length ?? 0) +
                               (retryPageLinks.areas?.length ?? 0) +
                               (retryPageLinks.formActions?.length ?? 0);

        console.log(`[phase1-retry] result: nodes=${retryNodes.length} links=${retryLinkCount}`);

        // Compare against nodeResult.nodes.length (allNodes not yet declared here)
        const _firstPassNodeCount = nodeResult.nodes.length;
        if (retryNodes.length > _firstPassNodeCount || retryLinkCount > 0) {
          // Retry produced better results — adopt them
          analysisRetrySucceeded          = true;
          analysisRetryImprovedNodeCount  = retryNodes.length - _firstPassNodeCount;

          // Patch the live variables that downstream code references
          nodeResult.nodes        = retryNodes;
          nodeResult.droppedNodes = retryNodeResult?.droppedNodes ?? [];
          if (retryMeta)  Object.assign(pageMeta, retryMeta);
          Object.assign(pageLinks, retryPageLinks);

          // Update URL tracking to retry context
          staticNodesExtractedAtUrl  = (() => { try { return retryPage.url(); } catch { return retryUrl; } })();
          staticNodesExtractedAtTime = new Date().toISOString();
          linksExtractedAtUrl        = staticNodesExtractedAtUrl;
          linksExtractedAtTime       = staticNodesExtractedAtTime;

          // Clear the degradation flags that triggered this retry
          if (evaluateDegradation.extractStaticNodes.degraded && retryNodes.length > 0) {
            evaluateDegradation.extractStaticNodes = { degraded: false, reason: 'cleared by successful retry' };
          }
          if (evaluateDegradation.getPageLinks.degraded && retryLinkCount > 0) {
            evaluateDegradation.getPageLinks = { degraded: false, reason: 'cleared by successful retry' };
          }

          console.log(`[phase1-retry] IMPROVED — adopted retry results (nodes +${analysisRetryImprovedNodeCount})`);
        } else {
          console.log('[phase1-retry] retry did not improve results — keeping first pass');
        }
      } catch (retryErr) {
        console.log(`[phase1-retry] retry failed: ${retryErr.message}`);
      } finally {
        if (retryCtx) {
          await retryCtx.close().catch(() => {});
        }
      }
    }

    // ── Refresh extracted data references after potential retry ───────────────
    // allNodes / droppedNodes / visibilityMismatches may have been patched by retry.

    // Final quality gate — re-evaluated after retry if one was attempted
    const finalQuality = analysisRetryAttempted
      ? computePhase1Quality({
          evaluateDegradation,
          allNodes: nodeResult.nodes,
          pageLinks,
          screenshotExists,
          postAuthMode,
        })
      : firstPassQuality;

    if (analysisRetryAttempted) {
      console.log(
        `[phase1] quality gate (after retry): ${finalQuality.phase1QualityState}` +
        ` nodes=${finalQuality.rawNodeCount} links=${finalQuality.totalLinks}`
      );
    }

    // ── REDIRECT SCOPE CHECK — final rendered URL must remain on rootHost ──────
    // A server-side redirect may navigate the browser to a different hostname.
    // Stop exploration immediately if the final rendered URL leaves the root scope.
    const finalUrl          = pageMeta.finalUrl || requestUrl;
    const finalRenderedHost = new URL(finalUrl).hostname;
    const finalAuthDomainScopeAllowed = finalRenderedHost !== rootHost && isAuthLikeUrl(finalUrl, rootHost) && (
      allowAuthDomainAnalysis || requestHost === rootHost || isAuthLikeUrl(requestUrl, rootHost)
    );
    const scopeException = (authDomainScopeAllowed || finalAuthDomainScopeAllowed) ? 'auth_domain' : null;
    const finalRenderedAllowedByScope = finalRenderedHost === rootHost || finalAuthDomainScopeAllowed;
    if (!finalRenderedAllowedByScope) {
      const stopReason = `최종 렌더링된 URL이 ${finalRenderedHost}로 이동하여 루트 호스트 ${rootHost}를 벗어났습니다`;
      console.log(`[scope] STOP (redirect) — ${stopReason}`);
      const domainBoundaryPng = path.join(outDir, 'baseline-annotated.png');
      await basePage.screenshot({ path: domainBoundaryPng, fullPage: false, animations: 'disabled' }).catch(() => {});
      await baseCtx.close();
      baseCtxClosed = true;

      const stoppedReport = {
        jobId,
        startedAt,
        finishedAt:        new Date().toISOString(),
        currentPageStatus: 'stopped_redirect_out_of_scope',
        input:             { originalUrl, requestUrl },
        scope: {
          rootHost,
          requestHost,
          requestAllowed:       true,
          scopeException:       scopeException,
          finalRenderedHost,
          finalRenderedAllowed: false,
          stopReason,
        },
        phase1:           { page: pageMeta, screenshots: { baseline: `outputs/${path.basename(outDir)}/baseline.png` } },
        phase3:           null,
        graphUpdate:      null,
        candidateSummary: null,
        queueSummary:     null,
      };

      await writeJson(path.join(outDir, 'final-report.json'), stoppedReport);

      return {
        outputPath:                   outDir,
        currentPageStatus:            'stopped_redirect_out_of_scope',
        originalUrl,
        requestUrl,
        rootHost,
        requestHost,
        reason:                       stopReason,
        offendingUrl:                 finalUrl,
        domainBoundaryScreenshotPath: domainBoundaryPng,
        summary:                      { phase1: null, phase3: null, graphUpdate: null },
      };
    }

    if (finalAuthDomainScopeAllowed) {
      console.log(`[scope] auth-domain redirect exception allowed — ${finalRenderedHost}`);
    }

    console.log(`[phase1] ${nodeResult.nodes.length} kept | ${nodeResult.droppedNodes.length} dropped | ${
      (pageLinks.anchors?.length ?? 0) + (pageLinks.areas?.length ?? 0) + (pageLinks.formActions?.length ?? 0)
    } raw links`);

    // ── Functional category classification ────────────────────────────────────
    // Runs in Node.js space using already-extracted node metadata.
    // Adds: functionalCategory, functionalCategoryCode, labelColor, categoryReason
    // Re-alias after potential retry patch so downstream uses fresh arrays.
    const allNodes             = nodeResult.nodes;
    const droppedNodes         = nodeResult.droppedNodes;
    const visibilityMismatches = nodeResult.visibilityMismatches ?? [];
    classifyNodes(allNodes);
    console.log('[phase1] functional categories classified');

    // ── Two-layer label filtering ─────────────────────────────────────────────
    // Layer 1 (rawNodes = allNodes): full extraction for reasoning/debug
    // Layer 2 (labelEligibleNodes):  only QA-meaningful nodes receive labels
    // This keeps structural context intact while reducing screenshot noise.
    const {
      labelEligibleNodes,
      debugEntries: labelDebugEntries,
      filterStats:  labelFilterStats,
    } = applyLabelFilter(allNodes, CONFIG.LABEL_FILTER);
    console.log(
      `[phase1] label filter: ${labelEligibleNodes.length}/${allNodes.length} eligible` +
      ` (mode=${CONFIG.LABEL_FILTER.labelMode}` +
      ` drop=${labelFilterStats.droppedTotal}` +
      ` decorative=${labelFilterStats.droppedDecorative}` +
      ` dup=${labelFilterStats.droppedDuplicate})`
    );

    const baselineAnnotatedPng = path.join(outDir, 'baseline-annotated.png');
    // Use only label-eligible nodes for annotation — keeps screenshots readable
    const annotatedNodes = selectAnnotationNodes(labelEligibleNodes, CONFIG.ANNOTATION_LIMIT);
    await annotateScreenshot(basePage, annotatedNodes, baselineAnnotatedPng);
    console.log('[phase1] baseline-annotated.png saved');

    // Write label filter debug artifact when enabled
    if (CONFIG.LABEL_FILTER.debugFilter) {
      await writeJson(path.join(outDir, 'label-filter-debug.json'), {
        generatedAt:  new Date().toISOString(),
        description:  'Per-node label filtering decisions. Use labelScore, labelEligible, and ' +
                      'keepOrDropReason to tune LABEL_MODE / LABEL_MIN_SCORE thresholds.',
        config:       CONFIG.LABEL_FILTER,
        filterStats:  labelFilterStats,
        entries:      labelDebugEntries,
      });
      console.log('[phase1] label-filter-debug.json saved');
    }

    // annotation-legend.json: written only in debug mode
    if (CONFIG.OUTPUT_MODE !== 'compact') {
      const legend = buildLegend(allNodes);
      await writeJson(path.join(outDir, 'annotation-legend.json'), legend);
      console.log('[phase1] annotation-legend.json saved');
    }

    // static.json: written only in debug mode (compact mode has elements in final-report)
    if (CONFIG.OUTPUT_MODE !== 'compact') {
      await writeJson(path.join(outDir, 'static.json'), {
        pageMetadata: pageMeta,
        pageLinks,
        nodeCount:    allNodes.length,
        droppedCount: droppedNodes.length,
        nodes:        allNodes,
      });
    }

    if (CONFIG.NODE_FILTER.debugDrop) {
      await writeJson(path.join(outDir, 'filtered-node-debug.json'), {
        keptCount: allNodes.length, droppedCount: droppedNodes.length,
        config: CONFIG.NODE_FILTER, keptNodes: allNodes, droppedNodes,
      });
      console.log('[phase1] filtered-node-debug.json saved');
    }

    // visibility-debug.json: written only in debug mode
    if (CONFIG.OUTPUT_MODE !== 'compact' && visibilityMismatches.length > 0) {
      await writeJson(path.join(outDir, 'visibility-debug.json'), {
        generatedAt:     new Date().toISOString(),
        totalMismatches: visibilityMismatches.length,
        description:     'Elements where aria-hidden state contradicts actual CSS rendering. ' +
                         'These are potential false-positive sources in DOM extraction.',
        mismatches:      visibilityMismatches,
      });
      console.log(`[phase1] visibility-debug.json saved — ${visibilityMismatches.length} mismatch(es)`);
    }

    // ── Lightweight navigation trigger discovery ─────────────────────────────
    // Heavy UI mutation exploration remains disabled. This pass only probes a
    // tiny set of navigation-looking buttons/links in isolated contexts so SPA
    // routes such as button-driven /login or /main can join the BFS queue.

    const allCandidates = CONFIG.NAV_TRIGGER_DISCOVERY_ENABLED
      ? selectNavigationTriggerCandidates(allNodes, CONFIG.MAX_NAV_TRIGGER_PROBES)
      : [];
    let triggerResults = [];
    const triggerMetrics = {
      mode: CONFIG.NAV_TRIGGER_MODE,
      workers: 0, totalMs: 0, contextCreateMs: 0, navigateMs: 0,
      runTriggerMs: 0, perTriggerMs: [],
      skippedFastTimeoutCount: 0,
      bboxFallbackClickCount: 0,
    };

    if (allCandidates.length > 0) {
      console.log(
        `[phase1] probing ${allCandidates.length} navigation trigger candidate(s)` +
        ` mode=${CONFIG.NAV_TRIGGER_MODE} concurrency=${CONFIG.NAV_TRIGGER_PROBE_CONCURRENCY}` +
        ` timeout=${CONFIG.NAV_TRIGGER_TIMEOUT_MS}ms`
      );
      const probe = await probeNavigationTriggers({
        browser,
        requestUrl,
        originalUrl,
        rootHost,
        candidates: allCandidates,
        storageStatePath,
        blockResources,
        timeoutMs: CONFIG.NAV_TRIGGER_TIMEOUT_MS,
        mode: CONFIG.NAV_TRIGGER_MODE,
        concurrency: CONFIG.NAV_TRIGGER_PROBE_CONCURRENCY,
      });
      triggerResults = probe.results;
      triggerMetrics.workers = probe.workers;
      triggerMetrics.totalMs = probe.totalMs;
      triggerMetrics.runTriggerMs = probe.totalMs;
      triggerMetrics.perTriggerMs = probe.perTriggerMs;
      triggerMetrics.contextCreateMs = probe.contextCreateMs;
      triggerMetrics.navigateMs = probe.navigateMs;
      triggerMetrics.skippedFastTimeoutCount = probe.skippedFastTimeoutCount;
      triggerMetrics.bboxFallbackClickCount = probe.bboxFallbackClickCount;
    }

    let executedCount = 0, changedCount = 0, navigatedAwayCount = 0;
    let navigatedToLoginSameHostCount = 0;
    let navigatedToLoginAuthHostCount = 0;
    let navigatedToInScopePageCount   = 0;
    let navigatedOutOfScopeCount      = 0;
    let navigatedToUnknownCount       = 0;
    let authDetectedTriggerCount      = 0;

    for (const result of triggerResults) {
      if (result.status !== 'skipped') executedCount++;
      switch (result.status) {
        case 'navigated_to_login_same_host': navigatedToLoginSameHostCount++; navigatedAwayCount++; break;
        case 'navigated_to_login_auth_host': navigatedToLoginAuthHostCount++; navigatedAwayCount++; break;
        case 'navigated_to_in_scope_page':   navigatedToInScopePageCount++;   navigatedAwayCount++; break;
        case 'navigated_out_of_scope':       navigatedOutOfScopeCount++;       navigatedAwayCount++; break;
        case 'navigated_to_unknown':         navigatedToUnknownCount++;        navigatedAwayCount++; break;
        // Legacy status — kept for backward compatibility with any stored results
        case 'navigated_away':               navigatedAwayCount++; break;
      }
      if (result.authDetected)                               authDetectedTriggerCount++;
      if (result.newNodes?.length > 0 || result.mutationCount > 0) changedCount++;
      console.log(`[phase1] trigger ${result.triggerId} → ${result.status} (${result.durationMs ?? '?'}ms) | ${result.summary}`);
    }

    const authSensitiveTriggerCount = allCandidates.filter((c) => c.authSensitiveHint).length;

    // Collect defense state before closing context (page.evaluate may fail if locked+navigated)
    const finalDefenseState = navDefenseApplied ? (await getDefenseState(basePage)) : null;
    if (finalDefenseState) {
      blockedNavigationCount += finalDefenseState.blocked;
    }
    await baseCtx.close();
    baseCtxClosed = true;

    const phase1Summary = {
      // ── Raw vs. labeled node counts ─────────────────────────────────────────
      rawNodeCount:                     allNodes.length,
      labelEligibleNodeCount:           labelEligibleNodes.length,
      finalLabeledNodeCount:            annotatedNodes.length,
      decorativeNodeDroppedCount:       labelFilterStats.droppedDecorative,
      duplicateLabelDroppedCount:       labelFilterStats.droppedDuplicate,
      lowQaValueDroppedCount:           labelFilterStats.droppedLowQaValue,
      repeatedItemDroppedCount:         labelFilterStats.droppedRepeated,
      labelMode:                        CONFIG.LABEL_FILTER.labelMode,
      // ── Legacy field (kept for backward compatibility) ────────────────────
      staticComponentCount:             allNodes.length,
      // ── Trigger exploration ───────────────────────────────────────────────
      triggerCandidateCount:            allCandidates.length,
      triggerExecutedCount:             executedCount,
      changedTriggerCount:              changedCount,
      // Navigation breakdown (replaces/extends legacy navigatedAwayCount)
      navigatedAwayCount,               // total triggers that caused any navigation
      navigatedToLoginSameHostCount,    // same-host login page discovered
      navigatedToLoginAuthHostCount,    // cross-host auth provider discovered
      navigatedToInScopePageCount,      // trigger led to normal in-scope page
      navigatedOutOfScopeCount,         // trigger led outside scope (not auth)
      navigatedToUnknownCount,          // insufficient evidence to classify
      // Auth detection summary
      authSensitiveTriggerCount,        // candidates tagged with authSensitiveHint
      authDetectedTriggerCount,         // triggers where auth was positively detected
      triggerMetrics,
      triggerPerformance:               triggerMetrics,
      // ── Async worker counts used for this page ────────────────────────────
      maxParallelPreflightChecks:       effectiveMaxPreflightChecks,
      // Initial render stabilization summary
      initialStabilization: {
        blockerCount:          stabResult.blockerCount,
        dismissedOverlayCount: stabResult.dismissedCount,
        hiddenOverlayCount:    stabResult.hiddenCount,
        pausedMediaCount:      stabResult.pausedMediaCount,
        stabilizationSucceeded: stabResult.stabilizationSucceeded,
        partiallyBlocked:      stabResult.partiallyBlocked,
      },
      postAuthEvaluateUnstable:       preferCdpSnapshotExtraction,
      postAuthEvaluateFailureCount:   postAuthDomProbeResult?.evaluateFailures ?? 0,
      postAuthEvaluateEarlyFallback:  postAuthDomProbeResult?.earlyFallback === true,
      evaluateDegradation,
      fallbackExtraction: {
        liteExtractionUsed,
        locatorFallbackExtractionUsed,
        cdpSnapshotExtractionUsed,
        cdpSnapshotPreferred: preferCdpSnapshotExtraction,
        extractedVia: nodeResult.extractedVia ?? null,
      },
    };

    console.log('[phase1] complete');


    // ── Auth-gated discovery collection (Phase 1 → Phase 3 bridge) ────────────
    // Classify trigger navigation results before Phase 3 URL extraction so we
    // can:
    //   (a) Feed navigated_to_in_scope_page URLs into Phase 3 URL candidate pool
    //   (b) Upsert auth-gated graph nodes/edges for login page discoveries
    //   (c) Exclude login-page URLs from the normal Phase 3 content pipeline
    const triggerNavCandidates = [];  // fed into Phase 3 URL pool
    const authGatedDiscoveries = [];  // preserved in report metadata

    for (const result of triggerResults) {
      if (!result.navigationDetected) continue;

      if (result.status === 'navigated_to_in_scope_page' && result.navigatedToUrl) {
        // Normal in-scope navigation: add the destination URL to Phase 3
        // as a trigger-navigation discovery so it gets pre-flighted and
        // considered for future exploration.
        const normalized = normalizeUrl(result.navigatedToUrl, finalUrl);
        if (normalized) {
          triggerNavCandidates.push({
            rawUrl:          result.navigatedToUrl,
            normalizedUrl:   normalized,
            originType:      'same-origin',
            discoverySource: 'trigger-navigation',
          });
        }
      } else if (
        result.status === 'navigated_to_login_same_host' ||
        result.status === 'navigated_to_login_auth_host'
      ) {
        // Auth-gated page discovered via trigger — record metadata but do NOT
        // feed into normal Phase 3 URL exploration.
        authGatedDiscoveries.push({
          triggerId:        result.triggerId,
          targetUrl:        result.navigatedToUrl,
          targetHost:       result.navigatedToHost,
          targetPath:       result.navigatedToPath,
          navigationStatus: result.status,
          authScore:        result.authScore,
          authConfidence:   result.authConfidence,
          authSignals:      result.authSignals,
          requiresAuth:     result.requiresAuth,
          note:             result.status === 'navigated_to_login_same_host'
            ? 'In-scope login page — not enqueued as content page'
            : 'External auth provider — not added to content graph',
        });
      }
    }

    const { node: inputNode, created: inputNodeCreated } = upsertNode(graph, {
      ...inputIdentity,
      representativeUrl: finalUrl,
      jobId,
    });
    console.log(`[graph] input node ${inputNodeCreated ? 'created' : 'reused'}  nodeId=${inputNode.nodeId}`);

    // Phase 2 (VLM) insertion point: between Phase 1 and Phase 3.
    console.log('[phase3] starting');

    // ── Step 1: URL extraction ─────────────────────────────────────────────────
    console.log('[phase3] extracting URL candidates …');
    const rawCandidates = extractUrls({ pageLinks, triggerResults, baseUrl: finalUrl });

    mergeAuthGatedDiscoveries(
      authGatedDiscoveries,
      collectStaticAuthDiscoveries(rawCandidates, rootHost),
    );
    authGatedDiscoveries.sort(compareAuthDiscoveryPriority);

    if (authGatedDiscoveries.length) {
      console.log(`[phase1] ${authGatedDiscoveries.length} auth-gated page(s) discovered via trigger/static navigation`);
    }

    // Add URLs discovered via trigger-driven in-scope navigation.
    // These are pages the trigger found by following a navigation link (not by
    // revealing hidden DOM nodes).  They are valid content candidates but are
    // excluded from normal static-link extraction because extractUrls() only
    // processes newNodes from successful triggers, not navigated_to_in_scope_page
    // results.
    rawCandidates.push(...triggerNavCandidates);

    console.log(`[phase3] ${rawCandidates.length} raw candidates (${triggerNavCandidates.length} from trigger navigation)`);

    // ── Step 2: Hostname + path-based filtering & dedup ────────────────────────
    console.log('[phase3] filtering URLs (exact hostname, path dedup) …');
    const filtered = filterUrls(rawCandidates, {
      baseUrl:                  finalUrl,
      maxDiscoveredUrlsPerPage: CONFIG.MAX_URLS,
    });
    console.log(`[phase3] ${filtered.length} after filter`);

    // ── Step 3: Graph-aware classification ────────────────────────────────────
    // Determine which candidates are truly new vs. already known/analyzed.
    // Only truly new candidates receive a live pre-flight check.
    console.log('[phase3] classifying against graph …');
    const classifiedCandidates = [];

    for (const candidate of filtered.slice(0, CONFIG.MAX_REACHABILITY_CHECKS)) {
      const identity = computePageIdentity(candidate.normalizedUrl);
      if (!identity) continue;

      let decision, skipReason, enqueueReason, needsPreflight;

      if (identity.dedupKey === inputIdentity.dedupKey) {
        // Same path as currently analyzed page
        decision       = 'skip_duplicate_path';
        skipReason     = `path ${identity.normalizedPath} is the same as the currently analyzed page`;
        needsPreflight = false;
      } else {
        const existingNode = findNode(graph, identity.dedupKey);
        if (existingNode?.analyzed) {
          decision       = 'skip_already_analyzed';
          skipReason     = `path ${identity.normalizedPath} was already fully analyzed on ${existingNode.analyzedAt}`;
          needsPreflight = false;
        } else if (existingNode) {
          decision       = 'skip_existing_known_page';
          skipReason     = `path ${identity.normalizedPath} is already known in the graph (not yet analyzed)`;
          needsPreflight = false;
        } else {
          decision       = null;  // determined by pre-flight
          skipReason     = null;
          needsPreflight = true;
        }
      }

      classifiedCandidates.push({
        ...candidate,
        hostname:       identity.hostname,
        normalizedPath: identity.normalizedPath,
        dedupKey:       identity.dedupKey,
        existingNode:   findNode(graph, identity.dedupKey),
        decision,
        skipReason,
        enqueueReason,
        needsPreflight,
        preflightResult: null,
        targetNode:      findNode(graph, identity.dedupKey),
      });
    }

    const newCount = classifiedCandidates.filter((c) => c.needsPreflight).length;
    const skipCount = classifiedCandidates.filter((c) => !c.needsPreflight).length;
    console.log(`[phase3] ${newCount} new (need preflight) | ${skipCount} graph-skipped`);

    // ── Step 4: Pre-flight only new candidates ─────────────────────────────────
    const authRules = await loadAuthRules();
    console.log(`[phase3] ${authRules.length} auth rule(s) loaded`);

    // ── Bounded concurrent preflight checks ────────────────────────────────
    // Independent HTTP checks — safe to parallelise; apiCtx is thread-safe.
    // Concurrency is bounded by effectiveMaxPreflightChecks (env or request override).
    const pfCandidates = classifiedCandidates.filter((c) => c.needsPreflight);
    const apiCtx = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    try {
      if (pfCandidates.length > 0) {
        let pfSlots   = Math.max(1, effectiveMaxPreflightChecks);
        const pfWaiters = [];
        const pfAcquire = () => {
          if (pfSlots > 0) { pfSlots--; return Promise.resolve(); }
          return new Promise((res) => pfWaiters.push(res));
        };
        const pfRelease = () => {
          if (pfWaiters.length > 0) pfWaiters.shift()();
          else pfSlots++;
        };

        await Promise.all(pfCandidates.map(async (candidate, pfIdx) => {
          await pfAcquire();
          try {
            console.log(`[phase3] preflight ${pfIdx + 1}/${pfCandidates.length} — ${candidate.normalizedUrl}`);

            let pf = await checkReachability(candidate.normalizedUrl, apiCtx);

            if (pf.reachableClass === 'auth_required') {
              const rule = matchAuthRule(candidate.normalizedUrl, authRules);
              if (rule) {
                console.log(`[phase3] → auth rule "${rule.ruleId}" matched, retrying …`);
                const retry = await retryWithStorageState(candidate.normalizedUrl, rule, browser);
                pf = { ...pf, ...retry, matchedRuleId: rule.ruleId, storageStatePath: rule.storageStatePath, recheckedWithAuth: true };
              } else {
                pf = { ...pf, reachableClass: 'user_input_required', reason: 'Auth required but no matching rule', matchedRuleId: null, storageStatePath: null, recheckedWithAuth: false };
              }
            } else {
              pf = { ...pf, matchedRuleId: null, storageStatePath: null, recheckedWithAuth: false };
            }

            candidate.preflightResult = pf;

            switch (pf.reachableClass) {
              case 'reachable_now':
              case 'redirect_but_reachable':
                candidate.decision      = 'enqueue_now';
                candidate.enqueueReason = 'same host and new unique path, eligible for future exploration';
                break;
              case 'reachable_with_auth':
                candidate.decision      = 'enqueue_now';
                candidate.enqueueReason = 'accessible with stored auth credentials, eligible for future exploration';
                break;
              case 'auth_required':
              case 'user_input_required':
                candidate.decision   = 'hold_auth_required';
                candidate.skipReason = `held because pre-flight indicates authentication required: ${pf.reason || 'no rule matched'}`;
                break;
              default:
                candidate.decision   = 'hold_unreachable';
                candidate.skipReason = `held because pre-flight failed: ${pf.reason || 'unknown error'}`;
            }

            console.log(`[phase3] → ${candidate.decision}`);
          } finally {
            pfRelease();
          }
        }));
      }
    } finally {
      await apiCtx.dispose();
    }

    // ── Step 5: Upsert candidate nodes and edges in graph ─────────────────────
    let graphNodeCreatedCount = 0, graphNodeReusedCount = 0;
    let graphEdgeCreatedCount = 0, graphEdgeReusedCount = 0;

    for (const candidate of classifiedCandidates) {
      const { node: targetNode, created: nodeCreated } = upsertNode(graph, {
        hostname:           candidate.hostname,
        normalizedPath:     candidate.normalizedPath,
        dedupKey:           candidate.dedupKey,
        representativeUrl:  candidate.normalizedUrl,
        jobId,
      });
      if (candidate.preflightResult) {
        updateNodeReachability(graph, candidate.dedupKey, candidate.preflightResult.reachableClass);
      }
      candidate.targetNode = targetNode;
      nodeCreated ? graphNodeCreatedCount++ : graphNodeReusedCount++;

      // Do not create self-loop edges for the current page
      if (candidate.decision !== 'skip_duplicate_path') {
        const { created: edgeCreated } = upsertEdge(graph, {
          fromNodeId:        inputNode.nodeId,
          toNodeId:          targetNode.nodeId,
          jobId,
          discoverySource:   candidate.discoverySource,
          triggerId:         null,
          representativeUrl: candidate.normalizedUrl,
          edgeType:          candidate.discoverySource === 'trigger-navigation'
            ? 'navigation_trigger'
            : 'normal_discovery',
        });
        edgeCreated ? graphEdgeCreatedCount++ : graphEdgeReusedCount++;
      }
    }

    // ── Step 5b: Upsert auth-gated discoveries in graph ───────────────────────
    // For same-host login pages: create a graph node marked authGated=true and
    // an edge with edgeType='auth_gate'.  These nodes are NOT enqueued for
    // content exploration.
    //
    // For cross-host auth providers (navigated_to_login_auth_host): create a
    // node for the external auth hostname so the graph records the auth
    // dependency.  Cross-host nodes are never in-scope for content analysis.
    let authGatedNodeCreatedCount = 0;
    let authGatedEdgeCreatedCount = 0;

    for (const discovery of authGatedDiscoveries) {
      const identity = computePageIdentity(discovery.targetUrl);
      if (!identity) continue;

      const { node: authNode, created: nodeCreated } = upsertNode(graph, {
        hostname:          identity.hostname,
        normalizedPath:    identity.normalizedPath,
        dedupKey:          identity.dedupKey,
        representativeUrl: discovery.targetUrl,
        jobId,
        authGated:         true,
      });
      if (nodeCreated) authGatedNodeCreatedCount++;

      const { created: edgeCreated } = upsertEdge(graph, {
        fromNodeId:        inputNode.nodeId,
        toNodeId:          authNode.nodeId,
        jobId,
        discoverySource:   discovery.discoverySource ?? 'trigger-navigation',
        triggerId:         discovery.triggerId,
        representativeUrl: discovery.targetUrl,
        edgeType:          'auth_gate',
        requiresAuth:      discovery.requiresAuth,
        authDetected:      true,
        authScore:         discovery.authScore,
        navigationStatus:  discovery.navigationStatus,
      });
      if (edgeCreated) authGatedEdgeCreatedCount++;
    }

    if (authGatedNodeCreatedCount > 0 || authGatedEdgeCreatedCount > 0) {
      console.log(`[graph] auth-gated: ${authGatedNodeCreatedCount} node(s) + ${authGatedEdgeCreatedCount} edge(s) created`);
    }

    // ── Step 6: Build queue artifact ──────────────────────────────────────────
    console.log('[phase3] building next-queue.json …');
    const queueItems = buildQueue({
      candidates:        classifiedCandidates,
      sourceNodeId:      inputNode.nodeId,
      jobId,
      discoveredFromUrl: finalUrl,
    });
    // next-queue.json: written only in debug mode (compact mode has nextCandidates in final-report)
    if (CONFIG.OUTPUT_MODE !== 'compact') {
      await writeJson(path.join(outDir, 'next-queue.json'), queueItems);
    }

    const queueReadyCount = queueItems.filter((i) => i.enqueueDecision === 'enqueue_now').length;
    const holdCount       = queueItems.filter((i) => i.enqueueDecision.startsWith('hold_')).length;
    const skippedCount    = queueItems.filter((i) => i.enqueueDecision.startsWith('skip_')).length;

    // URLs immediately available for BFS enqueue (pre-flighted, same scope, new path)
    const nextQueueUrls = queueItems
      .filter((i) => i.enqueueDecision === 'enqueue_now')
      .map((i) => i.targetUrl);

    // Auth-gated URLs discovered via trigger navigation (for crawl-level auth handling)
    const authGatedUrls = authGatedDiscoveries
      .map((d) => d.targetUrl)
      .filter(Boolean);

    console.log(`[phase3] ${queueReadyCount} enqueue_now | ${holdCount} held | ${skippedCount} skipped`);
    console.log('[phase3] complete');

    // Mark input node analyzed — use quality gate state so we never write 'success' on empty DOM
    const currentPageStatus = finalQuality.phase1QualityState;
    const graphStatusWritten = currentPageStatus;
    markNodeAnalyzed(graph, inputIdentity.dedupKey, currentPageStatus, {
      domNodeCount:                    finalQuality.rawNodeCount,
      linkCount:                       finalQuality.totalLinks,
      emptyResultCause:                finalQuality.emptyResultCause ?? null,
      degradedBecauseContextDestroyed: finalQuality.emptyResultCause === 'empty_due_to_context_destruction',
    });
    console.log(`[graph] marked analyzed — status=${currentPageStatus} nodes=${finalQuality.rawNodeCount} links=${finalQuality.totalLinks}`);

    // per-page graph snapshot: skip in compact mode (crawl-level graph-snapshot is sufficient)
    if (CONFIG.OUTPUT_MODE !== 'compact') {
      await saveSnapshot(outDir, graph);
      console.log(`[graph] saved  nodes=${Object.keys(graph.nodes).length}  edges=${Object.keys(graph.edges).length}`);
    }

    const finishedAt = new Date().toISOString();
    const jobDirName = path.basename(outDir);

    const finalReport = {
      jobId,
      startedAt,
      finishedAt,
      currentPageStatus,

      // ── Input URLs and scope validation ───────────────────────────────────
      input:  { originalUrl, requestUrl },
      scope: {
        rootHost,
        requestHost,
        requestAllowed:       true,
        scopeException,
        finalRenderedHost,
        finalRenderedAllowed: finalRenderedAllowedByScope,
        stopReason:           null,
      },

      // ── Input page identity and graph placement ────────────────────────────
      inputPage: {
        requestUrl,
        finalUrl,
        hostname:         inputIdentity.hostname,
        normalizedPath:   inputIdentity.normalizedPath,
        displayPath:      inputIdentity.displayPath ?? inputIdentity.normalizedPath,
        dedupKey:         inputIdentity.dedupKey,
        nodeId:           inputNode.nodeId,
        graphNodeCreated: inputNodeCreated,
      },

      // SPA post-auth stability + quality report
      spaStability: {
        // Whether this page was opened with an authenticated storageState
        authContextUsed:                 postAuthMode,
        storageStateApplied:             postAuthMode,
        // Whether the addInitScript navigation defense was installed
        navigationDefenseEnabled:        navDefenseEnabled,
        // Whether the defense was successfully locked before DOM extraction
        navigationDefenseLocked:         navDefenseApplied,
        // Number of navigation attempts suppressed by the JS-level defense
        // (pushState, location.assign, etc.) after the lock was activated
        blockedNavigationCountJsLevel:   finalDefenseState?.blocked ?? 0,
        // Number of navigation attempts suppressed by the network-level route()
        blockedNavigationCountNetwork:   blockedNavigationCount - (finalDefenseState?.blocked ?? 0),
        blockedNavigationTotal:          blockedNavigationCount,
        // Whether a second-pass re-entry to the settled URL was performed
        analysisRetriedAfterAuth:        analysisContextReused,
        // Whether post-auth URL stability check succeeded within time budget
        postAuthStabilizationSucceeded:  postAuthStabilizationResult?.stable ?? null,
        postAuthStabilizationWaitedMs:   postAuthStabilizationResult?.waitedMs ?? null,
        postAuthUrlChanges:              postAuthStabilizationResult?.urlChanges ?? null,
        postAuthStabilizationReason:     postAuthStabilizationResult?.reason ?? null,
        // The URL the page finally settled on before DOM analysis ran
        finalEffectiveAnalysisUrl,
        // Whether any page.evaluate() call fell back to empty due to context destruction
        degradedBecauseContextDestroyed: finalQuality.emptyResultCause === 'empty_due_to_context_destruction',
        degradedBecausePostAuthUnstable: postAuthMode && finalQuality.phase1QualityState === 'post_auth_unstable',
        evaluateDegradation,
        // Post-auth DOM readiness probe result
        postAuthDomProbe: postAuthDomProbeResult
          ? {
              ready:           postAuthDomProbeResult.ready,
              score:           postAuthDomProbeResult.score,
              waitedMs:        postAuthDomProbeResult.waitedMs,
              passedSignals:   postAuthDomProbeResult.passedSignals,
              failedSignals:   postAuthDomProbeResult.failedSignals,
              evaluateFailures:postAuthDomProbeResult.evaluateFailures,
              consecutiveEvaluateFailures: postAuthDomProbeResult.consecutiveEvaluateFailures ?? 0,
              preferCdpSnapshot: postAuthDomProbeResult.preferCdpSnapshot === true,
              earlyFallback:    postAuthDomProbeResult.earlyFallback === true,
              reason:          postAuthDomProbeResult.reason,
            }
          : null,
        // URL/time tracking — screenshot vs DOM extraction
        screenshotCapturedAtUrl,
        screenshotCapturedAtTime,
        staticNodesExtractedAtUrl,
        staticNodesExtractedAtTime,
        linksExtractedAtUrl,
        linksExtractedAtTime,
        screenshotDomUrlDrift: screenshotCapturedAtUrl && staticNodesExtractedAtUrl &&
          screenshotCapturedAtUrl !== staticNodesExtractedAtUrl
            ? `screenshot@${screenshotCapturedAtUrl} vs DOM@${staticNodesExtractedAtUrl}`
            : null,
        // Analysis retry tracking
        analysisRetryAttempted,
        analysisRetrySucceeded,
        analysisRetryImprovedNodeCount,
        // Lite-mode fallback tracking
        liteExtractionUsed,
        locatorFallbackExtractionUsed,
        cdpSnapshotExtractionUsed,
        cdpSnapshotPreferred: preferCdpSnapshotExtraction,
        // Quality gate fields
        phase1QualityState:       finalQuality.phase1QualityState,
        domExtractionSucceeded:   finalQuality.domExtractionSucceeded,
        linksExtractionSucceeded: finalQuality.linksExtractionSucceeded,
        emptyResultCause:         finalQuality.emptyResultCause,
        // Graph status fields
        graphStatusWritten,
        graphStatusShouldBe:      finalQuality.phase1QualityState,
        // Human-readable quality note explaining what happened
        analysisQualityNote:             analysisQualityNote ??
          (postAuthMode
            ? 'login succeeded; analysis ran in a fresh authenticated context with navigation defense'
            : null),
        humanReadableNotes: buildHumanReadableNotes({
          phase1QualityState:    finalQuality.phase1QualityState,
          screenshotExists,
          analysisRetryAttempted,
          analysisRetrySucceeded,
          emptyResultCause:      finalQuality.emptyResultCause,
          postAuthMode,
        }),
      },

      // ── Phase 1 artifacts (VLM-ready outputs preserved) ────────────────────
      phase1: {
        page: pageMeta,
        screenshots: {
          baseline:          toRelPath('outputs', jobDirName, 'baseline.png'),
          baselineAnnotated: toRelPath('outputs', jobDirName, 'baseline-annotated.png'),
        },
        staticComponents: allNodes.map((n) => ({
          nodeId: n.nodeId, tagName: n.tagName, text: n.text,
          role: n.role, selectorHint: n.selectorHint, bbox: n.bbox, group: n.group,
        })),
        triggerCandidates: allCandidates.map((c) => ({
          triggerId: c.triggerId, action: c.action, text: c.target?.text ?? null,
          role: c.target?.role ?? null, selectorHint: c.target?.selectorHint ?? null, bbox: c.target?.bbox ?? null,
          priority: c.priorityScore ?? null, reason: c.reason ?? null,
          probeMode: c.probeMode ?? null,
          authSensitiveHint: c.authSensitiveHint ?? false,
        })),
        triggerResults,
        authGatedDiscoveries,
        summary: phase1Summary,
      },

      // ── Initial render stabilization ───────────────────────────────────────
      // Detail of the stabilization run that preceded Phase 1 baseline capture.
      // Full artifact: outputs/{jobId}/initial-stabilization.json
      initialStabilization: {
        enabled:               stabResult.enabled,
        blockerCount:          stabResult.blockerCount,
        blockingElements:      stabResult.blockingElements,
        actions:               stabResult.actions,
        dismissedOverlayCount: stabResult.dismissedCount,
        hiddenOverlayCount:    stabResult.hiddenCount,
        pausedMediaCount:      stabResult.pausedMediaCount,
        stabilizationSucceeded: stabResult.stabilizationSucceeded,
        partiallyBlocked:      stabResult.partiallyBlocked,
        warnings:              stabResult.warnings,
        artifactFile:          toRelPath('outputs', jobDirName, 'initial-stabilization.json'),
      },

      // Render readiness — Full artifact: outputs/{jobId}/render-readiness.json
      renderReadiness: {
        degradedMode:    readinessResult.degradedMode,
        readinessScore:  readinessResult.readinessScore,
        passedSignals:   readinessResult.passedSignals,
        totalSignals:    readinessResult.totalSignals,
        message:         readinessResult.message ?? null,
        artifactFile:    toRelPath('outputs', jobDirName, 'render-readiness.json'),
      },

      // Frame summary — Full artifact: outputs/{jobId}/frame-summary.json
      frameSummary: {
        totalFrameCount:    frameSummary.totalFrameCount,
        sameOriginCount:    frameSummary.sameOriginCount,
        crossOriginCount:   frameSummary.crossOriginCount,
        largeFrameCount:    frameSummary.frames?.filter((f) => f.vpCoverage >= 0.3).length ?? 0,
        artifactFile:       toRelPath('outputs', jobDirName, 'frame-summary.json'),
      },

      // ── Graph update summary ───────────────────────────────────────────────
      graphUpdate: {
        inputNodeCreated:        inputNodeCreated,
        inputNodeReused:         !inputNodeCreated,
        candidateNodeCreated:    graphNodeCreatedCount,
        candidateNodeReused:     graphNodeReusedCount,
        graphEdgeCreatedCount,
        graphEdgeReusedCount,        authGatedNodeCreatedCount,
        authGatedEdgeCreatedCount,        totalGraphNodes:         Object.keys(graph.nodes).length,
        totalGraphEdges:         Object.keys(graph.edges).length,
      },

      // ── Candidate URL summary ──────────────────────────────────────────────
      candidateSummary: {
        discoveredCandidateCount:  rawCandidates.length,
        allowedCandidateCount:     filtered.length,
        uniquePathCandidateCount:  classifiedCandidates.length,
        preflightCheckedCount:     newCount,
        queueReadyCount,
        skippedCandidateCount:     skippedCount,
        heldCandidateCount:        holdCount,
      },

      // ── Queue artifact summary ─────────────────────────────────────────────
      queueSummary: {
        queueFile:      `outputs/${jobDirName}/next-queue.json`,
        queueReadyCount,
        holdCount,
        skippedCount,
        note:           'Queue is a local artifact only. This toy project does not recursively consume it.',
      },

      // ── Phase 3 detail (all candidates with decisions) ────────────────────
      // Phase 2 section will be inserted here once VLM integration is added.
      phase3: {
        discoveredUrlCount:   rawCandidates.length,
        filteredUrlCount:     filtered.length,
        preflightCheckedCount: newCount,
        queueReadyCount,
        holdCount,
        urls: queueItems,
      },
    };

    // Write the report — compact (default) gives a lean QA-oriented model;
    // debug mode writes the full extraction detail for diagnosis.
    const reportToWrite = CONFIG.OUTPUT_MODE === 'compact'
      ? buildCompactReport({
          jobId,
          startedAt,
          finishedAt,
          currentPageStatus,
          outputMode: CONFIG.OUTPUT_MODE,
          originalUrl,
          requestUrl,
          finalUrl,
          rootHost,
          requestHost,
          scopeException,
          finalRenderedHost,
          finalRenderedAllowed: finalRenderedAllowedByScope,
          pageMeta,
          inputIdentity,
          inputNode,
          inputNodeCreated,
          allNodes,
          allCandidates,
          triggerResults,
          authGatedDiscoveries,
          phase1Summary,
          finalQuality,
          analysisQualityNote,
          evaluateDegradation,
          screenshotCapturedAtUrl,
          staticNodesExtractedAtUrl,
          postAuthMode,
          analysisRetryAttempted,
          analysisRetrySucceeded,
          liteExtractionUsed,
          locatorFallbackExtractionUsed,
          cdpSnapshotExtractionUsed,
          stabResult,
          introOverlay,
          queueItems,
          queueReadyCount,
          holdCount,
          skippedCount,
          graphNodeCreatedCount,
          graphEdgeCreatedCount,
          jobDirName,
          toRelPath,
        })
      : finalReport;

    await writeJson(path.join(outDir, 'final-report.json'), reportToWrite);

    // ── M2: AI analysis-summary 산출물 분리 ─────────────────────────────
    // compact final-report 보다 한 단계 더 줄인 summary 를 별도 파일로 작성한다.
    // AI 시나리오 생성기는 final-report 전체 대신 이 summary 만 읽도록 권장.
    let analysisSummary = null;
    if (CONFIG.OUTPUT_MODE === 'compact') {
      try {
        analysisSummary = buildAnalysisSummary(reportToWrite);
        await writeJson(path.join(outDir, 'analysis-summary.json'), analysisSummary);
      } catch (e) {
        console.warn(`[runAnalysis] analysis-summary 생성 실패: ${e.message}`);
      }
    }

    try {
      const analysisRaw = buildAnalysisRawV2(reportToWrite);
      const analysisDsl = buildAnalysisDslV1(reportToWrite, {
        analysisRaw,
        analysisSummaryRef: analysisSummary ? 'analysis-summary.json' : undefined,
      });
      await writeJson(path.join(outDir, 'analysis-raw-v2.json'), analysisRaw);
      await writeJson(path.join(outDir, 'analysis-dsl.json'), analysisDsl);
      await fs.writeFile(path.join(outDir, 'analysis-dsl.yaml'), toYaml(analysisDsl), 'utf8');
    } catch (e) {
      console.warn(`[runAnalysis] analysis raw/dsl 생성 실패: ${e.message}`);
    }

    console.log(`[runAnalysis] done → ${outDir}  outputMode=${CONFIG.OUTPUT_MODE}`);

    return {
      outputPath:        outDir,
      finalReport:       reportToWrite,
      currentPageStatus,   // analyzed_new_page | context_destroyed_mid_analysis | auth_succeeded_but_post_auth_unstable
      originalUrl,
      requestUrl,
      rootHost,
      requestHost,
      reason:            scopeException === 'auth_domain'
        ? 'request URL is a bounded auth-domain exception'
        : 'request URL is inside the original URL scope',
      // ── BFS crawl consumer helpers ────────────────────────────────────────
      // nextQueueUrls: URLs ready to be enqueued immediately (enqueue_now decision)
      // authGatedUrls: login-page URLs discovered via trigger navigation
      // inputPage:     graph identity of the page that was just analyzed
      nextQueueUrls,
      authGatedUrls,
      inputPage: {
        requestUrl,
        finalUrl,
        nodeId:           inputNode.nodeId,
        dedupKey:         inputIdentity.dedupKey,
        // displayPath: human-readable decoded path, safe for graph labels and UI.
        // Never use internalPageId or artifactSafeName as a display label.
        normalizedPath:   inputIdentity.normalizedPath,
        displayPath:      inputIdentity.displayPath ?? inputIdentity.normalizedPath,
        graphNodeCreated: inputNodeCreated,
      },
      summary: {
        phase1: phase1Summary,
        phase3: {
          discoveredUrlCount: rawCandidates.length,
          filteredUrlCount:   filtered.length,
          queueReadyCount,
          holdCount,
        },
        graphUpdate: {
          inputNodeCreated:     inputNodeCreated,
          candidateNodeCreated: graphNodeCreatedCount,
          graphEdgeCreatedCount,
        },
      },
    };

  } finally {
    if (baseCtx && !baseCtxClosed) await baseCtx.close().catch(() => {});
    if (_ownsBrowser && browser) await browser.close().catch(() => {});
  }
}

// ── Private helpers ────────────────────────────────────────────────────────────

function buildManualVerificationReport({
  jobId,
  startedAt,
  originalUrl,
  requestUrl,
  rootHost,
  requestHost,
  finalUrl,
  allowAuthDomainAnalysis = false,
  readinessResult,
  automationChallenge,
  jobDirName,
}) {
  const hostname = (() => { try { return new URL(finalUrl).hostname; } catch { return requestHost; } })();
  const normalizedPath = (() => { try { return new URL(finalUrl).pathname || '/'; } catch { return '/'; } })();
  const authDomainAllowed = allowAuthDomainAnalysis && hostname !== rootHost && isAuthLikeUrl(finalUrl, rootHost);

  return {
    jobId,
    startedAt,
    finishedAt: new Date().toISOString(),
    currentPageStatus: 'manual_verification_required',
    status: 'manual_verification_required',
    input: { originalUrl, requestUrl },
    scope: {
      rootHost,
      requestHost,
      requestAllowed: true,
      finalRenderedHost: hostname,
      finalRenderedAllowed: hostname === rootHost || authDomainAllowed,
      scopeException: authDomainAllowed ? 'auth_domain' : null,
      stopReason: 'automation_challenge_detected',
    },
    page: {
      finalUrl,
      title: null,
      hostname,
      normalizedPath,
      status: 'manual_verification_required',
      screenshots: {
        baseline: toRelPath('outputs', jobDirName, 'challenge.png'),
      },
    },
    automationChallenge: {
      present: true,
      challengeTypes: automationChallenge.challengeTypes,
      evidence: automationChallenge.evidence,
      action: automationChallenge.action,
      note: 'Automation stopped intentionally. CAPTCHA and bot-check challenges require manual verification and are not solved or bypassed by AutoQA.',
      artifactFile: toRelPath('outputs', jobDirName, 'automation-challenge.json'),
    },
    renderReadiness: {
      degradedMode: readinessResult.degradedMode,
      readinessScore: readinessResult.readinessScore,
      message: readinessResult.message ?? null,
      warnings: readinessResult.warnings ?? [],
    },
    nodeSummary: { totalNodes: 0, sourcePageCount: 0 },
    elementSummary: { totalElements: 0, sourcePageCount: 0 },
    nodes: [],
    elements: [],
    phase1: null,
    phase3: null,
    graphUpdate: null,
    candidateSummary: null,
    queueSummary: null,
  };
}

const NAV_TRIGGER_ALLOW_RE = /로그인|이미\s*계정|회원가입|시작|무료로\s*시작|계속|다음|자세히|보기|열기|이동|마이페이지|대시보드|login|log\s*in|sign\s*in|sign\s*up|already\s+have|start|continue|next|details?|learn\s+more|view|open|dashboard|my\s*page/i;
const NAV_TRIGGER_BLOCK_RE = /로그아웃|삭제|탈퇴|결제|구매|주문|취소|저장|생성|제출|보내기|logout|log\s*out|delete|remove|withdraw|pay|payment|purchase|buy|order|cancel|save|create|submit|send/i;
const AUTH_URL_PATH_RE = /(?:^|\/)[^/?#]*(login|signin|sign-in|sign_in|auth|oauth|sso|account\/login|session\/new|users\/sign_in)(?:[./_-]|\/|$)/i;
const AUTH_URL_HOST_RE = /^(accounts|login|auth|sso|id|nid|passport)\./i;
const SAFE_DISCOVERY_CATEGORIES = new Set(['nav', 'link', 'tab', 'dropdown', 'modal', 'pagination']);

// Tags that are purely decorative / inline and should never be treated as
// stand-alone clickable-container navigation candidates.
const DECORATIVE_TAGS = new Set(['span', 'i', 'b', 'em', 'strong', 'svg', 'path', 'img', 'picture', 'p', 'a', 'button', 'input', 'select', 'textarea']);

function selectNavigationTriggerCandidates(nodes, maxCount) {
  const candidates = [];
  const seen = new Set();

  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    const rawText = node.text ?? node.accessibleName ?? node.label ?? '';
    const text = normalizeProbeText(rawText);

    const tag = String(node.tagName ?? '').toLowerCase();
    const role = String(node.role ?? '').toLowerCase();
    const category = String(node.functionalCategory ?? '').toLowerCase();
    const type = String(node.type ?? '').toLowerCase();
    const group = String(node.group ?? '').toLowerCase();

    // SPA clickable container: a non-link/non-button element with cursor-pointer
    // and no direct text (all content lives in child nodes). Common in React apps
    // that use navigate() instead of <a href>. These are handled via selectorHint
    // in resolveProbeLocator — one representative probe per unique CSS shape.
    const isClickableContainer =
      !text &&
      node.visibility?.interactiveVisible === true &&
      Array.isArray(node.classList) &&
      node.classList.includes('cursor-pointer') &&
      !DECORATIVE_TAGS.has(tag);

    if (!text && !isClickableContainer) continue;
    if (!isClickableContainer && text.length > 90) continue;
    if (NAV_TRIGGER_BLOCK_RE.test(text)) continue;

    const nativeInteractive = tag === 'button' || tag === 'a' || role === 'button' || role === 'link' || (tag === 'input' && /^(button|submit|reset)$/i.test(type));
    const interactive = nativeInteractive || category === 'button' || SAFE_DISCOVERY_CATEGORIES.has(category) || isClickableContainer;
    if (!interactive) continue;

    const hasHref = typeof node.href === 'string' && node.href.trim().length > 0;
    const authLikeHref = hasHref && isAuthLikeUrl(node.href, '');
    const primaryLoginTrigger = isPrimaryLoginTrigger(text, node.href);
    const secondaryAuthTrigger = isSecondaryAuthTrigger(text, node.href);
    if (category === 'login' && !authLikeHref && !primaryLoginTrigger && !NAV_TRIGGER_ALLOW_RE.test(text)) continue;

    const safeDiscoveryCategory = SAFE_DISCOVERY_CATEGORIES.has(category) && category !== 'link';
    const explicitSubmitWithoutHref = /^(button|input)$/i.test(tag) && type === 'submit' && !hasHref;
    if (explicitSubmitWithoutHref) continue;

    const looksNavigational = NAV_TRIGGER_ALLOW_RE.test(text) || category === 'nav' || category === 'login' || authLikeHref || (category === 'link' && hasHref) || isClickableContainer;
    if (!looksNavigational && !safeDiscoveryCategory) continue;

    // Dedupe by normalized text + href path (or selectorHint for containers).
    // All identically-styled cursor-pointer containers share the same selectorHint
    // so only one representative probe is issued per visual shape.
    const hrefPath = hasHref ? (() => { try { return new URL(node.href, 'http://x').pathname; } catch { return node.href.trim(); } })() : '';
    const dedupeLabel = text || (node.selectorHint ?? tag);
    const key = `${tag}|${role}|${category}|${normalizeNavigationTriggerKey(dedupeLabel)}|${hrefPath}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const authSensitiveHint = primaryLoginTrigger || /로그인|이미\s*계정|login|log\s*in|sign\s*in|already\s+have/i.test(text) || (category === 'login' && authLikeHref);
    const discoveryBonus = safeDiscoveryCategory ? 30 : isClickableContainer ? 20 : 0;
    const hrefBonus = hasHref ? 15 : 0;
    const primaryAuthBonus = primaryLoginTrigger ? 180 : 0;
    const secondaryAuthPenalty = secondaryAuthTrigger ? 45 : 0;
    const footerPenalty = group === 'footer' ? 35 : 0;
    const score = primaryAuthBonus + (authSensitiveHint ? 100 : 0) + discoveryBonus + hrefBonus + (tag === 'button' || role === 'button' ? 20 : 0) + Math.min(20, (text || dedupeLabel).length) - secondaryAuthPenalty - footerPenalty;
    candidates.push({
      triggerId: `nav-probe-${candidates.length + 1}`,
      action: 'click',
      probeMode: isClickableContainer ? 'safe_discovery' : (safeDiscoveryCategory && !looksNavigational ? 'safe_discovery' : 'navigation_or_discovery'),
      authSensitiveHint,
      priorityScore: score,
      target: {
        nodeId: node.nodeId ?? node.id ?? null,
        tagName: tag || null,
        role: role || null,
        text: text || null,
        href: node.href ?? null,
        selectorHint: node.selectorHint ?? null,
        group: node.group ?? null,
        bbox: node.bbox ?? null,
        functionalCategory: node.functionalCategory ?? null,
      },
    });
  }

  return candidates
    .sort((a, b) => b.priorityScore - a.priorityScore)
    .slice(0, Math.max(0, Number(maxCount) || 0))
    .map((candidate, index) => ({ ...candidate, triggerId: `nav-probe-${index + 1}` }));
}

function normalizeNavigationTriggerKey(text) {
  const normalized = String(text ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[→←↗↘↙↖›»‹«]+/g, ' ')
    .replace(/[!！?？.,，。:：;；|·•ㆍ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const canonical = normalized
    .replace(/\b(get started|start now|start for free|try for free|try now)\b/g, 'start')
    .replace(/(무료로|지금|바로)\s*시작하기/g, '시작하기');

  return canonical
    .replace(/\b(for free|for now)\b/g, ' ')
    .replace(/\b(get|try|now|free)\b/g, ' ')
    .replace(/(무료로|지금|바로)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || normalized;
}

function isPrimaryLoginTrigger(text, href) {
  if (/^(로그인|로그인하기|log\s*in|login|sign\s*in|signin)$/i.test(String(text ?? '').trim())) return true;
  return isPrimaryLoginUrl(href);
}

function isSecondaryAuthTrigger(text, href) {
  const label = String(text ?? '').trim();
  if (/아이디\s*찾기|비밀번호\s*찾기|회원가입|가입|id\s*find|find\s*id|password|find\s*pw|register|sign\s*up|signup/i.test(label)) return true;
  return isSecondaryAuthUrl(href);
}

async function probeNavigationTriggers({
  browser,
  requestUrl,
  originalUrl,
  rootHost,
  candidates,
  storageStatePath,
  blockResources,
  timeoutMs,
  mode = 'fast',
  concurrency = 1,
}) {
  const started = Date.now();
  const workerCount = Math.min(
    Math.max(1, Number(concurrency) || 1),
    Math.max(1, candidates.length),
    4
  );
  const results = new Array(candidates.length);
  const perTriggerMs = new Array(candidates.length).fill(0);
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const index = nextIndex++;
      if (index >= candidates.length) return;

      const candidate = candidates[index];
      const t0 = Date.now();
      const result = await probeSingleNavigationTrigger({
        browser,
        requestUrl,
        originalUrl,
        rootHost,
        candidate,
        storageStatePath,
        blockResources,
        timeoutMs,
        mode,
      });
      perTriggerMs[index] = Date.now() - t0;
      results[index] = result;
      console.log(`[phase1] navigation probe ${candidate.triggerId} → ${result.status} | ${result.summary}`);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return {
    results,
    totalMs: Date.now() - started,
    workers: workerCount,
    perTriggerMs,
    contextCreateMs: results.reduce((sum, r) => sum + Number(r?.contextCreateMs ?? 0), 0),
    navigateMs: results.reduce((sum, r) => sum + Number(r?.navigateMs ?? 0), 0),
    skippedFastTimeoutCount: results.filter((r) => r?.fastTimeoutSkipped).length,
    bboxFallbackClickCount: results.filter((r) => r?.bboxFallbackClickUsed).length,
  };
}

async function probeSingleNavigationTrigger({
  browser,
  requestUrl,
  originalUrl,
  rootHost,
  candidate,
  storageStatePath,
  blockResources,
  timeoutMs,
  mode = 'fast',
}) {
  let ctx = null;
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  let contextCreateMs = 0;
  let navigateMs = 0;

  try {
    const contextStartedAt = Date.now();
    ctx = await createFreshContext(browser, {
      ...(storageStatePath ? { storageState: storageStatePath } : {}),
      blockResources,
    });
    const page = await ctx.newPage();
    contextCreateMs = Date.now() - contextStartedAt;

    const navigateStartedAt = Date.now();
    await navigateTo(
      page,
      requestUrl,
      mode === 'deep' ? undefined : { maxAttempts: 1, baseDelayMs: 300 }
    );
    navigateMs = Date.now() - navigateStartedAt;

    const beforeUrl = page.url();
    const resolved = await resolveProbeLocator(page, candidate, Math.min(5_000, timeoutMs));
    if (!resolved?.locator) {
      return buildProbeResult(candidate, {
        status: 'skipped',
        summary: 'target not found for navigation probe',
        startedAt,
        durationMs: Date.now() - t0,
        contextCreateMs,
        navigateMs,
      });
    }

    const beforeState = await captureProbeState(page);
    const clickStartedAt = Date.now();
    const clickResult = await clickProbeLocatorWithBackoff({
      page,
      locator: resolved.locator,
      candidate,
      timeoutMs,
      mode,
    });
    const postClickTimeoutMs = Math.max(300, timeoutMs - (Date.now() - clickStartedAt));
    await Promise.race([
      page.waitForURL((url) => stripUrlHash(url.href) !== stripUrlHash(beforeUrl), { timeout: postClickTimeoutMs }).catch(() => null),
      page.waitForTimeout(Math.min(1_000, postClickTimeoutMs)),
    ]);

    const afterUrl = page.url();
    if (afterUrl !== beforeUrl || mode === 'deep') {
      const settleWait = mode === 'deep'
        ? { networkIdleTimeoutMs: 2_000, stabilityTimeoutMs: 1_000 }
        : { networkIdleTimeoutMs: 1_000, stabilityTimeoutMs: 500 };
      await waitForPageSettled(page, settleWait).catch(() => {});
    }
    const afterState = await captureProbeState(page);
    const classification = classifyProbeNavigation({ beforeUrl, afterUrl, beforeState, afterState, candidate, originalUrl, rootHost });
    return buildProbeResult(candidate, {
      ...classification,
      startedAt,
      durationMs: Date.now() - t0,
      contextCreateMs,
      navigateMs,
      clickMs: Date.now() - clickStartedAt,
      clickMethod: clickResult.method,
      bboxFallbackClickUsed: clickResult.bboxFallbackClickUsed,
      locatorStrategy: resolved.strategy,
      matchedLocatorIndex: resolved.matchedIndex,
      matchedLocatorCount: resolved.matchCount,
    });
  } catch (err) {
    return buildProbeResult(candidate, {
      status: 'skipped',
      summary: `navigation probe failed: ${err.message}`,
      startedAt,
      durationMs: Date.now() - t0,
      contextCreateMs,
      navigateMs,
      fastTimeoutSkipped: err.fastTimeoutSkipped === true,
      bboxFallbackClickUsed: err.bboxFallbackClickUsed === true,
    });
  } finally {
    if (ctx) await ctx.close().catch(() => {});
  }
}

async function clickProbeLocatorWithBackoff({ page, locator, candidate, timeoutMs, mode = 'fast' }) {
  const effectiveMode = parseNavTriggerMode(mode);
  const maxAttempts = effectiveMode === 'deep'
    ? Math.max(1, parseInt(process.env.NAV_TRIGGER_CLICK_MAX_ATTEMPTS || '4', 10))
    : 1;
  const baseTimeoutMs = Math.max(100, parseInt(
    process.env.NAV_TRIGGER_CLICK_BASE_TIMEOUT_MS || (effectiveMode === 'deep' ? '1000' : '700'),
    10
  ));
  const baseDelayMs = Math.max(100, parseInt(process.env.NAV_TRIGGER_CLICK_BASE_DELAY_MS || '300', 10));

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const clickTimeoutMs = Math.min(timeoutMs, baseTimeoutMs * 2 ** (attempt - 1));
    try {
      await locator.click({ timeout: clickTimeoutMs });
      if (attempt > 1) {
        console.log(`[phase1] navigation probe click succeeded after ${attempt} attempt(s)`);
      }
      return { method: 'locator', bboxFallbackClickUsed: false };
    } catch (err) {
      lastError = err;
      const reason = compactErrorMessage(err);

      if (effectiveMode !== 'deep') {
        const bboxFallback = await clickCandidateBboxCenter(page, candidate?.target?.bbox).catch((fallbackErr) => {
          lastError = fallbackErr;
          return false;
        });
        if (bboxFallback) {
          console.log(`[phase1] navigation probe click used bbox fallback after fast-timeout (${reason})`);
          return { method: 'bbox-center', bboxFallbackClickUsed: true };
        }

        const fastErr = new Error(`fast-timeout: ${reason}`);
        fastErr.fastTimeoutSkipped = true;
        console.log(`[phase1] navigation probe click skipped fast-timeout (${reason})`);
        throw fastErr;
      }

      if (attempt >= maxAttempts) break;

      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      console.log(`[phase1] navigation probe click attempt ${attempt}/${maxAttempts} failed (${reason}); retrying in ${delayMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError;
}

function compactErrorMessage(err) {
  return String(err?.message ?? err ?? 'unknown error').split('\n')[0];
}

async function resolveProbeLocator(page, candidate, timeoutMs = 3_000) {
  const text = candidate.target?.text;
  const selectorHint = candidate.target?.selectorHint;
  const targetBbox = candidate.target?.bbox;

  if (!text && !selectorHint) return null;

  if (text) {
    const textLiteral = cssTextLiteral(text);
    const locators = [
      page.getByRole('button', { name: text }).first(),
      page.getByRole('link', { name: text }).first(),
      page.locator(`button:has-text(${textLiteral})`).first(),
      page.locator(`[role="button"]:has-text(${textLiteral})`).first(),
      page.locator(`a:has-text(${textLiteral})`).first(),
      page.getByText(text, { exact: true }).first(),
    ];

    for (const locator of locators) {
      try {
        if ((await locator.count()) > 0 && await locator.isVisible()) {
          return { locator, strategy: 'text-visible', matchedIndex: 0, matchCount: 1 };
        }
      } catch (_) {}
    }

    try {
      return await Promise.any(locators.map(async (locator) => {
        await locator.waitFor({ state: 'visible', timeout: timeoutMs });
        return { locator, strategy: 'text-wait', matchedIndex: 0, matchCount: 1 };
      }));
    } catch (_) {}
  }

  // Fallback for cursor-pointer containers that have no accessible text.
  // Try the full selectorHint first, then degrade to tag.cursor-pointer.
  if (selectorHint) {
    const tag = candidate.target?.tagName ?? 'div';
    const fallbacks = [
      { locator: page.locator(selectorHint), strategy: 'selectorHint' },
      { locator: page.locator(`${tag}.cursor-pointer`), strategy: 'tag-cursor-pointer' },
      { locator: page.locator(`.cursor-pointer`), strategy: 'cursor-pointer' },
    ];
    for (const fallback of fallbacks) {
      const resolved = await selectProbeLocatorByBbox(page, fallback.locator, targetBbox, timeoutMs, fallback.strategy);
      if (resolved) return resolved;
    }
  }

  return null;
}

async function selectProbeLocatorByBbox(page, locator, targetBbox, timeoutMs, strategy) {
  let count = 0;
  try {
    count = await locator.count();
  } catch {
    return null;
  }
  if (count <= 0) return null;

  const cappedCount = Math.min(count, 20);
  let index = null;
  if (targetBbox && cappedCount > 1) {
    index = await findClosestLocatorIndexByBbox(page, locator, targetBbox, cappedCount, timeoutMs);
  }
  const candidateIndexes = [
    ...(index == null ? [] : [index]),
    0,
  ].filter((value, idx, arr) => value >= 0 && value < cappedCount && arr.indexOf(value) === idx);

  for (const candidateIndex of candidateIndexes) {
    const candidateLocator = locator.nth(candidateIndex);
    const visible = await candidateLocator.isVisible({ timeout: Math.min(300, timeoutMs) }).catch(() => false);
    if (visible) {
      return {
        locator: candidateLocator,
        strategy,
        matchedIndex: candidateIndex,
        matchCount: count,
      };
    }
  }

  return null;
}

async function findClosestLocatorIndexByBbox(page, locator, targetBbox, count, timeoutMs) {
  const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY })).catch(() => ({ x: 0, y: 0 }));
  const targetCenter = {
    x: Number(targetBbox.x) - Number(scroll.x) + Number(targetBbox.width) / 2,
    y: Number(targetBbox.y) - Number(scroll.y) + Number(targetBbox.height) / 2,
  };
  let best = null;

  for (let i = 0; i < count; i++) {
    const box = await locator.nth(i).boundingBox({ timeout: Math.min(200, timeoutMs) }).catch(() => null);
    if (!box || box.width <= 0 || box.height <= 0) continue;

    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    const distanceScore = (centerX - targetCenter.x) ** 2 + (centerY - targetCenter.y) ** 2;
    const sizeScore = Math.abs((box.width * box.height) - (Number(targetBbox.width) * Number(targetBbox.height))) * 0.01;
    const score = distanceScore + sizeScore;
    if (!best || score < best.score) best = { index: i, score };
  }

  return best?.index ?? null;
}

async function clickCandidateBboxCenter(page, bbox) {
  if (!bbox || Number(bbox.width) <= 0 || Number(bbox.height) <= 0) return false;

  await page.evaluate((target) => {
    const centerX = Number(target.x) + Number(target.width) / 2;
    const centerY = Number(target.y) + Number(target.height) / 2;
    window.scrollTo({
      left: Math.max(0, centerX - window.innerWidth / 2),
      top: Math.max(0, centerY - window.innerHeight / 2),
      behavior: 'auto',
    });
  }, bbox).catch(() => {});
  await page.waitForTimeout(50).catch(() => {});

  const point = await page.evaluate((target) => {
    const x = Number(target.x) - window.scrollX + Number(target.width) / 2;
    const y = Number(target.y) - window.scrollY + Number(target.height) / 2;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (window.innerWidth <= 2 || window.innerHeight <= 2) return null;
    return {
      x: Math.max(1, Math.min(window.innerWidth - 1, x)),
      y: Math.max(1, Math.min(window.innerHeight - 1, y)),
    };
  }, bbox).catch(() => null);

  if (!point) return false;
  await page.mouse.click(point.x, point.y);
  return true;
}

async function captureProbeState(page) {
  try {
    return await page.evaluate(() => {
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const style = window.getComputedStyle(el);
        if (!style || style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const text = document.body?.innerText || '';
      let hash = 0;
      for (let i = 0; i < Math.min(text.length, 4000); i++) {
        hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
      }
      const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"], .modal, .popup, .layer, .overlay')]
        .filter(isVisible);
      const expanded = [...document.querySelectorAll('[aria-expanded="true"], details[open], select:focus')]
        .filter(isVisible);
      const selectedTabs = [...document.querySelectorAll('[role="tab"][aria-selected="true"], .active, .selected, .on')]
        .filter(isVisible)
        .slice(0, 8)
        .map((el) => (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 80))
        .join('|');
      return {
        url: location.href,
        title: document.title || '',
        bodyTextLength: text.length,
        bodyTextHash: hash,
        dialogCount: dialogs.length,
        expandedCount: expanded.length,
        selectedTabSignature: selectedTabs,
      };
    });
  } catch {
    return null;
  }
}

function classifyProbeNavigation({ beforeUrl, afterUrl, beforeState, afterState, candidate, originalUrl, rootHost }) {
  if (beforeUrl === afterUrl) {
    return classifySamePageProbeOutcome({ beforeState, afterState, candidate });
  }

  let parsed;
  try { parsed = new URL(afterUrl); } catch {
    return {
      status: 'navigated_to_unknown',
      navigationDetected: true,
      navigatedToUrl: afterUrl,
      outcomeType: 'unknown_navigation',
      urlChangeKind: 'unknown_url_change',
      routeChanged: true,
      summary: `navigation detected but destination URL could not be parsed: ${afterUrl}`,
    };
  }

  const authLike = isAuthLikeUrl(afterUrl, rootHost);
  const sameHost = parsed.hostname === rootHost;
  const urlChangeKind = classifyUrlChangeKind(beforeUrl, afterUrl, rootHost);
  const routeChanged = sameHost && urlChangeKind !== 'unknown_url_change';
  if (sameHost && authLike) {
    return {
      status: 'navigated_to_login_same_host',
      navigationDetected: true,
      navigatedToUrl: afterUrl,
      navigatedToHost: parsed.hostname,
      navigatedToPath: parsed.pathname,
      outcomeType: 'auth_gate_navigation',
      urlChangeKind,
      routeChanged,
      authDetected: true,
      authScore: 5,
      authConfidence: 'high',
      authSignals: ['auth_like_url'],
      requiresAuth: true,
      summary: `trigger navigated to same-host auth page: ${parsed.pathname}`,
    };
  }
  if (!sameHost && authLike) {
    return {
      status: 'navigated_to_login_auth_host',
      navigationDetected: true,
      navigatedToUrl: afterUrl,
      navigatedToHost: parsed.hostname,
      navigatedToPath: parsed.pathname,
      outcomeType: 'auth_gate_navigation',
      urlChangeKind,
      routeChanged: false,
      authDetected: true,
      authScore: 5,
      authConfidence: 'high',
      authSignals: ['auth_like_url'],
      requiresAuth: true,
      summary: `trigger navigated to auth host: ${parsed.hostname}`,
    };
  }
  if (sameHost) {
    return {
      status: 'navigated_to_in_scope_page',
      navigationDetected: true,
      navigatedToUrl: afterUrl,
      navigatedToHost: parsed.hostname,
      navigatedToPath: parsed.pathname,
      outcomeType: urlChangeKind === 'hash_route_change' ? 'spa_route_change' : 'route_navigation',
      urlChangeKind,
      routeChanged,
      summary: `trigger navigated to in-scope page: ${parsed.pathname || '/'}`,
    };
  }

  return {
    status: 'navigated_out_of_scope',
    navigationDetected: true,
    navigatedToUrl: afterUrl,
    navigatedToHost: parsed.hostname,
    navigatedToPath: parsed.pathname,
    outcomeType: 'external_navigation',
    urlChangeKind,
    routeChanged: false,
    summary: `trigger navigated out of scope: ${parsed.hostname}`,
  };
}

function classifySamePageProbeOutcome({ beforeState, afterState, candidate }) {
  const before = beforeState ?? {};
  const after = afterState ?? {};
  const category = String(candidate?.target?.functionalCategory ?? '').toLowerCase();
  const modalOpened = Number(after.dialogCount ?? 0) > Number(before.dialogCount ?? 0);
  const expandedCountIncreased = Number(after.expandedCount ?? 0) > Number(before.expandedCount ?? 0);
  const tabChanged = !!after.selectedTabSignature && after.selectedTabSignature !== before.selectedTabSignature && category === 'tab';
  const textChanged = after.bodyTextHash != null && before.bodyTextHash != null && after.bodyTextHash !== before.bodyTextHash;
  const lengthChanged = Math.abs(Number(after.bodyTextLength ?? 0) - Number(before.bodyTextLength ?? 0)) > 20;
  const domChanged = modalOpened || expandedCountIncreased || tabChanged || textChanged || lengthChanged;
  const dropdownOpened = expandedCountIncreased && category === 'dropdown';

  let outcomeType = 'no_observable_change';
  let summary = 'click completed without observable URL or DOM change';
  if (modalOpened) {
    outcomeType = 'modal_opened';
    summary = 'click opened a modal/dialog-like surface';
  } else if (dropdownOpened) {
    outcomeType = 'dropdown_opened';
    summary = 'click opened or expanded a dropdown/disclosure';
  } else if (tabChanged) {
    outcomeType = 'tab_content_changed';
    summary = 'click changed the active tab/content state';
  } else if (domChanged) {
    outcomeType = 'same_page_content_changed';
    summary = 'click changed visible same-page content without URL navigation';
  }

  return {
    status: 'success',
    navigationDetected: false,
    outcomeType,
    urlChangeKind: 'none',
    routeChanged: false,
    domChanged,
    modalOpened,
    dropdownOpened,
    tabChanged,
    summary,
  };
}

function classifyUrlChangeKind(beforeUrl, afterUrl, rootHost) {
  try {
    const before = new URL(beforeUrl);
    const after = new URL(afterUrl);
    if (after.hostname !== rootHost) return 'external_url_change';
    if (before.pathname !== after.pathname || before.search !== after.search) return 'path_or_query_route_change';
    if (before.hash !== after.hash) return 'hash_route_change';
    return 'url_changed';
  } catch {
    return 'unknown_url_change';
  }
}

function collectStaticAuthDiscoveries(rawCandidates, rootHost) {
  const discoveries = [];
  const seen = new Set();
  for (const candidate of rawCandidates || []) {
    const url = candidate?.normalizedUrl;
    if (!url || !isAuthEntryUrl(url, rootHost)) continue;
    if (!['static-link', 'form-action'].includes(candidate.discoverySource)) continue;
    const key = authDiscoveryKey(url);
    if (seen.has(key)) continue;
    seen.add(key);

    let parsed = null;
    try { parsed = new URL(url); } catch {}
    discoveries.push({
      triggerId:        null,
      discoverySource:  candidate.discoverySource,
      targetUrl:        url,
      targetHost:       parsed?.hostname ?? null,
      targetPath:       parsed?.pathname ?? null,
      navigationStatus: parsed?.hostname === rootHost ? 'static_login_same_host' : 'static_login_auth_host',
      authScore:        authDiscoveryScore(url),
      authConfidence:   isPrimaryLoginUrl(url) ? 'high' : 'medium',
      authSignals:      ['auth_like_static_url'],
      requiresAuth:     true,
      note:             'Auth/login URL discovered from static page links',
    });
  }
  return discoveries.sort(compareAuthDiscoveryPriority);
}

function mergeAuthGatedDiscoveries(target, additions) {
  const seen = new Set(target.map((item) => authDiscoveryKey(item.targetUrl)));
  for (const item of additions || []) {
    const key = authDiscoveryKey(item.targetUrl);
    if (seen.has(key)) continue;
    seen.add(key);
    target.push(item);
  }
}

function compareAuthDiscoveryPriority(a, b) {
  return authDiscoveryScore(b?.targetUrl) - authDiscoveryScore(a?.targetUrl);
}

function authDiscoveryKey(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return String(url ?? '');
  }
}

function authDiscoveryScore(url) {
  if (!url) return 0;
  let score = 50;
  if (isPrimaryLoginUrl(url)) score += 100;
  if (isSecondaryAuthUrl(url)) score -= 40;
  return score;
}

function isPrimaryLoginUrl(url) {
  try {
    const parsed = new URL(url);
    const target = `${parsed.hostname}${parsed.pathname}${parsed.search}`.toLowerCase();
    return /nidlogin\.login|\/login(?:[./_-]|$)|signin|sign-in|sign_in|mode=form/.test(target);
  } catch {
    return false;
  }
}

function isAuthEntryUrl(url, rootHost = '') {
  if (!isAuthLikeUrl(url, rootHost) || isSecondaryAuthUrl(url)) return false;
  if (isPrimaryLoginUrl(url)) return true;
  try {
    const parsed = new URL(url);
    const target = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
    return /accounts?\.|login\.|auth\.|sso\.|\/(auth|oauth|sso)(?:[./_-]|$)/.test(target);
  } catch {
    return false;
  }
}

function isSecondaryAuthUrl(url) {
  try {
    const parsed = new URL(url);
    const target = `${parsed.pathname}${parsed.search}`.toLowerCase();
    return /find-|find_|inquiry|secret-id|register|signup|sign-up|join/.test(target);
  } catch {
    return false;
  }
}

function buildProbeResult(candidate, data) {
  return {
    triggerId: candidate.triggerId,
    action: candidate.action,
    probeMode: candidate.probeMode,
    target: candidate.target,
    status: data.status,
    navigationDetected: data.navigationDetected ?? false,
    outcomeType: data.outcomeType ?? null,
    urlChangeKind: data.urlChangeKind ?? null,
    routeChanged: data.routeChanged ?? false,
    domChanged: data.domChanged ?? false,
    modalOpened: data.modalOpened ?? false,
    dropdownOpened: data.dropdownOpened ?? false,
    tabChanged: data.tabChanged ?? false,
    navigatedToUrl: data.navigatedToUrl ?? null,
    navigatedToHost: data.navigatedToHost ?? null,
    navigatedToPath: data.navigatedToPath ?? null,
    authDetected: data.authDetected ?? false,
    authScore: data.authScore ?? null,
    authConfidence: data.authConfidence ?? null,
    authSignals: data.authSignals ?? [],
    requiresAuth: data.requiresAuth ?? false,
    newNodes: [],
    deltaLabelNodes: [],
    mutationCount: 0,
    summary: data.summary,
    startedAt: data.startedAt,
    durationMs: data.durationMs,
    contextCreateMs: data.contextCreateMs ?? 0,
    navigateMs: data.navigateMs ?? 0,
    clickMs: data.clickMs ?? 0,
    clickMethod: data.clickMethod ?? null,
    locatorStrategy: data.locatorStrategy ?? null,
    matchedLocatorIndex: data.matchedLocatorIndex ?? null,
    matchedLocatorCount: data.matchedLocatorCount ?? null,
    fastTimeoutSkipped: data.fastTimeoutSkipped ?? false,
    bboxFallbackClickUsed: data.bboxFallbackClickUsed ?? false,
  };
}

function isAuthLikeUrl(url, rootHost) {
  try {
    const parsed = new URL(url);
    return AUTH_URL_PATH_RE.test(parsed.pathname) || (parsed.hostname !== rootHost && AUTH_URL_HOST_RE.test(parsed.hostname));
  } catch {
    return false;
  }
}

function normalizeProbeText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function cssTextLiteral(text) {
  return `"${String(text).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function stripUrlHash(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return url;
  }
}

async function writeJson(filePath, data) {
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
}
