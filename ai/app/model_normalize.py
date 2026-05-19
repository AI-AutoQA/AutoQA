"""모델 raw 출력 → 백엔드 인터페이스 명세(interface-spec.md §2-4) 부합 suite dict 변환.

단계:
  1. strip_thinking : <think>...</think> 제거
  2. extract_json_suite : balanced JSON 추출 (truncation 복구 포함, v3_eval_runner.py 차용)
  3. validate_against_contract : enum/whitelist 위반 step 제거 (guided_json ON 이면 거의 무위반)
  4. reconstruct_node_ids : 학습 short 형식 ('n':'15') → full ('p001_xxx:node-15') 복원
                            multi-page 에서는 nodeId→artifact 매핑사전 활용
  5. (선택) drop_ineligible_target_steps : STRICT_ELIGIBLE_CHECK=1 일 때만 활성.
                            기본 OFF — 백엔드 downstream 의 LLM nodeId 검증/수정 단계가 처리하므로
                            ineligible nodeId 라도 그대로 통과시켜 시나리오 보존 우선
  6. dedup_scenarios : (category, targetRef nodes 집합) 키로 중복 제거
  7. fill_backend_contract : analysisContext / environment / defaults 보강

`brief` 인자는 학습 데이터와 동일한 multi-page `analysis-summary.json` 을 가리킴
(SQS body 필드명이 'bref_s3_url' 이라 인자명 유지).
"""
from __future__ import annotations

import json
import logging
import os
import re
from typing import Any, Optional

from urllib.parse import urljoin, urlparse

from .model_preprocess import (
    analysis_job_id,
    eligible_node_ids,
    first_page_context,
    node_artifact_map,
)

# STRICT_ELIGIBLE_CHECK=1 일 때만 eligible 셋 밖의 nodeId 참조 step 을 drop.
# 기본 OFF — 백엔드 downstream LLM 수정 단계가 hallucinated nodeId 를 처리하므로,
# 모델 출력을 최대한 보존해서 다양한 시나리오를 backend 로 넘긴다.
STRICT_ELIGIBLE_CHECK = os.getenv("STRICT_ELIGIBLE_CHECK", "0") == "1"


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


SCENARIO_OUTPUT_LIMIT = max(1, min(8, _int_env("SCENARIO_OUTPUT_LIMIT", 8)))

logger = logging.getLogger(__name__)


# ── 1. think 제거 ────────────────────────────────────────────────────────
_THINK_RE = re.compile(r"<think>.*?</think>\s*", re.DOTALL)


def strip_thinking(text: str) -> str:
    return _THINK_RE.sub("", text or "")


# ── 2. JSON 추출 / 복구 (v3_eval_runner.py 차용) ──────────────────────────
def _normalize_json_text(text: str) -> str:
    text = (text or "").strip()
    if text.startswith("```"):
        end = text.find("```", 3)
        if end > 0:
            body = text[3:end]
            if body.startswith("json"):
                body = body[4:]
            text = body.strip()
    return text


def _balanced_json_objects(text: str):
    """text 안에서 balanced '{...}' 구간 yield."""
    for start, ch0 in enumerate(text):
        if ch0 != "{":
            continue
        depth = 0
        in_str = False
        escape = False
        for i in range(start, len(text)):
            ch = text[i]
            if in_str:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        yield text[start:i + 1]
                        break


def _extract_partial_scenarios(text: str) -> list[dict]:
    """잘린 scenarios 배열에서 완성된 객체만 추출."""
    m = re.search(r'"scenarios"\s*:\s*\[', text)
    if not m:
        return []
    start = m.end()
    out: list[dict] = []
    obj_start: Optional[int] = None
    depth = 0
    in_str = False
    escape = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            if depth == 0:
                obj_start = i
            depth += 1
        elif ch == "}":
            if depth <= 0:
                continue
            depth -= 1
            if depth == 0 and obj_start is not None:
                obj_text = text[obj_start:i + 1]
                try:
                    obj = json.loads(obj_text)
                    if isinstance(obj, dict):
                        out.append(obj)
                except Exception:
                    pass
                obj_start = None
        elif ch == "]" and depth == 0:
            break
    return out


