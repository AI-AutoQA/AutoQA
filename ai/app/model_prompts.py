"""학습 프롬프트 정확히 복제 — v3/scripts/v3_build_sft_jsonl.py 와 byte-단위 동일.

학습 정합성이 추론 품질을 결정한다. SYSTEM_TEXT / CONTRACT_BLOCK / INSTRUCTION 텍스트는
한 글자도 바꾸면 안 됨. 입력 슬롯만 동적으로 채움.

사용자 추가 요청(redis qa:user-prompt:{job_id}) 은 학습에 없던 신호이므로
[USER NOTE] 섹션으로 약하게 부가 — 너무 강한 조건은 모델이 학습 분포를 벗어남.
"""
from __future__ import annotations

import json
import logging
from typing import Any

logger = logging.getLogger(__name__)


# v3_build_sft_jsonl.py:64-70 동일
SYSTEM_TEXT = (
    "You are a senior web QA engineer who generates production-quality QA scenario suites "
    "for Playwright automation. Output a single valid JSON object only. Use only whitelisted "
    "step types, matchers, capture kinds, signals. All nodeId references must come from the "
    "provided input. Use only autoScenarioEligible=true candidates for action steps. "
    "preconditions[0].url must match target nodeId's page path."
)

# v3_build_sft_jsonl.py:105-116 동일
CONTRACT_BLOCK = (
    "[CONTRACT]\n"
    "Step types (12): goto, fill, click, expect, capture, scroll, scrollToElement, "
    "waitFor, select, check, uncheck, press\n"
    "Matchers (13): toHaveURL, toContainURL, toBeVisible, toBeHidden, toHaveText, "
    "toContainText, toHaveValue, toHaveAttribute, toHaveCountGreaterThan, "
    "toChangeFromStored, textOrAriaStateChanged, toHaveScrollYLessThanOrEqual, toSatisfyAny\n"
    "Capture kinds (10): text, innerText, textContent, value, attribute, aria, "
    "screenshot, visible, url, scrollY\n"
    "Signals (8): urlChanged, urlChangedOptional, networkRequest, domChanged, "
    "domChangedOptional, scrollChanged, elementVisible, popupUrlContains"
)

# v3_build_sft_jsonl.py:57-62 의 4개 중 가장 명시적인 변형 채택 (단일 변형 — 추론 결정성)
INSTRUCTION_DEFAULT = (
    "Generate a comprehensive QA suite JSON object that strictly conforms to the contract "
    "whitelists. Output the suite only."
)

USER_NOTE_MAX_CHARS = 2000


