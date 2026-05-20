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
  6. dedup_scenarios : scenarioId / title / (category, nodes) / step signature 4-키로 중복 제거.
                     signature = (type, nodeId, 핵심 param) 시퀀스 — category 라벨만 다른 hallucinated
                     duplicate (예: capture_compare vs regression 동일 step) 차단.
                     variant clone 은 fill.value / expect.value 가 달라 signature 가 보존됨.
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


SCENARIO_OUTPUT_LIMIT = max(1, min(24, _int_env("SCENARIO_OUTPUT_LIMIT", 24)))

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
def _scenario_step_signature(sc: dict) -> tuple:
    """step type + nodeId + 핵심 param 시퀀스 — category 무관 dedup key.

    같은 step 시퀀스를 다른 카테고리로 라벨링한 hallucinated duplicate 차단
    (예: capture_compare/regression 의 동일 scroll+capture+expect 쌍).

    variant 보호:
      - fill.input 에 "value" 키가 존재 → 그 값 사용 (D1=""/D2 동기화 검증). 키 없으면 valueTemplate fallback.
      - expect.assertion.value 도 sig 에 포함 → URL substring 등 swap 된 sibling 은 sig 다름.
      - expect 의 assertion.targetRef.nodeId 도 포함 → 단일 expect step 시나리오가 노드만 다른 경우 보존.
    """
    sig: list = []
    for st in (sc.get("steps") or []):
        if not isinstance(st, dict):
            continue
        t = st.get("type")
        n = _step_target_node(st)
        extra: Any = None
        if t == "press":
            extra = str(st.get("key") or "").lower()
        elif t == "fill":
            inp = st.get("input") or {}
            if isinstance(inp, dict) and "value" in inp:
                # variant clone — 빈 문자열도 명시적 값으로 취급
                extra = str(inp.get("value") or "")
            elif isinstance(inp, dict):
                extra = str(inp.get("valueTemplate") or "")
            else:
                extra = ""
        elif t == "expect":
            ass = st.get("assertion") or {}
            aref = ass.get("targetRef") if isinstance(ass, dict) else None
            aref_nid = aref.get("nodeId") if isinstance(aref, dict) else None
            extra = (
                str(ass.get("matcher") or ""),
                str(ass.get("value") or ""),
                aref_nid,
            )
        elif t == "capture":
            cap = st.get("capture") or {}
            extra = str(cap.get("kind") or "") if isinstance(cap, dict) else ""
        elif t == "waitFor":
            wf = st.get("waitFor") or {}
            extra = str(wf.get("kind") or "") if isinstance(wf, dict) else ""
        elif t == "check":
            ck = st.get("check") or {}
            extra = str(ck.get("kind") or "") if isinstance(ck, dict) else ""
        sig.append((t, n, extra))
    return tuple(sig)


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
    """scenarioId / title / step signature 3-키 dedup.

    과거의 (category, nodes set) 키는 step 종류/순서를 무시해서 거짓 양성(예: 같은 노드를
    click 하는 시나리오와 capture 하는 시나리오가 같은 키)을 만들고, variant clone (D1/D2 처럼
    같은 카테고리·노드인데 fill.value 만 다른 케이스) 도 죽였다. signature 가 step 종류/순서/
    핵심 param 까지 보므로 그 키는 제거.
    """
    seen_titles: set[tuple] = set()
    seen_ids: set[str] = set()
    seen_sigs: set[tuple] = set()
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
        sig = _scenario_step_signature(sc)
        # 빈 sig (step 없는 시나리오) 는 sig dedup 에서 제외 — id/title 키로 이미 걸렸을 것.
        if sig:
            if sig in seen_sigs:
                continue
            seen_sigs.add(sig)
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
                    "purpose": str(el.get("purpose") or "").lower(),
                    "href": str(el.get("href") or "").strip(),
                    "targetUrl": str(el.get("targetUrl") or "").strip(),
                    # P2 — clone variant 의 title/description 에서 old text 치환용
                    "text": str(el.get("text") or "").strip(),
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


# 의미 있는 action step type — click 등 실제 인터랙션. waitFor/expect 만으로는 의미 없음.
# NAVER-FORMFI-001 같은 waitFor×10 noise 와 expect-only noop 차단용.
_MEANINGFUL_ACTION_TYPES = {
    "click", "fill", "press", "select", "check", "uncheck",
    "scroll", "scrollToElement",
}


