"""Lists recalled memories newest first.

A user overrides or retracts a memory by saying something newer ("never bring
up Jan again" after "went on a date with Jan"). The backend decides which
memories are relevant; this only changes their order, so a later memory leads
and nothing the backend picked is hidden.

Telling "about the same thing" apart from "the same kind of sentence" isn't
possible with the local embedding model: "allergic to cats" scores closer to
"allergic to peanuts" than "never bring up Jan" does to "a date with Jan". So
ordering never reaches past what the backend selected.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any


def newest_first(memories: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """`memories` are in the backend's relevance order, each with `content`
    and `provenance`. Undated memories follow dated ones, in relevance order."""
    return sorted(memories, key=_stored_at, reverse=True)


def _stored_at(memory: dict[str, Any]) -> float:
    provenance = memory.get("provenance") or {}
    try:
        return datetime.fromisoformat(str(provenance["at"]).replace("Z", "+00:00")).timestamp()
    except (KeyError, ValueError, TypeError):
        return float("-inf")
