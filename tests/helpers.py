"""Small helpers shared by the server test suite (not fixtures)."""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock

import broadcast


def register_client(ws: AsyncMock, client_type: str) -> AsyncMock:
    """Make a mock socket look like a connected client to handlers/broadcast."""
    broadcast.CLIENTS[ws] = {"type": client_type, "remote_ip": "127.0.0.1", "protocolVersion": 2}
    return ws


class FakeResponse:
    """Stands in for the aiohttp response object returned by lyrics._get_session()."""

    def __init__(self, status: int = 200, payload: Any = None, text: str = ""):
        self.status = status
        self._payload = {} if payload is None else payload
        self._text = text

    async def json(self, content_type: Any = None) -> Any:
        return self._payload

    async def text(self, encoding: Any = None, errors: Any = None) -> str:
        return self._text

    async def __aenter__(self) -> "FakeResponse":
        return self

    async def __aexit__(self, *args: Any) -> bool:
        return False