def _scenario_has_meaningful_action(sc: dict) -> bool:
    """steps 안에 click/fill/press 등 실제 인터랙션 step 이 1개 이상인지 검사.

    waitFor / expect / capture 만 있는 시나리오는 실행 가치가 낮음:
      - waitFor: 단순 가시성 대기
      - expect: assertion 만
      - capture: screenshot/text 수집만
    이들만 있으면 backend Playwright 실행 시 의미있는 행동 없음 → reject.

    P1 예외: category=="capture_compare" 시나리오는 capture step 자체가
    의미 있는 행동 (스크린샷/text artifact 수집). capture step 1개 이상이면 통과.
    이전 라운드에서 capture_compare 가 noact=1 로 drop 되는 케이스 회수용.
    """
    steps = sc.get("steps") or []
    category = sc.get("category", "")
    if category == "capture_compare":
        for st in steps:
            if isinstance(st, dict) and st.get("type") == "capture":
                return True
    for st in steps:
        if not isinstance(st, dict):
            continue
        if st.get("type") in _MEANINGFUL_ACTION_TYPES:
            return True
    return False


def _clean_one_scenario(
    sc: dict,
    art_map: dict[str, str],
    eligible: set[str],
    valid_nodes: set[str],
    node_index: dict[str, dict],
    base_url: str,
) -> tuple[dict | None, int, int, int]:
    """단일 scenario dict 에 대해 nodeId 풀형 복원 + whitelist + 시퀀스 + action-step 검증 적용.

    Returns: (cleaned_scenario | None, dropped_whitelist, dropped_sequence, dropped_no_action)
        steps 가 비거나 action step 이 없으면 None.
    """
    if not isinstance(sc, dict):
        return None, 0, 0, 0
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
        return None, dropped_wl, dropped_seq, 0
    # action-step 검증 — waitFor/expect-only noise 차단
    if not _scenario_has_meaningful_action(sc):
        return None, dropped_wl, dropped_seq, 1
    return sc, dropped_wl, dropped_seq, 0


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


# ── 6c. 시나리오 확장 (pattern clone + data variation) ───────────────────
# 1차 (data variation): fill step 의 input 값을 happy/empty/special 로 분기 → +N
# 2차 (pattern clone): targetRef 노드와 같은 (page, category, purpose) sibling 으로 swap → +N
# 검증된 시나리오만 대상. 확장 결과도 schema/시퀀스 룰 그대로 통과.
EXPAND_MAX_SIBLINGS_PER_SCENARIO = 2
EXPAND_MAX_VARIANTS_PER_SCENARIO = 2
# 24 라운드 × (2 sibling + 2 variant) 이론 최대 ~120. 실효치 50-70 예상.
# cap 60 = 24 원본 + 약 36 expansion 여유. 초과 시 원본 우선 보존.
EXPAND_TOTAL_CAP = 60

# 검색 input vs 일반 input 구분. category=="search" 면 검색용 데이터.
_DATA_VARIANTS_SEARCH = (
    {"label": "empty", "value": ""},
    {"label": "korean", "value": "한국어 검색"},
)
_DATA_VARIANTS_DEFAULT = (
    {"label": "empty", "value": ""},
    {"label": "special", "value": "<\"&>"},
)


def _scenario_primary_node(scenario: dict) -> Optional[str]:
    """시나리오의 첫 번째 targetRef.nodeId — sibling 패턴 복제의 기준점."""
    for st in (scenario.get("steps") or []):
        if not isinstance(st, dict):
            continue
        ref = st.get("targetRef")
        if isinstance(ref, dict) and ref.get("nodeId"):
            return ref["nodeId"]
    return None


def _find_pattern_siblings(
    primary_nid: str,
    node_index: dict[str, dict],
    *,
    max_count: int = EXPAND_MAX_SIBLINGS_PER_SCENARIO,
) -> list[str]:
    """같은 (page, category, purpose) 의 다른 nodeId 들 — 동일 패턴 형제."""
    info = node_index.get(primary_nid)
    if not info:
        return []
    category = info.get("category", "")
    purpose = info.get("purpose", "")
    page_path = info.get("pagePath", "")
    if not category:
        return []
    out: list[str] = []
    for nid, other in node_index.items():
        if nid == primary_nid:
            continue
        if other.get("pagePath") != page_path:
            continue
        if other.get("category") != category:
            continue
        # purpose 가 있는 경우 같은 purpose 만 (없으면 category 일치만)
        if purpose and other.get("purpose") != purpose:
            continue
        # qualified 형식 (':' 포함) 우선
        if ":" not in nid:
            continue
        out.append(nid)
        if len(out) >= max_count:
            break
    return out


