"""orchestrator — summary/brief → 라운드별 vLLM generate (LoRA) → normalize → backend suite.

worker.py 가 호출하는 유일한 진입점:
    suite, model_used, stats = generate_scenarios(summary, brief, user_prompt=...)

흐름:
  1. preprocess: summary/brief → 학습 분포 정합 compact-input
  2. 카테고리 로테이션 라운드 루프 (max 8 라운드)
     - 라운드 사이 budget 측정 → 임계치 도달 시 조기 종료
     - 라운드별 prompt: scenario_count=1 + target_category + 누적 시나리오 요약
     - guided_decoding = scenarios maxItems=1 사본 → 모델이 자연 종료
     - 라운드 결과: 단일 scenario object → backend 검증 규칙 미러링으로 step drop
     - 통과 시 누적
  3. assemble_suite: dedup + limit + contract 필드 보강

stats: 라운드 누적 정보 + 마지막 라운드의 finish_reason
"""
from __future__ import annotations

import logging
import os
import time
from collections import Counter
from typing import Any

from . import model_runtime as runtime
from .model_normalize import (
    assemble_suite,
    extract_single_scenario,
    normalize_scenario,
)
from .model_preprocess import (
    compact_analysis,
    compact_site_summary,
    eligible_node_ids,
    infer_facet,
    infer_site_name,
    valid_node_ids_per_page,
)
from .model_prompts import build_chat_messages, render_prompt

logger = logging.getLogger(__name__)

DEFAULT_TARGET_SCENARIO_COUNT = 24
MAX_TARGET_SCENARIO_COUNT = 24

# 라운드별 (카테고리, preferred matcher) 로테이션 — 24 라운드.
# 12 카테고리 × 2 pass, 각 pass 마다 다른 matcher 강조해 assertion 다양성 확보.
# matcher 는 soft hint — 모델이 카테고리 정합성을 위해 다른 matcher 를 골라도 OK.
ROUND_PLAN: tuple[tuple[str, str], ...] = (
    # Pass 1 — 안정 카테고리부터, visible/url 위주
    ("smoke",              "toBeVisible"),
    ("contentDiscovery",   "toContainURL"),
    ("regression",         "toContainText"),
    ("form_fill",          "toHaveValue"),
    ("data_variable",      "toHaveValue"),
    ("e2e",                "toContainURL"),
    ("press_key",          "toContainURL"),
    ("authSensitive",      "toContainURL"),
    ("select_check",       "textOrAriaStateChanged"),
    ("capture_compare",    "toBeVisible"),
    ("externalNavigation", "toContainURL"),
    ("deferredDynamic",    "textOrAriaStateChanged"),
    # Pass 2 — 같은 카테고리 다른 matcher 강조
    ("smoke",              "toHaveText"),
    ("contentDiscovery",   "toHaveAttribute"),
    ("regression",         "toHaveCountGreaterThan"),
    ("form_fill",          "textOrAriaStateChanged"),
    ("data_variable",      "toContainText"),
    ("e2e",                "toBeVisible"),
    ("press_key",          "toBeVisible"),
    ("authSensitive",      "toBeVisible"),
    ("select_check",       "toHaveAttribute"),
    ("capture_compare",    "toHaveText"),
    ("externalNavigation", "toHaveAttribute"),
    ("deferredDynamic",    "toBeVisible"),
)

# backward-compat 별칭 (외부 참조용)
CATEGORY_ROTATION = tuple(cat for cat, _ in ROUND_PLAN)

# 라운드당 출력 토큰 cap. 단일 시나리오는 보통 600~1500 token 으로 충분.
# 이전 분석: 정상 라운드 평균 605 token. 1 scenario 강제 시 2000 token cap 면 안전마진 3배.
PER_ROUND_MAX_TOKENS = 2000
# 다음 라운드 진입 전 최소 헤드룸 — 이보다 작으면 조기 종료.
ROUND_SAFETY_FLOOR = 1000


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


def _target_scenario_count(eligible_total: int) -> int:
    requested = _int_env("TARGET_SCENARIO_COUNT", DEFAULT_TARGET_SCENARIO_COUNT)
    requested = max(1, min(MAX_TARGET_SCENARIO_COUNT, requested))
    if eligible_total > 0:
        return max(1, min(requested, eligible_total))
    return requested