def extract_json_suite(text: str) -> tuple[Optional[dict], dict]:
    """모델 raw 출력에서 suite dict 추출. 잘려도 partial scenarios 라도 회수."""
    text = _normalize_json_text(text)

    # 1차: 완전한 suite ('scenarios' 키를 가진 dict) 발견 시 즉시 채택
    best_no_scenarios: Optional[dict] = None
    for json_text in _balanced_json_objects(text):
        try:
            obj = json.loads(json_text)
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue
        scns = obj.get("scenarios")
        if isinstance(scns, list) and scns:
            return obj, {"method": "strict", "partial": False}
        if best_no_scenarios is None:
            best_no_scenarios = obj

    # 2차: scenarios 만 부분 회수
    partial = _extract_partial_scenarios(text)
    if partial:
        suite: dict = {"scenarios": partial}
        for key in ("suiteId", "title", "description"):
            m = re.search(r'"' + key + r'"\s*:\s*"((?:\\.|[^"\\])*)"', text)
            if m:
                try:
                    suite[key] = json.loads('"' + m.group(1) + '"')
                except Exception:
                    suite[key] = m.group(1)
        return suite, {"method": "partial", "partial": True, "count": len(partial)}

    # 3차: 메타만 있는 객체라도 반환 (worker 가 fallback 처리)
    if best_no_scenarios is not None:
        return best_no_scenarios, {"method": "no_scenarios", "partial": False}

    return None, {"method": "none", "partial": False}


# ── 3. contract 검증 (whitelist) ──────────────────────────────────────────
_STEP_TYPES = {"goto", "fill", "click", "expect", "capture", "scroll",
               "scrollToElement", "waitFor", "select", "check", "uncheck", "press"}
_MATCHERS = {"toHaveURL", "toContainURL", "toBeVisible", "toBeHidden",
             "toHaveText", "toContainText", "toHaveValue", "toHaveAttribute",
             "toHaveCountGreaterThan", "toChangeFromStored",
             "textOrAriaStateChanged", "toHaveScrollYLessThanOrEqual", "toSatisfyAny"}
_CAPTURE_KINDS = {"text", "innerText", "textContent", "value", "attribute",
                  "aria", "screenshot", "visible", "url", "scrollY"}
_SIGNAL_TYPES = {"urlChanged", "urlChangedOptional", "networkRequest",
                 "domChanged", "domChangedOptional", "scrollChanged",
                 "elementVisible", "popupUrlContains", "popupOpened"}
_WAIT_FOR_KINDS = {"visible", "hidden", "attached", "detached", "timeout"}
_PAGE_MATCHERS = {"toHaveURL", "toContainURL", "toHaveScrollYLessThanOrEqual", "toSatisfyAny"}
_TARGET_MATCHERS = {
    "toBeVisible", "toBeHidden", "toHaveText", "toContainText", "toHaveValue",
    "toHaveAttribute", "toHaveCountGreaterThan", "toChangeFromStored",
    "textOrAriaStateChanged",
}
_VALUE_MATCHERS = {
    "toHaveURL", "toContainURL", "toHaveText", "toContainText", "toHaveValue",
    "toHaveCountGreaterThan", "toHaveScrollYLessThanOrEqual", "toSatisfyAny",
}


def _has_target_ref(obj: dict) -> bool:
    ref = obj.get("targetRef")
    return isinstance(ref, dict) and bool(ref.get("nodeId"))


def _has_assertion_target(step: dict) -> bool:
    assertion = step.get("assertion")
    if not isinstance(assertion, dict):
        return False
    return _has_target_ref(assertion)


def _has_any_target(step: dict) -> bool:
    return _has_target_ref(step) or _has_assertion_target(step)


def _has_value(obj: dict, *names: str) -> bool:
    return any(name in obj and obj.get(name) is not None for name in names)


def _step_is_valid(step: dict) -> bool:
    if not isinstance(step, dict):
        return False
    t = step.get("type")
    if t not in _STEP_TYPES:
        return False

    if t == "goto":
        return isinstance(step.get("url"), str) and bool(step.get("url"))

    if t in {"click", "scrollToElement", "check", "uncheck"}:
        if not _has_target_ref(step):
            return False

    if t in {"fill", "select"}:
        if not _has_target_ref(step):
            return False
        if not isinstance(step.get("input"), dict):
            return False

    if t == "press":
        if not _has_target_ref(step):
            return False
        if not isinstance(step.get("key"), str) or not step.get("key"):
            return False

    if t == "scroll":
        if not isinstance(step.get("scroll"), dict):
            return False

    if t == "waitFor":
        wait_for = step.get("waitFor")
        if not isinstance(wait_for, dict):
            return False
        kind = wait_for.get("kind")
        if kind not in _WAIT_FOR_KINDS:
            return False
        if kind in {"visible", "hidden", "attached", "detached"} and not _has_target_ref(step):
            return False
        if kind == "timeout" and not _has_value(wait_for, "ms", "timeoutMs", "value"):
            return False

    if t == "expect":
        assertion = step.get("assertion")
        if not isinstance(assertion, dict):
            return False
        m = assertion.get("matcher")
        if m not in _MATCHERS:
            return False
        if m in _TARGET_MATCHERS and not _has_any_target(step):
            return False
        if m in _VALUE_MATCHERS and not _has_value(assertion, "value", "values"):
            return False
        if m == "toHaveAttribute" and not _has_value(assertion, "attribute", "attributeName", "name"):
            return False
        if m == "toChangeFromStored" and not _has_value(assertion, "storedKey"):
            return False
    if t == "capture":
        capture = step.get("capture")
        if not isinstance(capture, dict):
            return False
        k = capture.get("kind")
        if k not in _CAPTURE_KINDS:
            return False
        if k not in {"url", "scrollY", "screenshot"} and not _has_target_ref(step):
            return False
    for sig in (step.get("expectedSignals") or []):
        if not isinstance(sig, dict) or sig.get("type") not in _SIGNAL_TYPES:
            return False
    return True