def _swap_node_in_step(step: dict, old_nid: str, new_nid: str) -> dict:
    """step 안의 targetRef.nodeId / assertion.targetRef.nodeId 를 swap."""
    import copy
    new_step = copy.deepcopy(step)
    ref = new_step.get("targetRef")
    if isinstance(ref, dict) and ref.get("nodeId") == old_nid:
        ref["nodeId"] = new_nid
    ass = new_step.get("assertion")
    if isinstance(ass, dict):
        aref = ass.get("targetRef")
        if isinstance(aref, dict) and aref.get("nodeId") == old_nid:
            aref["nodeId"] = new_nid
    return new_step


# ── URL assertion / signal rewrite (sibling clone 보정) ───────────────────
# sibling clone 시 node 만 swap 하면 원본의 toContainURL / urlChanged.urlContains
# 같은 URL 검증이 새 노드의 실제 targetUrl 과 맞지 않아 항상 fail 됨.
# 이 함수는 step 의 URL 류 assertion / signal value 를 sibling 의 targetUrl host
# 로 rewrite 한다. (호스트만 추출해 substring 검증 의도 보존)

def _extract_host(url: str | None) -> str | None:
    """url → hostname. 잘못된 입력은 None."""
    if not url or not isinstance(url, str):
        return None
    try:
        h = urlparse(url).hostname
    except Exception:
        return None
    return h or None


_URL_ATTR_NAMES = {"href", "src", "data-href", "data-url", "action"}


def _rewrite_url_in_step(
    step: dict,
    old_host: str | None,
    new_host: str | None,
    *,
    old_target_url: str | None = None,
    new_target_url: str | None = None,
) -> None:
    """URL 류 assertion / expectedSignals 의 value 를 new host/path 로 in-place rewrite.

    Rule:
      - matcher toHaveURL / toContainURL: assertion.value 가 문자열이면 rewrite
      - matcher toHaveAttribute: attribute 가 href/src/data-href/data-url/action 중 하나면 rewrite
      - expectedSignals[*].urlContains / popupUrlContains: value 가 문자열이면 rewrite
      - Rewrite 우선순위:
        1. full old_target_url 이 value 안에 포함 → new_target_url 로 교체 (정확, path 까지)
        2. old_host 가 value 안에 포함 → new_host 로 교체 (host 만)
        3. 그 외 → value 통째로 new_host 로 교체 (보수적, hallucinated 대응)

    P0-1.5 확장:
      - toHaveAttribute matcher 추가 (EXTNAV-002 같은 href contains 패턴 차단)
      - full URL 매칭 우선 (CONT-001 같은 같은 host 다른 path 케이스 정확 처리)
    """
    if not new_host or not isinstance(step, dict):
        return

    def _strip_scheme(u: str) -> str:
        if u.startswith("https://"):
            return u[8:]
        if u.startswith("http://"):
            return u[7:]
        return u

    def _rewrite(v: str) -> str:
        if not isinstance(v, str) or not v:
            return v
        # 1. full URL 매칭 우선 (path 포함 정확 치환)
        if old_target_url and new_target_url:
            if old_target_url in v:
                return v.replace(old_target_url, new_target_url)
            # scheme 없이 저장된 value (e.g. "www.naver.com/policy/...") 대응
            old_no_scheme = _strip_scheme(old_target_url)
            new_no_scheme = _strip_scheme(new_target_url)
            if old_no_scheme and old_no_scheme in v:
                return v.replace(old_no_scheme, new_no_scheme)
        # 2. host 매칭
        if old_host and old_host in v:
            return v.replace(old_host, new_host)
        # 3. fallback — value 전체 교체
        return new_host

    ass = step.get("assertion")
    if isinstance(ass, dict):
        matcher = ass.get("matcher")
        # URL matcher 들
        if matcher in ("toHaveURL", "toContainURL"):
            if isinstance(ass.get("value"), str):
                ass["value"] = _rewrite(ass["value"])
            values = ass.get("values")
            if isinstance(values, list):
                ass["values"] = [
                    (_rewrite(x) if isinstance(x, str) else x) for x in values
                ]
        # toHaveAttribute 도 URL 류 attribute 면 rewrite
        elif matcher == "toHaveAttribute":
            attr = (
                ass.get("attributeName")
                or ass.get("attribute")
                or ass.get("name")
                or ""
            ).lower()
            if attr in _URL_ATTR_NAMES:
                if isinstance(ass.get("value"), str):
                    ass["value"] = _rewrite(ass["value"])

    signals = step.get("expectedSignals")
    if isinstance(signals, list):
        for sig in signals:
            if not isinstance(sig, dict):
                continue
            t = sig.get("type")
            if t in ("urlChanged", "urlChangedOptional", "popupUrlContains"):
                if isinstance(sig.get("urlContains"), str):
                    sig["urlContains"] = _rewrite(sig["urlContains"])