def _clamp_max_tokens(prompt_tokens: int, requested: int) -> int:
    """prompt + max_tokens 가 max_model_len 을 넘지 않도록 동적 축소.

    vLLM 은 prompt_tokens + max_tokens > max_model_len 일 때 즉시 reject 하므로
    안전 범위 안으로 클램프.
    """
    hard_cap = min(runtime.MAX_NEW_TOKENS, requested)
    head_room = runtime.VLLM_MAX_MODEL_LEN - prompt_tokens - runtime.GENERATION_SAFETY_MARGIN
    if head_room <= 0:
        logger.warning(
            "prompt too long: prompt_tokens=%d max_model_len=%d head_room=%d <= 0; "
            "using minimal max_tokens=1",
            prompt_tokens, runtime.VLLM_MAX_MODEL_LEN, head_room,
        )
        return 1
    return min(hard_cap, head_room)


def _build_round_sampling(prompt_tokens: int, requested_max: int) -> tuple[Any, int]:
    from vllm import SamplingParams
    guided = runtime.get_single_scenario_guided_params()
    extras: dict[str, Any] = {}
    if guided is not None:
        extras["guided_decoding"] = guided
    max_tokens = _clamp_max_tokens(prompt_tokens, requested_max)
    sp = SamplingParams(
        temperature=runtime.INFER_TEMPERATURE,
        top_p=runtime.INFER_TOP_P,
        max_tokens=max_tokens,
        stop=["<|im_end|>", "<|endoftext|>"],
        **extras,
    )
    return sp, max_tokens


def _safe_text(value: Any) -> str:
    """prompt 안전화 — 줄바꿈/큰따옴표/제어문자 제거."""
    s = str(value or "")
    # 큰따옴표/줄바꿈/탭 제거 — prompt 인용 안의 escape 안 된 quote 가 ambiguous 출력 유도
    s = s.replace('"', "'").replace("\n", " ").replace("\r", " ").replace("\t", " ")
    # 다중 공백 정리
    s = " ".join(s.split())
    return s


def _summary_of_scenarios(scenarios: list[dict]) -> list[tuple[str, str, str]]:
    out: list[tuple[str, str, str]] = []
    for sc in scenarios:
        if not isinstance(sc, dict):
            continue
        out.append((
            _safe_text(sc.get("scenarioId")),
            _safe_text(sc.get("title")),
            _safe_text(sc.get("category")),
        ))
    return out


def _collect_used_node_ids(scenarios: list[dict]) -> list[str]:
    """누적 시나리오들에서 사용한 targetRef.nodeId 셋을 정렬 리스트로.

    다음 라운드 prompt 의 [ALREADY USED NODE IDS] 에 노출 → 모델이 미사용 노드 선호 유도.
    """
    seen: set[str] = set()
    for sc in scenarios:
        if not isinstance(sc, dict):
            continue
        for st in (sc.get("preconditions") or []) + (sc.get("steps") or []):
            if not isinstance(st, dict):
                continue
            ref = st.get("targetRef") or {}
            if isinstance(ref, dict):
                nid = ref.get("nodeId")
                if isinstance(nid, str) and nid:
                    seen.add(nid)
            ass = st.get("assertion") or {}
            if isinstance(ass, dict):
                aref = ass.get("targetRef") or {}
                if isinstance(aref, dict):
                    nid = aref.get("nodeId")
                    if isinstance(nid, str) and nid:
                        seen.add(nid)
    return sorted(seen)