# ── 4. nodeId 풀형 복원 (multi-page 매핑사전 활용) ────────────────────────
_BARE_NODE_RE = re.compile(r"^(node|cdp)-[0-9a-zA-Z_-]+$")
_NUM_ONLY_RE = re.compile(r"^[0-9a-zA-Z_-]+$")
# 모델이 학습 시 short-key('n':'123') 매핑 실패해 ':n123' 형태로 출력하는 경우 정규화용
_SHORT_SUFFIX_RE = re.compile(r"^n-?(\d+)$", re.IGNORECASE)


def _qualify_node_id(nid: str, art_map: dict[str, str]) -> str:
    """짧은 nodeId 면 매핑사전으로 artifact 찾아 풀형 복원. 못 찾으면 그대로.

    추가: 이미 풀형(`:` 포함)이지만 suffix 가 ':n123' 같은 잘못된 short 형식이면
          ':node-123' 으로 정규화 (모델이 학습 short-key 'n:123' 을 :n123 으로 잘못 출력하는 경우).
    """
    if not nid:
        return nid
    if ":" in nid:
        # 이미 풀형 — suffix 가 'n123' 형식이면 'node-123' 으로 교체
        prefix, sep, suffix = nid.rpartition(":")
        if prefix and sep:
            m = _SHORT_SUFFIX_RE.match(suffix)
            if m:
                return f"{prefix}:node-{m.group(1)}"
        return nid
    if _BARE_NODE_RE.match(nid):
        art = art_map.get(nid)
        return f"{art}:{nid}" if art else nid
    if _NUM_ONLY_RE.match(nid):
        art = art_map.get(nid) or art_map.get(f"node-{nid}")
        return f"{art}:node-{nid}" if art else nid
    return nid


def _qualify_step_node_ids(step: dict, art_map: dict[str, str]) -> None:
    ref = step.get("targetRef")
    if isinstance(ref, dict) and ref.get("nodeId"):
        ref["nodeId"] = _qualify_node_id(ref["nodeId"], art_map)
    ass = step.get("assertion")
    if isinstance(ass, dict):
        aref = ass.get("targetRef")
        if isinstance(aref, dict) and aref.get("nodeId"):
            aref["nodeId"] = _qualify_node_id(aref["nodeId"], art_map)


def _register_valid_node(out: set[str], nid: Any, artifact: str | None = None) -> None:
    if not isinstance(nid, str) or not nid:
        return
    out.add(nid)
    if ":" in nid:
        prefix, _, suffix = nid.rpartition(":")
        if prefix and suffix:
            m = _SHORT_SUFFIX_RE.match(suffix)
            if m:
                out.add(f"{prefix}:node-{m.group(1)}")
        return
    if artifact and _BARE_NODE_RE.match(nid):
        out.add(f"{artifact}:{nid}")
    elif artifact and _NUM_ONLY_RE.match(nid):
        out.add(f"{artifact}:node-{nid}")


def _analysis_valid_node_ids(analysis: dict) -> set[str]:
    out: set[str] = set()

    def walk(obj: Any, artifact: str | None = None) -> None:
        if isinstance(obj, dict):
            cur_artifact = (
                obj.get("artifact")
                or obj.get("artifactId")
                or obj.get("pageArtifact")
                or artifact
            )
            for key in ("qualifiedNodeId", "nodeId", "sourceNodeId", "targetNodeId"):
                _register_valid_node(out, obj.get(key), cur_artifact)
            for value in obj.values():
                walk(value, cur_artifact)
        elif isinstance(obj, list):
            for item in obj:
                walk(item, artifact)

    walk(analysis or {})
    return out


def _step_target_nodes(step: dict) -> list[str]:
    out: list[str] = []
    ref = step.get("targetRef")
    if isinstance(ref, dict) and ref.get("nodeId"):
        out.append(ref["nodeId"])
    ass = step.get("assertion")
    if isinstance(ass, dict):
        aref = ass.get("targetRef")
        if isinstance(aref, dict) and aref.get("nodeId"):
            out.append(aref["nodeId"])
    return out


def _step_target_node(step: dict) -> Optional[str]:
    nodes = _step_target_nodes(step)
    return nodes[0] if nodes else None