def _clone_scenario_swap_node(
    scenario: dict,
    old_nid: str,
    new_nid: str,
    suffix: str,
    *,
    old_target_url: str | None = None,
    new_target_url: str | None = None,
    old_text: str | None = None,
    new_text: str | None = None,
) -> dict:
    """nodeId 를 swap 한 시나리오 복제. scenarioId / title 에 suffix 추가.

    URL assertion / signal 도 sibling 의 targetUrl host 로 rewrite (P0-1/1.5).
    이게 없으면 sibling 의 실제 navigation 결과와 assertion 이 불일치해 항상 fail.

    P2 — title/description 에 old node text 가 substring 으로 나타나면 new text 로
    치환. 모델이 만든 title 이 노드 text 와 무관한 hallucination 이면 치환 미스 가능
    (그땐 그대로 두고 suffix 만 추가).
    """
    import copy
    clone = copy.deepcopy(scenario)

    old_host = _extract_host(old_target_url)
    new_host = _extract_host(new_target_url)

    # nodeId swap + URL assertion/signal rewrite (preconditions + steps 모두)
    # P0-1.5: full URL 까지 같이 전달 → 같은 host 다른 path 도 정확 치환.
    new_pre = []
    for st in (clone.get("preconditions") or []):
        if isinstance(st, dict):
            swapped = _swap_node_in_step(st, old_nid, new_nid)
            _rewrite_url_in_step(
                swapped, old_host, new_host,
                old_target_url=old_target_url, new_target_url=new_target_url,
            )
            new_pre.append(swapped)
    new_steps = []
    for st in (clone.get("steps") or []):
        if isinstance(st, dict):
            swapped = _swap_node_in_step(st, old_nid, new_nid)
            _rewrite_url_in_step(
                swapped, old_host, new_host,
                old_target_url=old_target_url, new_target_url=new_target_url,
            )
            new_steps.append(swapped)
    clone["preconditions"] = new_pre
    clone["steps"] = new_steps
    # id 변경 — dedup 키 충돌 방지
    sid = clone.get("scenarioId") or ""
    clone["scenarioId"] = (sid + f"-{suffix}")[:50]
    # P2 — title/description 의 old node text 치환 (substring 매칭)
    # 모델이 만든 title 형식이 보통 "/{path} / '{text}' {action}" 라서 substring
    # 치환이 잘 동작. text 가 너무 짧거나 (<2 chars) 흔한 단어면 false-positive
    # 우려로 skip.
    title = clone.get("title") or ""
    description = clone.get("description") or ""
    if old_text and new_text and len(old_text) >= 2 and old_text != new_text:
        if old_text in title:
            title = title.replace(old_text, new_text)
        if old_text in description:
            description = description.replace(old_text, new_text)
            clone["description"] = description[:500]
    clone["title"] = (title + f" [{suffix}]")[:150]
    # tags 에 표식 추가
    tags = clone.get("tags") or []
    if isinstance(tags, list):
        clone["tags"] = (tags + [f"@expanded_{suffix.lower()}"])[:30]
    return clone


def _find_fill_step(scenario: dict) -> tuple[int, Optional[dict]]:
    """첫 fill step 위치/객체 반환. 없으면 (-1, None)."""
    for i, st in enumerate(scenario.get("steps") or []):
        if isinstance(st, dict) and st.get("type") == "fill":
            return i, st
    return -1, None


def _variant_set_for(category: str) -> tuple[dict, ...]:
    return _DATA_VARIANTS_SEARCH if category == "search" else _DATA_VARIANTS_DEFAULT


_VALUE_TEMPLATE_RE = re.compile(r"^\$\{data\.([a-zA-Z_][\w]*)\}$")


