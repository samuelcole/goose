"""Ordering rules for `newest_first`, with a fake embedder so no model loads."""

from __future__ import annotations

from skink_memory.recall_order import candidate_count, newest_first

TOPICS = {"jan": [1.0, 0.0], "hike": [0.0, 1.0]}


def _embed(texts):
    return [TOPICS[text.split(":")[0]] for text in texts]


def _memory(content, at=None):
    return {"content": content, "provenance": None if at is None else {"at": at}}


def test_newest_in_a_group_comes_first_and_the_group_keeps_its_rank():
    memories = [
        _memory("jan:date", "2026-08-01T00:00:00Z"),
        _memory("hike:alps", "2026-12-01T00:00:00Z"),
        _memory("jan:never", "2026-11-12T00:00:00Z"),
    ]
    assert [m["content"] for m in newest_first(memories, 5, _embed)] == ["jan:never", "jan:date", "hike:alps"]


def test_memories_without_a_date_keep_their_relevance_order_after_dated_ones():
    memories = [_memory("jan:a"), _memory("jan:b"), _memory("jan:c", "2026-01-01T00:00:00+00:00")]
    assert [m["content"] for m in newest_first(memories, 5, _embed)] == ["jan:c", "jan:a", "jan:b"]


def test_unparseable_dates_count_as_oldest():
    memories = [_memory("jan:a", "not a date"), _memory("jan:b", "2020-01-01T00:00:00Z")]
    assert [m["content"] for m in newest_first(memories, 5, _embed)] == ["jan:b", "jan:a"]


def test_top_k_trims_after_ordering():
    memories = [_memory("jan:old", "2026-01-01T00:00:00Z"), _memory("jan:new", "2026-02-01T00:00:00Z")]
    assert [m["content"] for m in newest_first(memories, 1, _embed)] == ["jan:new"]


def test_nothing_to_group():
    assert newest_first([], 5, _embed) == []
    assert newest_first([_memory("jan:a")], 5, _embed) == [_memory("jan:a")]


def test_candidate_count_is_bounded():
    assert candidate_count(1) == 10
    assert candidate_count(5) == 15
    assert candidate_count(10) == 30