def _scenario_keep_step(
    step: dict,
    eligible_nids: set[str],
    valid_nids: set[str] | None = None,
) -> bool:
    """step 유효성 검증.

    - whitelist enum (step type / matcher / capture kind / signal type) 위반 → drop
    - STRICT_ELIGIBLE_CHECK=1 일 때만 eligible 셋 밖의 nodeId 참조 step 도 drop
    - 기본 동작: enum 만 검증 → ineligible nodeId 라도 통과 (downstream LLM 수정 단계가 처리)
    """
    if not _step_is_valid(step):
        return False
    if valid_nids:
        for nid in _step_target_nodes(step):
            if nid not in valid_nids:
                return False
    if not STRICT_ELIGIBLE_CHECK:
        return True
    nid = _step_target_node(step)
    if nid is None:
        return True
    if not eligible_nids:
        return True
    return nid in eligible_nids


# ── 5. dedup ─────────────────────────────────────────────────────────────
def _scenario_dedup_key(sc: dict) -> tuple:
    cat = sc.get("category") or ""
    node_ids = tuple(sorted({
        nid for st in (sc.get("steps") or [])
        if (nid := _step_target_node(st)) is not None
    }))
    return (cat, node_ids)


def _scenario_title_key(sc: dict) -> tuple | None:
    title = str(sc.get("title") or "").strip().lower()
    if not title:
        return None
    title = re.sub(r"\s+", " ", title)
    category = str(sc.get("category") or "")
    url = ""
    for st in (sc.get("preconditions") or []):
        if isinstance(st, dict) and st.get("type") == "goto":
            url = str(st.get("url") or "")
            break
    return (category, url, title)


def dedup_scenarios(scenarios: list[dict]) -> list[dict]:
    seen: set[tuple] = set()
    seen_titles: set[tuple] = set()
    seen_ids: set[str] = set()
    out = []
    for sc in scenarios:
        if not isinstance(sc, dict):
            continue
        sid = sc.get("scenarioId")
        if isinstance(sid, str) and sid:
            if sid in seen_ids:
                continue
            seen_ids.add(sid)
        tk = _scenario_title_key(sc)
        if tk is not None:
            if tk in seen_titles:
                continue
            seen_titles.add(tk)
        k = _scenario_dedup_key(sc)
        if k in seen:
            continue
        seen.add(k)
        out.append(sc)
    return out


_CATEGORY_ORDER = {
    "smoke": 0,
    "authSensitive": 1,
    "e2e": 2,
    "contentDiscovery": 3,
    "regression": 4,
    "deferredDynamic": 5,
    "externalNavigation": 6,
}
_PRIORITY_ORDER = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}


def _scenario_rank(sc: dict, index: int) -> tuple:
    return (
        _PRIORITY_ORDER.get(str(sc.get("priority") or "P3"), 9),
        _CATEGORY_ORDER.get(str(sc.get("category") or ""), 99),
        index,
    )


def limit_scenarios(scenarios: list[dict], limit: int = SCENARIO_OUTPUT_LIMIT) -> list[dict]:
    if limit <= 0 or len(scenarios) <= limit:
        return scenarios

    ranked = sorted(
        enumerate(scenarios),
        key=lambda pair: _scenario_rank(pair[1], pair[0]),
    )
    picked: list[tuple[int, dict]] = []
    seen_categories: set[str] = set()

    for idx, sc in ranked:
        category = str(sc.get("category") or "")
        if category and category in seen_categories:
            continue
        picked.append((idx, sc))
        seen_categories.add(category)
        if len(picked) >= limit:
            return [sc for _, sc in sorted(picked, key=lambda pair: pair[0])]

    picked_ids = {idx for idx, _ in picked}
    for idx, sc in ranked:
        if idx in picked_ids:
            continue
        picked.append((idx, sc))
        picked_ids.add(idx)
        if len(picked) >= limit:
            break

    return [sc for _, sc in sorted(picked, key=lambda pair: pair[0])]


# ── 6. 백엔드 contract 보강 ──────────────────────────────────────────────
_DEFAULT_EXECUTION_POLICY = {
    "stopOnFailure": False,
    "maxStepRetries": 1,
    "timeoutMs": 15000,
    "expectTimeoutMs": 5000,
    "captureOnFailure": True,
    "captureOnSuccess": False,
}
_DEFAULT_SAFETY = {
    "allowExternalNavigation": False,
    "allowFileUpload": False,
    "allowDestructiveAction": False,
    "allowSensitiveAuthAction": False,
}
_DEFAULT_VIEWPORT = {"width": 1920, "height": 1080}


