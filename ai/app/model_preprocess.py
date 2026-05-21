"""백엔드 입력(site-summary.json + analysis-summary.json) → 학습용 compact-input 형식 변환.

학습은 v3/scripts/v3_compact_inputs.py 출력(compact-input.json) 으로 진행됨:
  - site_summary: site/pageGroups/functionalPatterns/assertionVocabulary/scenarioClusters/executionNotes
                  화이트리스트 + 슬림
  - analysis_summary: pageBriefs[] 배열 (페이지 N개), 각 페이지는
                      {path, title, artifact, cands:[{n,c,p,i,e,t,u,h,a}, ...]}

백엔드는 학습 데이터와 동일 형식의 multi-page `analysis-summary.json` 을 SQS body 의
`bref_s3_url` 필드로 전달 (필드 이름이 'bref' 일 뿐, 내용은 multi-page analysis).
페이지별 importance 정렬 + eligible 우선 + 페이지/후보 cap 모두 학습 시점과 동일.
"""
from __future__ import annotations

import logging
import re
from typing import Any

logger = logging.getLogger(__name__)


# ── site_summary 슬림 (v3_compact_inputs.compact_site_summary 와 동일) ───────
SITE_KEEP_TOP = {
    "summaryVersion", "site", "pageGroups", "functionalPatterns",
    "assertionVocabulary", "scenarioClusters", "executionNotes",
}
SITE_KEEP_SITE = {"name", "rootHost", "analyzedPageCount", "briefedPageCount"}
SITE_KEEP_PATTERN = {
    "patternId", "type", "subtype", "description",
    "representativePageGroups", "representativePaths",
    "scenarioHints", "assertionHints", "recommendedTestTypes",
    "scenarioPriority", "executionComplexity", "requiresAuth",
    "requiresDeferredInteraction", "directGenerationAllowed",
    "nextActionForGenerator",
}
EXEC_NOTES_KEEP = {
    "introOverlayPresent", "authSensitivePatterns",
    "deferredDynamicPatterns", "externalNavigationPatternCount",
    "lowConfidencePatterns",
}


def compact_site_summary(ss: dict) -> dict:
    """summary.json → 학습용 슬림 site_summary."""
    if not isinstance(ss, dict):
        return {}
    out: dict[str, Any] = {}
    for k in SITE_KEEP_TOP:
        if k not in ss:
            continue
        v = ss[k]
        if k == "site" and isinstance(v, dict):
            out[k] = {kk: vv for kk, vv in v.items() if kk in SITE_KEEP_SITE}
        elif k == "functionalPatterns" and isinstance(v, list):
            slim = []
            for p in v:
                if not isinstance(p, dict):
                    continue
                obj = {kk: vv for kk, vv in p.items() if kk in SITE_KEEP_PATTERN}
                obj = {kk: vv for kk, vv in obj.items() if vv not in (None, [], "")}
                slim.append(obj)
            out[k] = slim
        elif k == "executionNotes" and isinstance(v, dict):
            out[k] = {kk: vv for kk, vv in v.items()
                      if kk in EXEC_NOTES_KEEP and vv not in (None, [], "")}
        else:
            out[k] = v
    return out


# ── analysis_summary 슬림 (v3_compact_inputs.compact_analysis 와 동일) ───────
# 학습 시 후보 키 매핑:
#   n=qualifiedNodeId 의 node-suffix (artifact 와 중복 prefix 제거된 짧은 형식)
#   c=category, p=purpose, i=importance(high/medium), e=autoScenarioEligible,
#   t=text, u=targetUrl, h=scenarioHints, a=assertionHints

_NODE_SUFFIX_RE = re.compile(r":node-([0-9a-z_-]+)$", re.IGNORECASE)

# 학습과 동일: max_pages=15, max_cands_per_page=15
MAX_PAGES = 15
MAX_CANDS_PER_PAGE = 15
TEXT_CAP = 40
URL_CAP = 120

# backend QaSuiteValidationService.validateClickTargetActionability 가
# form / container 클릭을 E4 ("click target is a form/container") 로 reject.
# input 단계에서 후보를 제외해 모델이 시도 자체를 못 하게 함.
EXCLUDED_CANDIDATE_CATEGORIES = {"form"}
EXCLUDED_CANDIDATE_TAGS = {
    "form", "section", "div", "g", "svg", "path", "circle",
    "line", "rect", "polygon", "use", "main",
}


