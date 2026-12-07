"""Puts the newest memory about something first.

A user overrides or retracts a memory by saying something newer ("never bring
up Jan again" after "went on a date with Jan"). The backend ranks by
relevance alone, so the server asks it for extra candidates, groups the ones
about the same thing, and orders each group newest first. A group sits where
its most relevant memory ranked, so recency never lifts a memory above a more
relevant one about something else. Nothing is dropped except by `top_k`.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Callable, Sequence

import numpy as np

# Measured with all-MiniLM-L6-v2: memories about the same thing (a date with
# Jan / never bring up Jan; blue / green as a favorite colour; Toronto /
# Montreal) score 0.45–0.75 against each other, unrelated ones 0.32 or less.
SAME_THING_SIMILARITY = 0.4
MAX_CANDIDATES = 30

Embed = Callable[[Sequence[str]], Sequence[Sequence[float]]]


def candidate_count(top_k: int) -> int:
    return min(max(top_k * 3, 10), MAX_CANDIDATES)


def newest_first(memories: list[dict[str, Any]], top_k: int, embed: Embed) -> list[dict[str, Any]]:
    """`memories` are in the backend's relevance order, each with `content`
    and `provenance`."""
    if len(memories) < 2:
        return memories[:top_k]

    vectors = np.asarray(embed([memory["content"] for memory in memories]), dtype=float)
    vectors /= np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12)

    groups: list[list[int]] = []
    for index in range(len(memories)):
        for group in groups:
            if float(vectors[group[0]] @ vectors[index]) >= SAME_THING_SIMILARITY:
                group.append(index)
                break
        else:
            groups.append([index])

    ordered = [
        memories[index]
        for group in groups
        for index in sorted(group, key=lambda index: _stored_at(memories[index]), reverse=True)
    ]
    return ordered[:top_k]


def _stored_at(memory: dict[str, Any]) -> float:
    provenance = memory.get("provenance") or {}
    try:
        return datetime.fromisoformat(str(provenance["at"]).replace("Z", "+00:00")).timestamp()
    except (KeyError, ValueError, TypeError):
        return float("-inf")