def build_user_content(
    site: str,
    facet: str,
    compact_site_summary: dict,
    compact_analysis: dict,
    *,
    user_note: str = "",
    scenario_count: int | None = None,
    node_whitelist: dict[str, list[str]] | None = None,
    instruction: str = INSTRUCTION_DEFAULT,
    target_category: str | None = None,
    target_matcher: str | None = None,
    existing_summaries: list[tuple[str, str, str]] | None = None,
    used_node_ids: list[str] | None = None,
) -> str:
    """학습 시 user message 본문 (build_user_prompt 와 정확히 동일 구조).

    학습 build_user_prompt 출력:
      {CONTRACT_BLOCK}

      [FACET] {facet}
      [SITE] {site}

      [SITE-SUMMARY]
      {compact_site_summary_json}

      [ANALYSIS-SUMMARY]
      {compact_analysis_json}

      [INSTRUCTION] {instruction}

    추론 시 추가 섹션 (학습 분포에 없는 가벼운 augment):
      - [ALREADY GENERATED] : 라운드별 누적 시나리오 요약 (중복 회피용)
      - [GENERATION LIMIT]  : scenario_count + (옵션) target_category
    """
    ss = json.dumps(compact_site_summary, ensure_ascii=False, separators=(",", ":"))
    an = json.dumps(compact_analysis, ensure_ascii=False, separators=(",", ":"))

    parts = [
        f"{CONTRACT_BLOCK}\n\n",
        f"[FACET] {facet}\n",
        f"[SITE] {site}\n\n",
        f"[SITE-SUMMARY]\n{ss}\n\n",
        f"[ANALYSIS-SUMMARY]\n{an}\n\n",
        f"[INSTRUCTION] {instruction}",
    ]
    text = "".join(parts)

    if scenario_count is not None and scenario_count > 0:
        limit_lines = [
            "[GENERATION LIMIT]",
            f"Generate exactly {scenario_count} scenario"
            f"{'s' if scenario_count != 1 else ''}.",
            f"The scenarios array must contain no more than {scenario_count} item"
            f"{'s' if scenario_count != 1 else ''}.",
        ]
        if target_category:
            limit_lines.append(
                f"The scenario MUST have category=\"{target_category}\"."
            )
        else:
            limit_lines.append(
                "Prefer diverse categories when input evidence supports them."
            )
        if target_matcher:
            # soft hint — 라운드별 matcher 다양성 확보.
            # 모델이 카테고리 정합성 위해 다른 matcher 를 골라도 OK (강제 아님).
            limit_lines.append(
                f"For the primary assertion, prefer matcher=\"{target_matcher}\" "
                "when the chosen target supports it. Otherwise pick the matcher "
                "best fitting the evidence."
            )
        limit_lines.append(
            "After the final scenario, close the JSON object immediately."
        )
        text += "\n\n" + "\n".join(limit_lines)

    if existing_summaries:
        lines = [
            "[ALREADY GENERATED]",
            "These scenarios already exist in this suite. Do NOT duplicate. "
            "Choose a different angle/target.",
        ]
        for sid, title, category in existing_summaries:
            sid = (sid or "").strip()[:32]
            title = (title or "").strip()[:80]
            category = (category or "").strip()[:32]
            lines.append(f"- {sid} \"{title}\" ({category})")
        text += "\n\n" + "\n".join(lines)

    if used_node_ids:
        # 누적 사용 nodeId — 모델이 미사용 nodeId 우선 선택하도록 soft hint.
        # 토큰 비용 통제 위해 최대 40개까지만 노출.
        capped = list(used_node_ids)[:40]
        lines = [
            "[ALREADY USED NODE IDS]",
            "These nodeIds have already been used in earlier scenarios. "
            "Prefer different nodeIds where available to expand coverage.",
            ", ".join(capped),
        ]
        if len(used_node_ids) > 40:
            lines.append(f"(+{len(used_node_ids) - 40} more truncated)")
        text += "\n\n" + "\n".join(lines)

    if node_whitelist:
        # backend final-report.elements 와 동일 셋. 모델 출력의 targetRef.nodeId
        # 가 이 목록 밖이면 backend 가 'does not exist' E1 으로 reject.
        lines = [
            "[NODE-ID WHITELIST]",
            "Use ONLY these node numbers in targetRef.nodeId per page.",
            "Format: \"<page-artifact>:node-<num>\" (e.g., \"p001_anon_www_:node-162\").",
            "Any other num is rejected by the validator.",
        ]
        for artifact, nums in node_whitelist.items():
            if not nums:
                continue
            lines.append(f"- {artifact}: {', '.join(nums)}")
        text += "\n\n" + "\n".join(lines)

    if user_note:
        note = user_note.strip()[:USER_NOTE_MAX_CHARS]
        if note:
            text += f"\n\n[USER NOTE] {note}"

    return text


def build_chat_messages(
    site: str,
    facet: str,
    compact_site_summary: dict,
    compact_analysis: dict,
    *,
    user_note: str = "",
    scenario_count: int | None = None,
    node_whitelist: dict[str, list[str]] | None = None,
    target_category: str | None = None,
    target_matcher: str | None = None,
    existing_summaries: list[tuple[str, str, str]] | None = None,
    used_node_ids: list[str] | None = None,
) -> list[dict[str, str]]:
    """chat-format messages — tokenizer.apply_chat_template 입력용."""
    return [
        {"role": "system", "content": SYSTEM_TEXT},
        {
            "role": "user",
            "content": build_user_content(
                site, facet, compact_site_summary, compact_analysis,
                user_note=user_note,
                scenario_count=scenario_count,
                node_whitelist=node_whitelist,
                target_category=target_category,
                target_matcher=target_matcher,
                existing_summaries=existing_summaries,
                used_node_ids=used_node_ids,
            ),
        },
    ]


def render_prompt(tokenizer: Any, messages: list[dict[str, str]]) -> str:
    """학습 chat_template 적용 + assistant generation prompt 추가.

    enable_thinking=False : 학습 시 50% 비활성. 추론 시 think 출력을 막아 토큰 절약.
                            think 가 나와도 normalizer 가 <think>...</think> 제거.
    """
    try:
        text = tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
            enable_thinking=False,
        )
    except TypeError:
        # 일부 tokenizer 는 enable_thinking 인자 미지원
        text = tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
        )
    return text