def _shorten_url(u: str, limit: int = URL_CAP) -> str:
    if not u:
        return u
    base = u.split("#")[0]
    return base[:limit] if len(base) > limit else base


def split_node_id(nid: str) -> tuple[str, str]:
    """qualifiedNodeId → (artifact, node_num). 'p003_x:node-27' → ('p003_x', '27')."""
    if not nid:
        return "", ""
    m = _NODE_SUFFIX_RE.search(nid)
    if m:
        return nid[: m.start()], m.group(1)
    return nid, ""


def compact_candidate(c: dict, page_artifact: str) -> dict | None:
    """학습용 short-key 후보 1개. form/container 후보는 None 반환 (input 에서 제외).

    backend 검증 통과 우선: form/container click 은 항상 E4 fail 이라 모델 출력을
    뽑아낼 가치가 없음 → 입력 단계에서 차단해 시도 자체를 막음.
    """
    if not isinstance(c, dict):
        return None
    cat_raw = (c.get("category") or "").lower()
    tag_raw = (c.get("tag") or "").lower()
    if cat_raw in EXCLUDED_CANDIDATE_CATEGORIES or tag_raw in EXCLUDED_CANDIDATE_TAGS:
        return None

    out: dict[str, Any] = {}
    nid = c.get("qualifiedNodeId") or c.get("nodeId")
    if nid:
        artifact, num = split_node_id(nid)
        if artifact == page_artifact and num:
            out["n"] = num
        elif num:
            out["n"] = num
        else:
            out["n"] = nid

    cat = c.get("category")
    if cat:
        out["c"] = cat
    purp = c.get("purpose")
    if purp:
        out["p"] = purp
    imp = c.get("importance")
    if imp and imp != "low":
        out["i"] = imp
    if c.get("autoScenarioEligible"):
        out["e"] = 1
    txt = c.get("text")
    if isinstance(txt, str) and txt:
        out["t"] = txt[:TEXT_CAP]
    url = c.get("targetUrl")
    if url:
        out["u"] = _shorten_url(url)

    hints = c.get("scenarioHints")
    if isinstance(hints, list) and hints:
        out["h"] = hints[:5]
    ah = c.get("assertionHints")
    if isinstance(ah, list) and ah:
        out["a"] = ah[:5]
    return out


def _pages_from_analysis(an: dict) -> list[dict]:
    """analysis-summary 의 페이지 리스트. pageBriefs 우선, 없으면 pageSummaries."""
    if not isinstance(an, dict):
        return []
    pages = an.get("pageBriefs") or an.get("pageSummaries") or []
    return [p for p in pages if isinstance(p, dict)]


def _page_importance_score(pg: dict) -> tuple[int, int]:
    """페이지 선택 정렬키 (학습 v3_compact_inputs.page_importance_score 동일)."""
    cands = pg.get("actionCandidates") or []
    eligible = sum(1 for c in cands if isinstance(c, dict) and c.get("autoScenarioEligible"))
    high_imp = sum(1 for c in cands if isinstance(c, dict) and c.get("importance") == "high")
    return (-eligible, -high_imp)