def _fill_analysis_context(suite: dict, analysis: dict, summary: dict) -> None:
    """interface-spec.md §2-4 + suite_schema.json 양쪽 만족시키는 5개 키 채움.

    multi-page analysis 에서 finalUrl/pageTitle 은 가장 important 한 페이지 기준.
    """
    ac = suite.get("analysisContext")
    if not isinstance(ac, dict):
        ac = {}
        suite["analysisContext"] = ac

    site = (summary or {}).get("site") or {}
    first = first_page_context(analysis or {})

    # interface-spec 필수
    ac.setdefault("analysisJobId", analysis_job_id(analysis or {}, summary or {}))
    ac.setdefault("finalUrl", first.get("url") or "")
    ac.setdefault("pageTitle", first.get("title") or "")
    # suite_schema 필수
    ac.setdefault("siteName", site.get("name") or "")
    ac.setdefault("rootHost",
                  site.get("rootHost")
                  or (analysis or {}).get("site", {}).get("rootHost")
                  or first.get("hostname")
                  or "")
    if "pageCount" not in ac and site.get("analyzedPageCount"):
        ac["pageCount"] = site["analyzedPageCount"]


def _fill_environment(suite: dict, summary: dict, analysis: dict) -> None:
    env = suite.get("environment")
    if not isinstance(env, dict):
        env = {}
        suite["environment"] = env
    root_host = (
        ((summary or {}).get("site") or {}).get("rootHost")
        or ((analysis or {}).get("site") or {}).get("rootHost")
        or ""
    )
    if not env.get("baseURL") and root_host:
        env["baseURL"] = f"https://{root_host}"
    env.setdefault("locale", "ko-KR")
    if not isinstance(env.get("viewport"), dict):
        env["viewport"] = dict(_DEFAULT_VIEWPORT)


def _fill_defaults(suite: dict) -> None:
    d = suite.get("defaults")
    if not isinstance(d, dict):
        d = {}
        suite["defaults"] = d
    ep = d.get("executionPolicy")
    if not isinstance(ep, dict):
        d["executionPolicy"] = dict(_DEFAULT_EXECUTION_POLICY)
    else:
        for k, v in _DEFAULT_EXECUTION_POLICY.items():
            ep.setdefault(k, v)
    sf = d.get("safety")
    if not isinstance(sf, dict):
        d["safety"] = dict(_DEFAULT_SAFETY)
    else:
        for k, v in _DEFAULT_SAFETY.items():
            sf.setdefault(k, v)


def _fill_suite_meta(suite: dict, analysis: dict, summary: dict) -> None:
    """suiteId / title / description 빠지면 합리적 기본값."""
    site_name = ((summary or {}).get("site") or {}).get("name") or ""
    first = first_page_context(analysis or {})
    page_title = first.get("title") or ""

    if not suite.get("suiteId"):
        host = ((summary or {}).get("site") or {}).get("rootHost") or "SITE"
        host_slug = re.sub(r"[^A-Za-z0-9]+", "-", host).strip("-").upper()[:30] or "SITE"
        suite["suiteId"] = f"{host_slug}-AUTO-001"
    if not suite.get("title"):
        suite["title"] = (f"{site_name} QA suite" if site_name else "Auto QA suite")[:200]
    if not suite.get("description"):
        suite["description"] = (
            f"Auto-generated QA suite for {page_title or site_name or 'target site'}"
        )[:500]


# ── 6b. backend 검증 규칙 미러링 ─────────────────────────────────────────
# QaSuiteValidationService 가 reject 하는 step 을 normalize 단계에서 미리 drop.
# 미러링 대상:
#   - validateAnalysisTargetContext  : node 존재 + page 컨텍스트 일관성
#   - nextActivePath                 : click 후 activePath 갱신 로직
#   - validateClickTargetActionability: form/container click reject
#   - validatePopupFollowup          : popupOpened click 직후 toHaveURL 금지
_ACTIONABLE_TAGS = {"a", "button", "input", "select", "textarea", "summary", "option"}
_ACTIONABLE_ROLES = {"button", "link", "menuitem", "tab", "checkbox", "radio", "switch", "option"}
_ACTIONABLE_CATEGORIES = {"button", "link", "tab", "input", "search", "login"}
_NAV_SIGNALS = {"urlChanged", "urlChangedOptional"}
_POPUP_SIGNALS = {"popupOpened", "popupUrlContains"}
_UNKNOWN_PATH = "__unknown_after_url_changed__"


def _pages_in_analysis(analysis: dict) -> list[dict]:
    if not isinstance(analysis, dict):
        return []
    pages = analysis.get("pageBriefs") or analysis.get("pageSummaries") or []
    return [p for p in pages if isinstance(p, dict)]


def _canonical_path(path: str | None) -> str | None:
    if not path:
        return None
    stripped = re.sub(r"/+$", "", path)
    return stripped if stripped else "/"