def generate_scenarios(
    summary: dict,
    brief: dict,
    user_prompt: str = "",
) -> tuple[dict, str, dict[str, Any]]:
    """end-to-end 추론 (라운드 루프).

    Args:
        summary : site-wide site-summary.json (interface-spec.md §2-2)
        brief   : multi-page analysis-summary.json (SQS body 'bref_s3_url' 의 내용)
        user_prompt : (선택) redis qa:user-prompt:{job_id} 텍스트

    Returns:
        (suite_dict, model_label, stats)
        suite_dict 는 interface-spec.md §2-4 의 result 본문 (suiteId/title/.../scenarios).
        라운드 전부 실패 시 RuntimeError 발생 (worker 가 분류).
    """
    if not runtime.is_model_loaded():
        raise RuntimeError("model not loaded")

    t0 = time.time()

    # 1. preprocess — 학습 분포 정합 (multi-page compact-input)
    css = compact_site_summary(summary or {})
    can = compact_analysis(brief or {}, summary or {})
    facet = infer_facet(summary or {})
    site = infer_site_name(summary or {}, brief or {})
    eligible_total = len(eligible_node_ids(brief or {}))
    target_scenario_count = _target_scenario_count(eligible_total)
    node_whitelist = valid_node_ids_per_page(brief or {})

    pages = can.get("pages") or []
    total_cands = sum(len(p.get("cands") or []) for p in pages)
    total_eligible_cands = sum(
        1 for p in pages for c in (p.get("cands") or []) if c.get("e")
    )
    n_whitelist_pages = len(node_whitelist)
    n_whitelist_nodes = sum(len(v) for v in node_whitelist.values())
    logger.info(
        "preprocess: site=%s facet=%s pages_kept=%d/%d total_cands=%d eligible_cands=%d "
        "eligible_full_nodes=%d target_scenarios=%d whitelist_pages=%d whitelist_nodes=%d "
        "css_keys=%s",
        site, facet, can.get("n_kept_pages", 0), can.get("n_total_pages", 0),
        total_cands, total_eligible_cands, eligible_total, target_scenario_count,
        n_whitelist_pages, n_whitelist_nodes,
        sorted((css or {}).keys()),
    )

    # 2. 라운드 루프 — 카테고리 로테이션
    llm = runtime.get_llm()
    lora_req = runtime.get_lora_request()
    tokenizer = runtime.get_tokenizer()

    accumulated: list[dict] = []
    rounds_total = min(target_scenario_count, len(ROUND_PLAN))
    tokens_consumed = 0  # 누적 출력 토큰
    last_finish_reason: str | None = None
    last_inference_sec = 0.0
    rounds_attempted = 0
    rounds_succeeded = 0
    rounds_truncated = 0
    rounds_parse_failed = 0
    rounds_dropped_empty = 0

    for idx in range(rounds_total):
        category, matcher_hint = ROUND_PLAN[idx]
        remaining_budget = runtime.MAX_NEW_TOKENS - tokens_consumed
        if remaining_budget < ROUND_SAFETY_FLOOR:
            logger.info(
                "round %d/%d: budget exhausted (used=%d remaining=%d < floor=%d) — stop early",
                idx + 1, rounds_total, tokens_consumed, remaining_budget, ROUND_SAFETY_FLOOR,
            )
            break

        rounds_attempted += 1
        per_round_max = min(PER_ROUND_MAX_TOKENS, remaining_budget - 256)

        # 2-1. prompt 빌드
        messages = build_chat_messages(
            site=site, facet=facet,
            compact_site_summary=css, compact_analysis=can,
            user_note=user_prompt or "",
            scenario_count=1,
            node_whitelist=node_whitelist,
            target_category=category,
            target_matcher=matcher_hint,
            existing_summaries=_summary_of_scenarios(accumulated),
            used_node_ids=_collect_used_node_ids(accumulated),
        )
        prompt = render_prompt(tokenizer, messages)
        prompt_tokens = len(tokenizer.encode(prompt, add_special_tokens=False))

        # 2-2. sampling
        sampling, eff_max = _build_round_sampling(prompt_tokens, per_round_max)
        logger.info(
            "round %d/%d category=%s matcher=%s: prompt_tokens=%d eff_max=%d "
            "(budget_used=%d/%d)",
            idx + 1, rounds_total, category, matcher_hint, prompt_tokens, eff_max,
            tokens_consumed, runtime.MAX_NEW_TOKENS,
        )

        # 2-3. vLLM generate
        t1 = time.time()
        outputs = llm.generate([prompt], sampling, lora_request=lora_req)
        round_sec = time.time() - t1
        last_inference_sec += round_sec

        if not outputs or not outputs[0].outputs:
            logger.warning("round %d: vLLM returned empty outputs", idx + 1)
            continue
        completion = outputs[0].outputs[0]
        raw_text = completion.text or ""
        round_tokens = len(completion.token_ids or [])
        finish_reason = getattr(completion, "finish_reason", None)
        last_finish_reason = finish_reason
        tokens_consumed += round_tokens

        truncated = finish_reason == "length"
        if truncated:
            rounds_truncated += 1
            head = (raw_text[:600] or "").replace("\n", "\\n")
            tail = (raw_text[-300:] or "").replace("\n", "\\n")
            logger.warning(
                "round %d truncated: %.1fs tokens=%d/%d finish=length raw_chars=%d",
                idx + 1, round_sec, round_tokens, eff_max, len(raw_text),
            )
            logger.warning("round %d raw[head]: %s", idx + 1, head)
            logger.warning("round %d raw[tail]: %s", idx + 1, tail)
        else:
            logger.info(
                "round %d done: %.1fs tokens=%d finish=%s raw_chars=%d raw[:300]=%s",
                idx + 1, round_sec, round_tokens, finish_reason, len(raw_text),
                (raw_text[:300] or "").replace("\n", "\\n"),
            )

        # 2-4. 단일 scenario 추출
        scenario = extract_single_scenario(raw_text)
        if scenario is None:
            rounds_parse_failed += 1
            logger.warning(
                "round %d category=%s: failed to extract scenario from raw output",
                idx + 1, category,
            )
            continue

        # 2-5. backend 검증 미러링 (whitelist + 시퀀스 + action-step 규칙)
        cleaned, drop_info = normalize_scenario(scenario, brief or {}, summary or {})
        if cleaned is None:
            rounds_dropped_empty += 1
            logger.warning(
                "round %d category=%s: all steps dropped "
                "(whitelist=%d sequence=%d no_action=%d) — skipping",
                idx + 1, category,
                drop_info.get("dropped_whitelist", 0),
                drop_info.get("dropped_sequence", 0),
                drop_info.get("dropped_no_action", 0),
            )
            continue

        actual_cat = cleaned.get("category") or ""
        logger.info(
            "round %d category=%s -> kept (actual=%s, steps=%d, dropped wl=%d seq=%d noact=%d)",
            idx + 1, category, actual_cat, len(cleaned.get("steps") or []),
            drop_info.get("dropped_whitelist", 0),
            drop_info.get("dropped_sequence", 0),
            drop_info.get("dropped_no_action", 0),
        )
        accumulated.append(cleaned)
        rounds_succeeded += 1

    # 3. 최종 조립
    if not accumulated:
        raise RuntimeError(
            "MODEL_OUTPUT_NO_VALID_SCENARIOS: "
            f"rounds_attempted={rounds_attempted} "
            f"parse_failed={rounds_parse_failed} "
            f"dropped_empty={rounds_dropped_empty} "
            f"truncated={rounds_truncated}"
        )

    suite = assemble_suite(accumulated, brief or {}, summary or {})
    final_scenarios = suite.get("scenarios") or []
    cat_dist = dict(Counter(
        sc.get("category") for sc in final_scenarios if isinstance(sc, dict)
    ))
    logger.info(
        "final suite: n_scenarios=%d category_distribution=%s "
        "tokens_consumed=%d/%d rounds (attempted=%d succeeded=%d truncated=%d "
        "parse_failed=%d dropped_empty=%d)",
        len(final_scenarios), cat_dist,
        tokens_consumed, runtime.MAX_NEW_TOKENS,
        rounds_attempted, rounds_succeeded, rounds_truncated,
        rounds_parse_failed, rounds_dropped_empty,
    )

    stats: dict[str, Any] = {
        "inference_seconds": round(last_inference_sec, 2),
        "total_seconds": round(time.time() - t0, 2),
        "tokens_generated": tokens_consumed,
        "max_new_tokens": runtime.MAX_NEW_TOKENS,
        "target_scenario_count": target_scenario_count,
        "rounds_total": rounds_total,
        "rounds_attempted": rounds_attempted,
        "rounds_succeeded": rounds_succeeded,
        "rounds_truncated": rounds_truncated,
        "rounds_parse_failed": rounds_parse_failed,
        "rounds_dropped_empty": rounds_dropped_empty,
        "n_scenarios_out": len(final_scenarios),
        "category_distribution": cat_dist,
        "finish_reason": last_finish_reason,
    }
    return suite, runtime.get_model_label(), stats