def _clone_scenario_with_variant(
    scenario: dict,
    step_index: int,
    variant: dict,
    suffix: str,
) -> dict:
    """fill step 의 input.value 를 variant 값으로 치환한 복제.

    D fix — 다음 3곳을 동시 갱신해 step / data / assertion 정합성 보장:
      1) step.input.value (직접 입력값)
      2) step.input.valueTemplate 이 ${data.X} 패턴이면 data[X] 도 동일하게 갱신
         (executor 가 valueTemplate 우선 평가하는 경로 호환)
      3) 같은 nodeId 를 가리키는 후속 expect.toHaveValue/toContainText assertion
         의 value 도 갱신 (안 하면 expect 가 항상 fail).
    """
    import copy
    clone = copy.deepcopy(scenario)
    steps = clone.get("steps") or []
    if step_index < 0 or step_index >= len(steps):
        return clone
    step = steps[step_index]
    inp = step.get("input")
    if not isinstance(inp, dict):
        inp = {}
        step["input"] = inp
    new_value = variant.get("value", "")
    inp["value"] = new_value

    # data dict 보강
    data = clone.get("data")
    if not isinstance(data, dict):
        data = {}
        clone["data"] = data
    data.setdefault("variantLabel", variant.get("label", suffix))

    # (2) input.valueTemplate 이 ${data.X} 면 data[X] 도 갱신
    template = inp.get("valueTemplate")
    if isinstance(template, str):
        m = _VALUE_TEMPLATE_RE.match(template.strip())
        if m:
            data[m.group(1)] = new_value

    # (3) 같은 nodeId 의 후속 expect assertion value 갱신
    step_nid = (step.get("targetRef") or {}).get("nodeId") if isinstance(step.get("targetRef"), dict) else None
    if step_nid:
        for s in steps:
            if not isinstance(s, dict) or s.get("type") != "expect":
                continue
            assertion = s.get("assertion")
            if not isinstance(assertion, dict):
                continue
            matcher = assertion.get("matcher")
            if matcher not in {"toHaveValue", "toContainText", "toHaveText"}:
                continue
            ref = assertion.get("targetRef") or {}
            if isinstance(ref, dict) and ref.get("nodeId") == step_nid:
                assertion["value"] = new_value

    # id / title — dedup 충돌 방지
    sid = clone.get("scenarioId") or ""
    clone["scenarioId"] = (sid + f"-{suffix}")[:50]
    title = clone.get("title") or ""
    clone["title"] = (title + f" [{variant.get('label', suffix)}]")[:150]
    tags = clone.get("tags") or []
    if isinstance(tags, list):
        clone["tags"] = (tags + [f"@variant_{variant.get('label', suffix).lower()}"])[:30]
    return clone


def expand_scenarios(
    scenarios: list[dict],
    analysis: dict,
    *,
    total_cap: int = EXPAND_TOTAL_CAP,
) -> tuple[list[dict], dict[str, int]]:
    """검증 통과한 시나리오를 sibling clone + data variant 로 확장.

    원본 순서 보존 → sibling clone 추가 → data variant 추가. 각 cap 적용.
    Returns: (확장된 list, info: {originals, siblings_added, variants_added, total})
    """
    node_index = _build_node_index(analysis or {})
    # 원본이 이미 cap 이상이면 expansion 자체 skip (assemble_suite 가 limit 후 호출 가정)
    if len(scenarios) >= total_cap:
        return list(scenarios)[:total_cap], {
            "originals": len(scenarios),
            "siblings_added": 0,
            "variants_added": 0,
            "total": min(len(scenarios), total_cap),
        }
    expanded: list[dict] = list(scenarios)
    siblings_added = 0
    variants_added = 0

    # 1) Pattern clone (sibling swap)
    for sc in scenarios:
        if len(expanded) >= total_cap:
            break
        primary_nid = _scenario_primary_node(sc)
        if not primary_nid:
            continue
        siblings = _find_pattern_siblings(primary_nid, node_index)
        # P0-1: assertion URL rewrite 를 위해 original 의 targetUrl(or href) 조회
        primary_info = node_index.get(primary_nid) or {}
        old_target_url = primary_info.get("targetUrl") or primary_info.get("href") or None
        old_text = primary_info.get("text") or None  # P2 — title 치환용
        for i, sibling_nid in enumerate(siblings):
            if len(expanded) >= total_cap:
                break
            sibling_info = node_index.get(sibling_nid) or {}
            new_target_url = sibling_info.get("targetUrl") or sibling_info.get("href") or None
            new_text = sibling_info.get("text") or None  # P2 — title 치환용
            clone = _clone_scenario_swap_node(
                sc, primary_nid, sibling_nid, suffix=f"S{i + 1}",
                old_target_url=old_target_url,
                new_target_url=new_target_url,
                old_text=old_text,
                new_text=new_text,
            )
            expanded.append(clone)
            siblings_added += 1

    # 2) Data variation (fill step 의 input 값 분기)
    for sc in list(expanded):  # 원본 + sibling clone 모두 대상
        if len(expanded) >= total_cap:
            break
        idx, fill_step = _find_fill_step(sc)
        if fill_step is None:
            continue
        # fill step 의 target category 로 variant set 결정
        ref_nid = (fill_step.get("targetRef") or {}).get("nodeId") if isinstance(
            fill_step.get("targetRef"), dict
        ) else None
        target_info = node_index.get(ref_nid) if ref_nid else None
        category = (target_info or {}).get("category", "")
        variants = _variant_set_for(category)
        for j, variant in enumerate(variants[:EXPAND_MAX_VARIANTS_PER_SCENARIO]):
            if len(expanded) >= total_cap:
                break
            clone = _clone_scenario_with_variant(
                sc, idx, variant, suffix=f"D{j + 1}"
            )
            expanded.append(clone)
            variants_added += 1

    info = {
        "originals": len(scenarios),
        "siblings_added": siblings_added,
        "variants_added": variants_added,
        "total": len(expanded),
    }
    return expanded, info


