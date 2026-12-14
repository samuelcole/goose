#!/usr/bin/env python3
"""Replay a chat's structure to measure where its input tokens go.

    replay.py sanitize <sessions.db> <session-id> > fixture.json
    replay.py analyze <fixture.json>

`sanitize` keeps only structure: roles, block kinds, lengths, standard tool
names, request usage and relative times. Every text becomes a salted hash, so
repeated blocks stay recognizable but no content survives; site-specific tool
names are numbered. `analyze` fits tokens per character against the recorded
requests, then projects the chat's input and estimated cost under each change.
"""

import hashlib
import json
import secrets
import sqlite3
import sys
from collections import Counter

STANDARD_TOOLS = {
    "webpane_open", "webpane_read", "webpane_snapshot", "webpane_point", "webpane_act",
    "set_site_level", "webpane_map_save", "webpane_guide_read", "webpane_tool_save",
    "webpane_tool_run", "webpane_tool_read", "webpane_tool_result", "webpane_close",
    "shell", "text_editor", "recall", "todo_write",
}
STANDING_URIS = {"skink://site-tools", "skink://web-pane/page"}
RECALL_PREFIX = "skink-memory://recall"
# gpt-6.3-astra list prices per token, as goose's catalog gives them.
PRICES = {"input": 8e-6, "cached": 0.4e-6, "output": 40e-6}


def _resource_uri(text):
    if text.startswith("--- Resource: "):
        return text.split(" ---", 1)[0][len("--- Resource: "):]
    return None


def sanitize(db_path, session_id):
    salt = secrets.token_bytes(16)
    digest = lambda text: hashlib.sha256(salt + text.encode()).hexdigest()[:16]
    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    rows = db.execute(
        "select role, content_json, metadata_json, created_timestamp from messages"
        " where session_id = ? order by created_timestamp, id",
        (session_id,),
    ).fetchall()
    if not rows:
        raise SystemExit(f"no messages for {session_id}")
    start = rows[0][3]
    site_tools, tool_names, messages = {}, {}, []

    def tool_label(name):
        short = name.split("__")[-1]
        if short in STANDARD_TOOLS:
            return short
        return site_tools.setdefault(short, f"site_tool_{len(site_tools) + 1}")

    for role, content_json, metadata_json, created in rows:
        meta = json.loads(metadata_json or "{}")
        blocks = []
        for block in json.loads(content_json):
            kind = block.get("type")
            if kind == "text":
                text = block["text"]
                uri = _resource_uri(text)
                entry = {"kind": "text", "chars": len(text), "hash": digest(text)}
                if uri:
                    entry["uri"] = RECALL_PREFIX if uri.startswith(RECALL_PREFIX) else uri
                    if uri.startswith(RECALL_PREFIX):
                        body = text.split("\n", 3)[-1]
                        entry["hash"] = digest(body)
                        entry["same_chat"] = f"From chat {session_id} " in text
                elif text.startswith("<turn-context>"):
                    entry["kind"] = "turn_context"
                blocks.append(entry)
            elif kind == "toolRequest":
                call = (block.get("toolCall") or {}).get("value") or {}
                tool_names[block.get("id")] = tool_label(call.get("name", "?"))
                blocks.append({
                    "kind": "tool_call",
                    "tool": tool_names[block.get("id")],
                    "chars": len(json.dumps(call.get("arguments", {}))) + len(call.get("name", "")),
                })
            elif kind == "toolResponse":
                value = (block.get("toolResult") or {}).get("value") or {}
                texts = [c.get("text", "") for c in value.get("content") or [] if c.get("type") == "text"]
                blocks.append({
                    "kind": "tool_result",
                    "tool": tool_names.get(block.get("id"), "?"),
                    "chars": sum(map(len, texts)),
                    "hash": digest("".join(texts)),
                })
            elif kind == "thinking":
                blocks.append({"kind": "reasoning", "chars": len(block.get("signature", ""))})
            elif kind == "image":
                # Billed by resolution, not by the length of its encoding.
                blocks.append({"kind": "image", "chars": 0})
            else:
                blocks.append({"kind": kind or "?", "chars": len(json.dumps(block))})
        usage = meta.get("usage")
        messages.append({
            "role": role,
            "seconds": created - start if created < 10**11 else (created - start) // 1000,
            "agent_visible": meta.get("agentVisible", True),
            "blocks": blocks,
            **({"usage": {
                k: usage.get(k) for k in
                ("inputTokens", "outputTokens", "cacheReadTokens", "timeToFirstTokenMs")
            }} if usage else {}),
        })
    return {"format": 1, "messages": messages}