def _normalize_path(value: str | None, base_url: str | None) -> str | None:
    """backend QaSuiteValidationService.normalizePath 와 동일 규칙.

    상대 경로면 base_url 로 resolve. 절대 경로면 path 만 추출.
    """
    if not value:
        return None
    base = base_url if base_url else "http://autoqa.local"
    try:
        resolved = urljoin(base, value)
        return _canonical_path(urlparse(resolved).path)
    except Exception:
        if value.startswith("/"):
            stripped = value.split("?")[0].split("#")[0]
            return _canonical_path(stripped)
        return None


def _build_node_index(analysis: dict) -> dict[str, dict]:
    """nodeId(qualified or alias) → {artifact, pagePath, tag, role, category, href, targetUrl}.

    backend buildAnalysisElementMap 과 동일하게 qualifiedNodeId/nodeId/sourceNodeId
    여러 alias 를 동일 노드 메타에 매핑.
    """
    out: dict[str, dict] = {}
    for pg in _pages_in_analysis(analysis):
        artifact = pg.get("artifactSafeName") or ""
        page_url = pg.get("url") or ""
        raw_path = pg.get("normalizedPath") or _normalize_path(page_url, None) or ""
        # backend QaSuiteValidationService 는 nodePath 비교 시 항상 canonicalPath 거침.
        # trailing slash 차이로 false-mismatch 가 나지 않도록 동일 규칙 적용.
        page_path = _canonical_path(raw_path) or ""
        for src_key in ("actionCandidates", "assertionTargets", "elements"):
            for el in pg.get(src_key) or []:
                if not isinstance(el, dict):
                    continue
                info = {
                    "artifact": artifact,
                    "pagePath": page_path,
                    "tag": str(el.get("tag") or "").lower(),
                    "role": str(el.get("role") or "").lower(),
                    "category": str(el.get("category") or "").lower(),
                    "href": str(el.get("href") or "").strip(),
                    "targetUrl": str(el.get("targetUrl") or "").strip(),
                }
                for alias_key in ("qualifiedNodeId", "nodeId", "sourceNodeId"):
                    nid = el.get(alias_key)
                    if isinstance(nid, str) and nid:
                        out.setdefault(nid, info)
                        if ":" not in nid and artifact:
                            if nid.startswith("node-") or nid.startswith("cdp-"):
                                out.setdefault(f"{artifact}:{nid}", info)
                            elif _NUM_ONLY_RE.match(nid):
                                out.setdefault(f"{artifact}:node-{nid}", info)
    return out


def _is_actionable(info: dict) -> bool:
    """backend isActionableNode 와 동일."""
    if not info:
        return False
    if info.get("tag") == "form":
        return False
    if info.get("href") or info.get("targetUrl"):
        return True
    if info.get("tag") in _ACTIONABLE_TAGS:
        return True
    if info.get("role") in _ACTIONABLE_ROLES:
        return True
    if info.get("category") in _ACTIONABLE_CATEGORIES:
        return True
    return False


def _is_href_navigation(info: dict) -> bool:
    if not info:
        return False
    target = info.get("href") or info.get("targetUrl") or ""
    target = target.strip()
    if not target or target == "#":
        return False
    if target.lower().startswith("javascript:"):
        return False
    return True


def _step_signal_types(step: dict, required_only: bool = False) -> set[str]:
    out: set[str] = set()
    for sig in step.get("expectedSignals") or []:
        if not isinstance(sig, dict):
            continue
        t = sig.get("type")
        if not t:
            continue
        if required_only:
            req = sig.get("required")
            if req is False:
                continue
        out.add(t)
    return out


def _is_current_page_url_assertion(step: dict) -> bool:
    if step.get("type") != "expect":
        return False
    m = (step.get("assertion") or {}).get("matcher")
    return m in ("toHaveURL", "toContainURL")


def _resolve_base_url(summary: dict, analysis: dict) -> str:
    site = (summary or {}).get("site") or {}
    root = site.get("rootUrl") or site.get("rootHost") or ""
    if not root:
        root = ((analysis or {}).get("site") or {}).get("rootHost") or ""
    if not root:
        return ""
    if root.startswith("http://") or root.startswith("https://"):
        return root
    return f"https://{root}"


