"""A newer memory about the same thing comes before an older one.

A user retracts or overrides a memory by saying something newer, with no
special mechanism: "never bring up Jan again" on November 12 is listed before
"went on a date with Jan" from August 1 whenever recall finds both. Which
memories come back is still the backend's choice, so ordering never hides one.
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
async def test_newer_look_alikes_never_push_out_the_relevant_memory(tmp_path):
    allergies = [("I'm allergic to peanuts.", "2026-01-01T20:00:00Z")] + [
        (f"I'm allergic to {thing}.", f"2026-0{month}-01T20:00:00Z")
        for month, thing in enumerate(["cats", "dust", "pollen", "shellfish", "latex"], start=2)
    ]
    async with mcp_client(backend="milamem", storage=tmp_path) as session:
        await _retain_all(session, allergies)
        assert await _recall(session, "peanuts", top_k=1) == ["I'm allergic to peanuts."]
        assert "I'm allergic to peanuts." in await _recall(session, "Can I eat peanut butter?", top_k=5)


@pytest.mark.semantic
async def test_newer_dates_with_other_people_never_push_out_jan(tmp_path):
    others = [
        (f"Went on a date with {name}.", f"2026-0{month}-01T20:00:00Z")
        for month, name in enumerate(["Alex", "Priya", "Chris", "Morgan", "Lee"], start=3)
    ]
    async with mcp_client(backend="milamem", storage=tmp_path) as session:
        await _retain_all(session, [(JAN_DATE, "2026-02-01T20:00:00Z"), *others])
        assert await _recall(session, "Jan", top_k=1) == [JAN_DATE]
        assert JAN_DATE in await _recall(session, "Jan", top_k=5)


@pytest.mark.semantic
async def test_recalled_memories_are_listed_newest_first(tmp_path):
    async with mcp_client(backend="milamem", storage=tmp_path) as session:
        await _retain_all(session, [(JAN_DATE, "2026-08-01T20:00:00Z"), (HIKING, "2026-11-30T20:00:00Z")])
        assert await _recall(session, "dating") == [HIKING, JAN_DATE]


@pytest.mark.semantic
async def test_an_old_memory_that_is_the_only_match_is_still_recalled(tmp_path):
    async with mcp_client(backend="milamem", storage=tmp_path) as session:
        await _retain_all(session, [(JAN_DATE, "2025-01-01T20:00:00Z"), (HIKING, "2026-11-30T20:00:00Z")])
        assert (await _recall(session, "Jan", top_k=1)) == [JAN_DATE]
