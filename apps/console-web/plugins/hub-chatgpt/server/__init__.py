"""The ChatGPT connector for James's hub: a ChatGPT-compatible MCP endpoint (remote MCP with OAuth) over his Files,
and its setup routes. Split out of the MCP client plugin (Dec 2026).

The setup routes (connect codes, connections, call log) sit behind the console token at /api/plugins/hub-chatgpt/.
The MCP endpoint and its OAuth routes are device routes at /api/plugins/hub-chatgpt/device/chatgpt/ without the
console token: each checks its caller itself (OAuth). A connector set up before the split keeps working at its old
address (plugin.json ``deviceRouteAliases``). Files are read through the capability ``axf.hub-files@1``.
"""
from __future__ import annotations

import time
from collections import deque
from typing import Any

from fastapi import APIRouter

from . import mcp_server as _chatgpt

_LOG: deque[dict[str, Any]] = deque(maxlen=200)


def _log(op: str, ok: bool, ms: int, detail: str = "") -> None:
    _LOG.appendleft({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "server": "chatgpt", "op": op, "ok": ok, "ms": ms, "detail": detail[:300]})


router = APIRouter()
router.include_router(_chatgpt.setup_router)
_chatgpt.set_log(_log)


@router.get("/chatgpt/log")
def call_log() -> dict[str, Any]:
    """The endpoint's calls (newest first, the last 200), as the MCP client's call log showed them before the split."""
    return {"items": list(_LOG)}


device_router = _chatgpt.router