def _filter_scenario_step_sequence(
    scenario: dict,
    node_index: dict[str, dict],
    base_url: str,
) -> int:
    """scenario.steps + preconditions 를 시퀀스대로 훑으며 backend reject 규칙 위반 step 을 drop.

    Returns: dropped step 개수.
    """
    pre = list(scenario.get("preconditions") or [])
    main = list(scenario.get("steps") or [])

    active_path: str | None = None
    prev_popup_step = False
    kept_pre: list[dict] = []
    kept_main: list[dict] = []
    dropped = 0

    for in_main, src in ((False, pre), (True, main)):
        for step in src:
            if not isinstance(step, dict):
                dropped += 1
                continue

            typ = step.get("type")

            # 1) popup followup: 직전이 popupOpened/popupUrlContains click 이면 toHaveURL/toContainURL drop
            if prev_popup_step and _is_current_page_url_assertion(step):
                dropped += 1
                # popup flag 는 다음 step 까지만 영향. 여기서 소진.
                prev_popup_step = False
                continue

            # 2) goto 면 activePath 갱신 (drop 없음)
            if typ == "goto":
                url = step.get("url")
                np = _normalize_path(url, base_url) if isinstance(url, str) else None
                if np:
                    active_path = np
                (kept_main if in_main else kept_pre).append(step)
                prev_popup_step = False
                continue

            # 3) targetRef / assertion.targetRef nodeId 추출
            ref_nid = ((step.get("targetRef") or {}).get("nodeId")) if isinstance(step.get("targetRef"), dict) else None
            ass = step.get("assertion") if isinstance(step.get("assertion"), dict) else None
            ass_nid = ((ass.get("targetRef") or {}).get("nodeId")) if ass and isinstance(ass.get("targetRef"), dict) else None
            primary_nid = ref_nid or ass_nid

            info = node_index.get(primary_nid) if primary_nid else None

            if primary_nid:
                # 3-1) nodeId 미존재 → drop
                if info is None:
                    dropped += 1
                    prev_popup_step = False
                    continue

                # 3-2) navigation-capable click 이후 이전 page nodeId 재사용 → drop
                if active_path == _UNKNOWN_PATH:
                    dropped += 1
                    prev_popup_step = False
                    continue

                # 3-3) page 불일치 → drop
                node_path = info.get("pagePath") or ""
                if active_path and node_path and active_path != node_path:
                    dropped += 1
                    prev_popup_step = False
                    continue

                # 3-4) click 인데 actionable 아니고 navigation 기대 → drop
                if typ == "click" and not _is_actionable(info):
                    signals = _step_signal_types(step)
                    if signals & (_NAV_SIGNALS | _POPUP_SIGNALS):
                        dropped += 1
                        prev_popup_step = False
                        continue

            # 통과 — kept 에 추가하고 activePath/popup flag 갱신
            (kept_main if in_main else kept_pre).append(step)

            # activePath 전이 — backend nextActivePath 와 동일
            if typ == "click":
                signals_all = _step_signal_types(step, required_only=False)
                if signals_all & _POPUP_SIGNALS:
                    pass  # activePath 그대로
                elif signals_all & _NAV_SIGNALS:
                    active_path = _UNKNOWN_PATH
                elif info and _is_href_navigation(info):
                    active_path = _UNKNOWN_PATH

            # popup flag — 다음 step 검사용
            prev_popup_step = bool(_step_signal_types(step) & _POPUP_SIGNALS) if typ == "click" else False

    scenario["preconditions"] = kept_pre
    scenario["steps"] = kept_main
    return dropped


def _clean_one_scenario(
    sc: dict,
    art_map: dict[str, str],
    eligible: set[str],
    valid_nodes: set[str],
    node_index: dict[str, dict],
    base_url: str,
) -> tuple[dict | None, int, int]:
    """단일 scenario dict 에 대해 nodeId 풀형 복원 + whitelist + 시퀀스 검증 적용.

    Returns: (cleaned_scenario | None, dropped_whitelist, dropped_sequence)
        steps 가 비면 None.
    """
    if not isinstance(sc, dict):
        return None, 0, 0
    # nodeId 풀형 복원
    for st in (sc.get("preconditions") or []) + (sc.get("steps") or []):
        if isinstance(st, dict):
            _qualify_step_node_ids(st, art_map)
    # whitelist enum
    kept_steps: list[dict] = []
    dropped_wl = 0
    for st in (sc.get("steps") or []):
        if _scenario_keep_step(st, eligible, valid_nodes):
            kept_steps.append(st)
        else:
            dropped_wl += 1
    kept_pre: list[dict] = []
    for st in (sc.get("preconditions") or []):
        if _scenario_keep_step(st, eligible, valid_nodes):
            kept_pre.append(st)
        else:
            dropped_wl += 1
    sc["preconditions"] = kept_pre
    sc["steps"] = kept_steps
    # backend 시퀀스 규칙
    dropped_seq = _filter_scenario_step_sequence(sc, node_index, base_url)
    if not sc.get("steps"):
        return None, dropped_wl, dropped_seq
    return sc, dropped_wl, dropped_seq