def compact_analysis(an: dict, summary: dict | None = None) -> dict:
    """analysis-summary.json → 학습용 compact analysis_summary (multi-page).

    v3/scripts/v3_compact_inputs.py:compact_analysis 와 동일 정책:
      - pageBriefs/pageSummaries 둘 다 지원
      - 페이지별 (-eligible_cnt, -high_imp_cnt) 정렬
      - eligible 후보 있는 페이지만 active, 부족하면 sorted 상위 fill
      - 각 페이지 후보 (eligible / importance / confidence) 정렬 → MAX_CANDS_PER_PAGE
      - 최대 MAX_PAGES 페이지
    """
    pages_src = _pages_from_analysis(an)
    pages_sorted = sorted(pages_src, key=_page_importance_score)
    pages_active = [
        p for p in pages_sorted
        if any(
            isinstance(c, dict) and c.get("autoScenarioEligible")
            for c in (p.get("actionCandidates") or [])
        )
    ]
    if len(pages_active) < MAX_PAGES:
        pages_active = pages_sorted[:MAX_PAGES]
    pages_active = pages_active[:MAX_PAGES]

    importance_rank = {"high": 0, "medium": 1, "low": 2}
    pages_out: list[dict] = []
    for pg in pages_active:
        page_artifact = pg.get("artifactSafeName") or ""
        cands = [c for c in (pg.get("actionCandidates") or []) if isinstance(c, dict)]
        cands_sorted = sorted(
            cands,
            key=lambda c: (
                0 if c.get("autoScenarioEligible") else 1,
                importance_rank.get(c.get("importance", "low"), 3),
                -float(c.get("candidateConfidence") or 0),
            ),
        )[:MAX_CANDS_PER_PAGE]
        compacted = [compact_candidate(c, page_artifact) for c in cands_sorted]
        pages_out.append({
            "path": pg.get("normalizedPath") or pg.get("url", ""),
            "title": (pg.get("title") or "")[:60],
            "artifact": page_artifact,
            "cands": [c for c in compacted if c is not None],
        })

    root_host = ""
    if isinstance(summary, dict):
        root_host = ((summary.get("site") or {}).get("rootHost") or "")
    if not root_host:
        root_host = (an.get("site") or {}).get("rootHost", "") if isinstance(an, dict) else ""

    return {
        "host": root_host,
        "n_total_pages": len(pages_src),
        "n_kept_pages": len(pages_out),
        "pages": pages_out,
    }


# 호환성: 옛 함수 이름은 multi-page 변환의 별칭으로 유지
compact_brief_to_analysis = compact_analysis


# ── facet / site name 추론 ───────────────────────────────────────────────
FACET_KEYS = ("core_flows", "interactive", "cross_cutting")


def infer_facet(summary: dict) -> str:
    """summary.scenarioClusters 분포로 facet 추정. 없으면 'all'.

    정책: 다양성 우선. interactive/cross_cutting 신호가 있으면 우선.
      - core_flows facet 은 모델 default 가 smoke 편향이라 단조로움
      - interactive facet 으로 학습된 시나리오 분포는 authSensitive/contentDiscovery/form 등 다양
      - score 1 이상이면 interactive → cross_cutting → core_flows 순으로 강제
    """
    if not isinstance(summary, dict):
        return "all"
    clusters = summary.get("scenarioClusters") or {}
    if not isinstance(clusters, dict):
        return "all"
    score = {
        "interactive": len(clusters.get("authSensitive") or [])
                       + len(clusters.get("contentDiscovery") or [])
                       + len(clusters.get("needsBriefRecheck") or []),
        "cross_cutting": len(clusters.get("deferredDynamic") or [])
                         + len(clusters.get("externalNavigation") or []),
        "core_flows": len(clusters.get("smoke") or [])
                      + len(clusters.get("regression") or [])
                      + len(clusters.get("e2e") or []),
    }
    if score["interactive"] >= 1:
        return "interactive"
    if score["cross_cutting"] >= 1:
        return "cross_cutting"
    if score["core_flows"] >= 1:
        return "core_flows"
    return "all"


def infer_site_name(summary: dict, analysis: dict) -> str:
    """summary.site.name 또는 host 슬러그."""
    if isinstance(summary, dict):
        site = summary.get("site") or {}
        n = site.get("name") or ""
        if n:
            slug = re.sub(r"[^A-Za-z0-9]+", "-", n).strip("-").lower()
            if slug:
                return slug[:30]
        host = site.get("rootHost") or ""
        if host:
            parts = host.split(".")
            return parts[1] if len(parts) > 1 else host
    if isinstance(analysis, dict):
        host = (analysis.get("site") or {}).get("rootHost") or ""
        if host:
            parts = host.split(".")
            return parts[1] if len(parts) > 1 else host
    return "site"


# ── prompt whitelist helper ──────────────────────────────────────────────
# prompt 에 valid node num enum 을 직접 노출해 모델 환각 차단.
# backend final-report.elements 와 동일 셋을 analysis-summary 에서 추출.
_WHITELIST_NUM_CAP_PER_PAGE = 15  # 토큰 예산: 페이지당 ~150 토큰
_WHITELIST_SOURCE_KEYS = ("actionCandidates", "assertionTargets", "elements")


