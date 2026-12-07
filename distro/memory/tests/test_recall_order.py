"""Ordering rules for `newest_first`."""

from __future__ import annotations

from skink_memory.recall_order import newest_first


def _memory(content, provenance):
    return {"content": content, "provenance": provenance}


def _contents(memories):
    return [memory["content"] for memory in memories]


def test_newest_first_keeps_every_memory():
    memories = [
        _memory("date", {"at": "2026-08-01T00:00:00Z"}),
        _memory("hike", {"at": "2026-09-01T00:00:00+00:00"}),
        _memory("never", {"at": "2026-11-12T00:00:00Z"}),
    ]
    assert _contents(newest_first(memories)) == ["never", "hike", "date"]


def test_undated_memories_follow_in_relevance_order():
    memories = [
        _memory("a", None),
        _memory("b", {"at": "not a date"}),
        _memory("c", {"at": "2020-01-01T00:00:00Z"}),
        _memory("d", "not a dict"),
        _memory("e", {}),
    ]
    assert _contents(newest_first(memories)) == ["c", "a", "b", "d", "e"]


def test_nothing_to_order():
    assert newest_first([]) == []
