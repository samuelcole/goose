"""A call the client cancels must not take the server down with it."""

import threading
from typing import Any

import anyio
import mcp.types as types
from mcp.shared.memory import create_client_server_memory_streams
from mcp.shared.message import SessionMessage

from skink_memory.agent_maps import AgentMapStore
from skink_memory.server import build_server


class SlowMemory:
    """Stands in for the engine: recall blocks until the test lets it finish."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()

    def recall(self, query: str, top_k: int) -> list[Any]:
        self.started.set()
        self.release.wait(10)
        return []


async def _send(stream, message: dict) -> None:
    await stream.send(SessionMessage(types.JSONRPCMessage.model_validate({"jsonrpc": "2.0", **message})))


async def _until_id(stream, wanted: int) -> dict:
    async for message in stream:
        if isinstance(message, Exception):
            raise message
        data = message.message.model_dump(by_alias=True, exclude_none=True)
        if data.get("id") == wanted:
            return data
    raise AssertionError("the server closed its stream")


async def test_a_recall_the_client_cancels_leaves_the_server_answering(tmp_path):
    memory = SlowMemory()
    server = build_server(memory, AgentMapStore(tmp_path))
    async with create_client_server_memory_streams() as (client_streams, server_streams):
        client_read, client_write = client_streams
        failures: list[BaseException] = []

        async def run_server() -> None:
            try:
                await server.run(*server_streams, server.create_initialization_options())
            except Exception as error:  # noqa: BLE001 - the test reports it
                failures.append(error)

        async with anyio.create_task_group() as tg:
            tg.start_soon(run_server)
            with anyio.fail_after(30):
                await _send(client_write, {"id": 1, "method": "initialize", "params": {
                    "protocolVersion": types.LATEST_PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "0"},
                }})
                await _until_id(client_read, 1)
                await _send(client_write, {"method": "notifications/initialized"})

                await _send(client_write, {"id": 2, "method": "tools/call", "params": {
                    "name": "recall", "arguments": {"query": "anything"}}})
                await anyio.to_thread.run_sync(memory.started.wait, 10)
                await _send(client_write, {"method": "notifications/cancelled", "params": {"requestId": 2}})
                await _until_id(client_read, 2)
                memory.release.set()
                await anyio.sleep(0.2)

                await _send(client_write, {"id": 3, "method": "tools/list"})
                listed = await _until_id(client_read, 3)
            tg.cancel_scope.cancel()

    assert not failures, failures
    assert "result" in listed
