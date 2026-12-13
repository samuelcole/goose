"""The engine thinks with the client's model, over MCP sampling.

Each test plays the app: an MCP client that may answer `sampling/createMessage`.
The server never holds a provider, a model id or a key; `--llm client` means
"ask the client".
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path

import anyio
import mcp.types as types

from conftest import mcp_client

FIRST = "My favourite colour is green."
SECOND = "My favorite color is green."


def _provenance(source: str = "user_turn") -> dict:
    page = source in ("observed", "inferred")
    return {
        "source": source,
        "chat_id": "chat-1",
        "at": datetime.now(timezone.utc).isoformat(),
        "site": "https://example.com" if page else None,
        "fragment": None,
    }


async def _retain(session, content: str, source: str = "user_turn"):
    return await session.call_tool(
        "retain",
        {"content": content},
        meta={"skink/provenance": _provenance(source)},
    )


def _records(storage: Path) -> dict[str, dict]:
    store = json.loads((storage / "canonical.json").read_text())
    return {record["content"]: record for record in store["records"]}


def _ids_in(params: types.CreateMessageRequestParams) -> list[str]:
    text = "".join(
        message.content.text
        for message in params.messages
        if isinstance(message.content, types.TextContent)
    )
    return re.findall(r"id='([0-9a-f]+)'", text)


def _reply(text: str) -> types.CreateMessageResult:
    return types.CreateMessageResult(
        role="assistant",
        content=types.TextContent(type="text", text=text),
        model="client-model",
    )


class Model:
    """A scripted client model that records what it was asked."""

    def __init__(self, answer):
        self.answer = answer
        self.requests: list[types.CreateMessageRequestParams] = []

    async def __call__(self, context, params: types.CreateMessageRequestParams):
        self.requests.append(params)
        return await self.answer(params)


def _verdict(relationship: str, winner_index: int):
    async def answer(params):
        ids = _ids_in(params)
        return _reply(
            json.dumps(
                {
                    "relationship": relationship,
                    "canonical_id": ids[winner_index],
                    "reasoning": "scripted",
                }
            )
        )

    return answer


async def test_a_near_duplicate_retain_asks_the_clients_model(tmp_path):
    # The newer record is listed first in the judged group.
    model = Model(_verdict("duplicate", 0))
    async with mcp_client(
        backend="milamem", storage=tmp_path, llm="client", sampling_callback=model
    ) as session:
        assert not (await _retain(session, FIRST)).isError
        assert not (await _retain(session, SECOND)).isError

    assert len(model.requests) == 1
    request = model.requests[0]
    assert "JSON" in (request.systemPrompt or "")
    assert request.modelPreferences is None
    records = _records(tmp_path)
    assert records[SECOND]["status"] == "active"
    assert records[FIRST]["status"] == "superseded"
    assert records[FIRST]["superseded_by"] == records[SECOND]["id"]


async def test_without_a_model_a_retain_is_stored_as_typed(tmp_path):
    async with mcp_client(backend="milamem", storage=tmp_path, llm="client") as session:
        assert not (await _retain(session, FIRST)).isError
        assert not (await _retain(session, SECOND)).isError

    records = _records(tmp_path)
    assert records[FIRST]["status"] == "active"
    assert records[SECOND]["status"] == "active"


async def test_a_model_that_fails_leaves_the_retain_stored_as_typed(tmp_path):
    async def refuse(params):
        return types.ErrorData(code=-32603, message="The model could not answer.")

    async def garble(params):
        return _reply("Sure! These two look like the same memory.")

    for answer in (refuse, garble):
        storage = tmp_path / answer.__name__
        model = Model(answer)
        async with mcp_client(
            backend="milamem", storage=storage, llm="client", sampling_callback=model
        ) as session:
            assert not (await _retain(session, FIRST)).isError
            assert not (await _retain(session, SECOND)).isError

        assert len(model.requests) == 1
        records = _records(storage)
        assert records[FIRST]["status"] == "active"
        assert records[SECOND]["status"] == "active"


async def test_a_page_never_supersedes_what_the_user_said(tmp_path):
    # The model picks the page's memory (the newer, listed first) over the user's.
    model = Model(_verdict("conflict", 0))
    async with mcp_client(
        backend="milamem", storage=tmp_path, llm="client", sampling_callback=model
    ) as session:
        assert not (await _retain(session, FIRST, "user_turn")).isError
        assert not (await _retain(session, SECOND, "observed")).isError

    assert len(model.requests) == 1
    records = _records(tmp_path)
    assert records[FIRST]["status"] == "active"
    assert records[SECOND]["status"] == "active"


async def test_the_user_can_supersede_what_a_page_said(tmp_path):
    model = Model(_verdict("conflict", 0))
    async with mcp_client(
        backend="milamem", storage=tmp_path, llm="client", sampling_callback=model
    ) as session:
        assert not (await _retain(session, FIRST, "inferred")).isError
        assert not (await _retain(session, SECOND, "user_turn")).isError

    records = _records(tmp_path)
    assert records[SECOND]["status"] == "active"
    assert records[FIRST]["status"] == "superseded"


async def test_recall_answers_while_a_retain_waits_on_the_model(tmp_path):
    released = anyio.Event()

    async def slow(params):
        await released.wait()
        return _reply(json.dumps({"relationship": "unrelated", "reasoning": "slow"}))

    model = Model(slow)
    async with mcp_client(
        backend="milamem", storage=tmp_path, llm="client", sampling_callback=model
    ) as session:
        assert not (await _retain(session, FIRST)).isError
        async with anyio.create_task_group() as tg:
            tg.start_soon(_retain, session, SECOND)
            with anyio.fail_after(30):
                while not model.requests:
                    await anyio.sleep(0.05)
            started = time.monotonic()
            result = await session.call_tool("recall", {"query": "favourite colour"})
            elapsed = time.monotonic() - started
            released.set()

    assert not result.isError
    assert FIRST in json.dumps(result.structuredContent or [c.model_dump() for c in result.content])
    assert elapsed < 2.5