def _block_class(role, block):
    uri = block.get("uri", "")
    if uri.startswith(RECALL_PREFIX):
        return "memory_recall"
    if uri == "skink://site-tools":
        return "site_tool_catalog"
    if uri == "skink://web-pane/page":
        return "open_page_note"
    if uri:
        return "other_resource"
    if block["kind"] == "tool_result":
        return "result:" + block["tool"]
    if block["kind"] == "text":
        return "typed text" if role == "user" else "assistant text"
    return block["kind"]


def requests(fixture, keep=lambda message_index, block_index, block: True):
    """Each recorded request with the characters of history it carried, by class."""
    history, out = Counter(), []
    for i, message in enumerate(fixture["messages"]):
        if message["role"] == "assistant" and "usage" in message:
            out.append((message, Counter(history)))
        if message["agent_visible"]:
            for j, block in enumerate(message["blocks"]):
                if block["kind"] != "reasoning" and keep(i, j, block):
                    history[_block_class(message["role"], block)] += block["chars"]
    return out


def fit(fixture):
    """Least squares: input tokens = prefix + chars / chars_per_token."""
    points = [(sum(h.values()), m["usage"]["inputTokens"]) for m, h in requests(fixture)]
    n = len(points)
    mean_x = sum(x for x, _ in points) / n
    mean_y = sum(y for _, y in points) / n
    slope = sum((x - mean_x) * (y - mean_y) for x, y in points) / sum((x - mean_x) ** 2 for x, _ in points)
    return mean_y - slope * mean_x, slope


def standing_once(fixture):
    """Drop a standing block whose text this chat was already given."""
    given, dropped = {}, set()
    for i, message in enumerate(fixture["messages"]):
        for j, block in enumerate(message["blocks"]):
            if block.get("uri") in STANDING_URIS:
                if given.get(block["uri"]) == block["hash"]:
                    dropped.add((i, j))
                given[block["uri"]] = block["hash"]
    return dropped


def recall_without_held(fixture):
    """Drop recalls of this chat's own messages and recalls the chat already has."""
    given, dropped = set(), set()
    for i, message in enumerate(fixture["messages"]):
        for j, block in enumerate(message["blocks"]):
            if block.get("uri", "").startswith(RECALL_PREFIX):
                if block.get("same_chat") or block["hash"] in given:
                    dropped.add((i, j))
                given.add(block["hash"])
    return dropped


def project(fixture, dropped, keyed_cache, cache_idle_seconds=300):
    prefix, slope = fit(fixture)
    rows, previous = [], None
    for message, history in requests(fixture, lambda i, j, b: (i, j) not in dropped):
        tokens = round(prefix + slope * sum(history.values()))
        usage = message["usage"]
        if keyed_cache:
            warm = previous is not None and message["seconds"] - previous[0] <= cache_idle_seconds
            cached = (min(previous[1], tokens) // 128) * 128 if warm else 0
        else:
            cached = min(usage.get("cacheReadTokens") or 0, tokens)
        rows.append((tokens, cached, usage.get("outputTokens") or 0))
        previous = (message["seconds"], tokens)
    total_in = sum(r[0] for r in rows)
    cost = sum((i - c) * PRICES["input"] + c * PRICES["cached"] + o * PRICES["output"] for i, c, o in rows)
    return {"input": total_in, "cached": sum(r[1] for r in rows), "cost": cost}


def analyze(fixture):
    prefix, slope = fit(fixture)
    reqs = requests(fixture)
    recorded_in = sum(m["usage"]["inputTokens"] for m, _ in reqs)
    print(f"{len(reqs)} requests, {recorded_in:,} input tokens recorded")
    print(f"fit: fixed prefix {prefix:,.0f} tokens, {1 / slope:.2f} characters per token")
    totals = Counter({"system prompt and tools": prefix * len(reqs)})
    for _, history in reqs:
        for name, chars in history.items():
            totals[name] += chars * slope
    grand = sum(totals.values())
    print("\nWhere the input went:")
    for name, tokens in totals.most_common():
        print(f"  {name:28s} {tokens:12,.0f}  {100 * tokens / grand:5.1f}%")
    standing, recall = standing_once(fixture), recall_without_held(fixture)
    scenarios = [
        ("as recorded", set(), False),
        ("+ session cache key", set(), True),
        ("+ standing context once", standing, True),
        ("+ recall leaves out what the chat holds", standing | recall, True),
    ]
    print("\nProjected (cache stays warm for 5 idle minutes; recall slots left empty):")
    for name, dropped, keyed in scenarios:
        p = project(fixture, dropped, keyed)
        print(f"  {name:42s} input {p['input']:10,}  cached {100 * p['cached'] / p['input']:5.1f}%  ~${p['cost']:6.2f}")


def main(argv):
    if len(argv) == 4 and argv[1] == "sanitize":
        json.dump(sanitize(argv[2], argv[3]), sys.stdout, indent=1)
        sys.stdout.write("\n")
    elif len(argv) == 3 and argv[1] == "analyze":
        with open(argv[2]) as f:
            analyze(json.load(f))
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