def valid_node_ids_per_page(analysis: dict) -> dict[str, list[str]]:
    """페이지별 backend-known valid node nums (정렬된 unique 리스트).

    actionCandidates + assertionTargets + elements 합집합 — backend 가
    final-report.elements 로 elementMap 만들 때 보이는 것과 동일 셋이다.
    """
    out: dict[str, list[str]] = {}
    if not isinstance(analysis, dict):
        return out
    for page in _pages_from_analysis(analysis):
        artifact = page.get("artifactSafeName") or ""
        if not artifact:
            continue
        nums: set[str] = set()
        for key in _WHITELIST_SOURCE_KEYS:
            for c in page.get(key) or []:
                if not isinstance(c, dict):
                    continue
                nid = c.get("qualifiedNodeId") or c.get("nodeId") or ""
                _, num = split_node_id(nid)
                if num:
                    nums.add(num)
        if nums:
            try:
                ordered = sorted(nums, key=int)
            except ValueError:
                ordered = sorted(nums)
            out[artifact] = ordered[:_WHITELIST_NUM_CAP_PER_PAGE]
    return out


# ── normalizer 가 사용하는 helper (multi-page) ───────────────────────────
def eligible_node_ids(analysis: dict) -> set[str]:
    """analysis-summary 전체 페이지에서 autoScenarioEligible=true 후보의 풀형 nodeId 셋.

    normalizer 가 모델 출력의 targetRef.nodeId 가 실제 후보인지 검증할 때 사용.
    """
    out: set[str] = set()
    if not isinstance(analysis, dict):
        return out
    for page in _pages_from_analysis(analysis):
        artifact = page.get("artifactSafeName") or ""
        for c in page.get("actionCandidates") or []:
            if not isinstance(c, dict) or not c.get("autoScenarioEligible"):
                continue
            nid = c.get("qualifiedNodeId") or c.get("nodeId")
            if not nid:
                continue
            if ":" in nid:
                out.add(nid)
            elif artifact and (nid.startswith("node-") or nid.startswith("cdp-")):
                out.add(f"{artifact}:{nid}")
            elif artifact:
                out.add(f"{artifact}:node-{nid}")
            else:
                out.add(nid)
    return out


def node_artifact_map(analysis: dict) -> dict[str, str]:
    """짧은 nodeId('15', 'node-15') → page artifact 매핑.

    모델이 가끔 풀형 대신 짧은 형식으로 nodeId 를 뱉을 때 풀형 복원에 사용.
    여러 페이지가 같은 short-id 를 가질 수 있어 충돌 발생 시 마지막 페이지로 덮어쓰임 — best-effort.
    """
    m: dict[str, str] = {}
    if not isinstance(analysis, dict):
        return m
    for page in _pages_from_analysis(analysis):
        artifact = page.get("artifactSafeName") or ""
        if not artifact:
            continue
        for c in page.get("actionCandidates") or []:
            if not isinstance(c, dict):
                continue
            nid = c.get("qualifiedNodeId") or c.get("nodeId")
            if not nid:
                continue
            if ":" in nid:
                a, num = split_node_id(nid)
                if num:
                    m.setdefault(f"node-{num}", a or artifact)
                    m.setdefault(num, a or artifact)
            elif nid.startswith("node-") or nid.startswith("cdp-"):
                m.setdefault(nid, artifact)
            else:
                m.setdefault(f"node-{nid}", artifact)
                m.setdefault(nid, artifact)
    return m


def first_page_context(analysis: dict) -> dict:
    """analysis-summary 의 대표 페이지 (가장 important) — analysisContext 채울 때 사용."""
    pages = sorted(_pages_from_analysis(analysis), key=_page_importance_score)
    if not pages:
        return {}
    pg = pages[0]
    return {
        "url": pg.get("url") or "",
        "title": pg.get("title") or "",
        "normalizedPath": pg.get("normalizedPath") or "",
        "hostname": pg.get("hostname") or "",
    }


def analysis_job_id(analysis: dict, summary: dict) -> str:
    """analysisJobId 추출 — analysis.jobId 우선, 없으면 summary.site.jobId."""
    if isinstance(analysis, dict):
        jid = analysis.get("jobId")
        if jid:
            return str(jid)
    if isinstance(summary, dict):
        jid = (summary.get("site") or {}).get("jobId")
        if jid:
            return str(jid)
    return ""
