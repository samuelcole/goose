"""A newer memory about the same thing comes before an older one.

A user retracts or overrides a memory by saying something newer, with no
special mechanism: "never bring up Jan again" on November 12 outranks
"went on a date with Jan" from August 1 whenever recall finds either.
"""

from __future__ import annotations

import pytest

from conftest import mcp_client

JAN_DATE = "Went on a date with Jan, it went great."
JAN_NEVER = "Never bring up Jan again, I don't want anything to do with her."
HIKING = "I love hiking in the Alps."


def _provenance(at: str) -> dict:
    return {"source": "user_turn", "chat_id": "chat", "at": at, "site": None, "fragment": None}


async def _retain_all(session, memories: list[tuple[str, str]]) -> None:
    for content, at in memories:
        stored = await session.call_tool("retain", {"content": content}, meta={"skink/provenance": _provenance(at)})
        assert stored.structuredContent == {"stored": True}


async def _recall(session, query: str, top_k: int = 5) -> list[str]:
    recalled = await session.call_tool("recall", {"query": query, "top_k": top_k})
    return [memory["content"] for memory in recalled.structuredContent["memories"]]


@pytest.mark.semantic
async def test_newer_memory_about_the_same_thing_comes_first(tmp_path):
    async with mcp_client(backend="milamem", storage=tmp_path) as session:
        await _retain_all(
            session,
            [
                (JAN_DATE, "2026-08-01T20:00:00Z"),
                (HIKING, "2026-09-01T20:00:00Z"),
                (JAN_NEVER, "2026-11-12T20:00:00Z"),
            ],
        )
        for query in ["Jan", "what should I do this weekend with Jan?", "dating"]:
            contents = await _recall(session, query)
            assert contents.index(JAN_NEVER) < contents.index(JAN_DATE), (query, contents)


@pytest.mark.semantic
async def test_recency_never_moves_a_memory_ahead_of_a_more_relevant_unrelated_one(tmp_path):
    async with mcp_client(backend="milamem", storage=tmp_path) as session:
        await _retain_all(
            session,
            [
                (JAN_DATE, "2026-08-01T20:00:00Z"),
                (HIKING, "2026-11-30T20:00:00Z"),
            ],
        )
        assert await _recall(session, "dating") == [JAN_DATE, HIKING]


@pytest.mark.semantic
async def test_newer_memory_beyond_top_k_is_brought_forward(tmp_path):
    distractors = [
        ("I had a first date at the new ramen place, it went well.", "2026-07-01T20:00:00Z"),
        ("Dating apps are exhausting.", "2026-07-02T20:00:00Z"),
        ("My friend set me up on a blind date.", "2026-07-03T20:00:00Z"),
    ]
    async with mcp_client(backend="milamem", storage=tmp_path) as session:
        await _retain_all(session, [(JAN_DATE, "2026-08-01T20:00:00Z"), *distractors, (JAN_NEVER, "2026-11-12T20:00:00Z")])
        assert await _recall(session, "how did the date with Jan go?", top_k=1) == [JAN_NEVER]


@pytest.mark.semantic
async def test_an_old_memory_that_is_the_only_match_is_still_recalled(tmp_path):
    async with mcp_client(backend="milamem", storage=tmp_path) as session:
        await _retain_all(session, [(JAN_DATE, "2025-01-01T20:00:00Z"), (HIKING, "2026-11-30T20:00:00Z")])
        assert (await _recall(session, "Jan", top_k=1)) == [JAN_DATE]