def assemble_suite(
    scenarios: list[dict],
    analysis: dict,
    summary: dict,
) -> dict:
    """라운드별로 누적된 scenario 들을 backend contract 부합 suite 로 조립.

    - dedup 적용
    - expansion (sibling clone + data variant) 적용
    - 상위 EXPAND_TOTAL_CAP 개로 제한
    - suiteId/title/description/analysisContext/environment/defaults 보강
    """
    cleaned = dedup_scenarios([sc for sc in scenarios if isinstance(sc, dict)])
    cleaned = limit_scenarios(cleaned)  # 원본은 12개 cap 유지
    # 확장 단계
    expanded, exp_info = expand_scenarios(cleaned, analysis or {})
    logger.info(
        "expand_scenarios: originals=%d siblings_added=%d variants_added=%d total=%d cap=%d",
        exp_info["originals"], exp_info["siblings_added"],
        exp_info["variants_added"], exp_info["total"], EXPAND_TOTAL_CAP,
    )
    # 확장 결과에도 dedup_scenarios 재적용 — step signature 키가 variant 의 fill.value /
    # expect.value 차이를 보존하므로 D1/D2 안전. category 라벨만 다른 hallucinated dup
    # (예: capture_compare/regression 동일 step 쌍) 과 sibling clone 끼리 우연히 signature
    # 충돌하는 경우 (예: contentDiscovery 클론이 externalNavigation 원본과 동일 URL 검증)
    # 도 함께 제거.
    final = dedup_scenarios(expanded)
    suite: dict = {"scenarios": final[:EXPAND_TOTAL_CAP]}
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
        return None, {"dropped_whitelist": 0, "dropped_sequence": 0, "dropped_no_action": 0}
    art_map = node_artifact_map(analysis or {})
    eligible = eligible_node_ids(analysis or {})
    valid_nodes = _analysis_valid_node_ids(analysis or {})
    node_index = _build_node_index(analysis or {})
    base_url = _resolve_base_url(summary or {}, analysis or {})
    cleaned, d_wl, d_seq, d_noaction = _clean_one_scenario(
        scenario, art_map, eligible, valid_nodes, node_index, base_url
    )
    return cleaned, {
        "dropped_whitelist": d_wl,
        "dropped_sequence": d_seq,
        "dropped_no_action": d_noaction,
    }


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
    n_dropped_no_action = 0
    for sc in raw_scenarios:
        cleaned, d_wl, d_seq, d_noaction = _clean_one_scenario(
            sc, art_map, eligible, valid_nodes, node_index, base_url
        )
        n_dropped_steps += d_wl
        n_dropped_sequence += d_seq
        n_dropped_no_action += d_noaction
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
    info["n_dropped_no_action"] = n_dropped_no_action
    info["n_eligible_nodes"] = len(eligible)
    info["n_valid_nodes"] = len(valid_nodes)
    info["n_artifact_map_keys"] = len(art_map)
    info["n_node_index"] = len(node_index)

    _fill_suite_meta(suite, analysis, summary)
    _fill_analysis_context(suite, analysis, summary)
    _fill_environment(suite, summary, analysis)
    _fill_defaults(suite)

    return suite, info