def extract_single_scenario(raw_text: str) -> Optional[dict]:
    """라운드별 모델 출력에서 scenario object 1개를 회수.

    모델이 1-scenario suite ({"scenarios":[{...}]}) 또는 partial scenarios 형태로 출력 시
    첫 scenario object 반환. 잘림 대응 포함.
    """
    cleaned = strip_thinking(raw_text or "")
    suite, _ = extract_json_suite(cleaned)
    if suite is None:
        return None
    scns = suite.get("scenarios") or []
    if not scns:
        return None
    return scns[0] if isinstance(scns[0], dict) else None


def assemble_suite(
    scenarios: list[dict],
    analysis: dict,
    summary: dict,
) -> dict:
    """라운드별로 누적된 scenario 들을 backend contract 부합 suite 로 조립.

    - dedup 적용
    - 상위 8개로 제한
    - suiteId/title/description/analysisContext/environment/defaults 보강
    """
    cleaned = dedup_scenarios([sc for sc in scenarios if isinstance(sc, dict)])
    cleaned = limit_scenarios(cleaned)
    suite: dict = {"scenarios": cleaned}
    _fill_suite_meta(suite, analysis, summary)
    _fill_analysis_context(suite, analysis, summary)
    _fill_environment(suite, summary, analysis)
    _fill_defaults(suite)
    return suite


def normalize_scenario(
    scenario: dict,
    analysis: dict,
    summary: dict,
) -> tuple[Optional[dict], dict[str, int]]:
    """단일 scenario 를 backend contract 부합하도록 정리.

    generate_scenarios 의 라운드별 결과 후처리용.
    Returns: (cleaned_scenario | None, info)
    """
    if not isinstance(scenario, dict):
        return None, {"dropped_whitelist": 0, "dropped_sequence": 0}
    art_map = node_artifact_map(analysis or {})
    eligible = eligible_node_ids(analysis or {})
    valid_nodes = _analysis_valid_node_ids(analysis or {})
    node_index = _build_node_index(analysis or {})
    base_url = _resolve_base_url(summary or {}, analysis or {})
    cleaned, d_wl, d_seq = _clean_one_scenario(
        scenario, art_map, eligible, valid_nodes, node_index, base_url
    )
    return cleaned, {"dropped_whitelist": d_wl, "dropped_sequence": d_seq}


# ── 7. 외부 진입점 ───────────────────────────────────────────────────────
def parse_and_bind(
    raw_text: str,
    analysis: dict,
    summary: dict,
) -> tuple[Optional[dict], dict]:
    """raw 모델 출력 → 백엔드 contract 완성된 suite dict.

    Args:
        raw_text: 모델이 생성한 텍스트 (think 포함 가능, JSON 잘림 가능)
        analysis: 백엔드의 multi-page analysis-summary.json (SQS body 'bref_s3_url' 의 내용)
        summary : 백엔드의 site-summary.json

    Returns:
        (suite_dict | None, info: {parse_method, partial, n_scenarios_in, n_scenarios_out, n_dropped_steps})
    """
    cleaned = strip_thinking(raw_text or "")
    suite, parse_info = extract_json_suite(cleaned)
    info: dict[str, Any] = {**parse_info}

    if suite is None:
        return None, info

    art_map = node_artifact_map(analysis or {})
    eligible = eligible_node_ids(analysis or {})
    valid_nodes = _analysis_valid_node_ids(analysis or {})
    node_index = _build_node_index(analysis or {})
    base_url = _resolve_base_url(summary or {}, analysis or {})

    raw_scenarios = suite.get("scenarios") or []
    info["n_scenarios_in"] = len(raw_scenarios)

    cleaned_scenarios: list[dict] = []
    n_dropped_steps = 0
    n_dropped_sequence = 0
    for sc in raw_scenarios:
        cleaned, d_wl, d_seq = _clean_one_scenario(
            sc, art_map, eligible, valid_nodes, node_index, base_url
        )
        n_dropped_steps += d_wl
        n_dropped_sequence += d_seq
        if cleaned is not None:
            cleaned_scenarios.append(cleaned)

    cleaned_scenarios = dedup_scenarios(cleaned_scenarios)
    before_limit = len(cleaned_scenarios)
    cleaned_scenarios = limit_scenarios(cleaned_scenarios)
    suite["scenarios"] = cleaned_scenarios
    info["n_scenarios_out"] = len(cleaned_scenarios)
    info["n_scenarios_before_limit"] = before_limit
    info["n_dropped_steps"] = n_dropped_steps
    info["n_dropped_sequence"] = n_dropped_sequence
    info["n_eligible_nodes"] = len(eligible)
    info["n_valid_nodes"] = len(valid_nodes)
    info["n_artifact_map_keys"] = len(art_map)
    info["n_node_index"] = len(node_index)

    _fill_suite_meta(suite, analysis, summary)
    _fill_analysis_context(suite, analysis, summary)
    _fill_environment(suite, summary, analysis)
    _fill_defaults(suite)

    return suite, info
