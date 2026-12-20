"""The admin access log (Brett, Dec 20 2026: "Only admin can see the logs."). Every admin sign-in (good or bad), every
password change and every admin action on James's hub is one line here, read back only behind the admin login
(server/admin_auth.py). James's own view never reads it, and nothing here turns it off, edits it or clears it: there is
no route that deletes a line, and uninstalling the plugin is the only thing that removes its data folder.

A line: { at, event, user, ok, detail, ip, agent }. Passwords are never written, only what happened.
"""
from __future__ import annotations

import json
import time
from typing import Any

import data_store

FOLDER = "hub-landing"
LOG = "admin-access.log"  # one JSON object per line, appended through the data layer (data-store@1)
EVENTS = ("login", "login-failed", "password-set", "logout", "action", "log-viewed")
MAX_DETAIL = 300
MAX_READ = 2000


def _clip(v: Any, most: int) -> str:
    s = str(v or "")
    s = "".join(c if ord(c) >= 32 else " " for c in s)
    return s[:most]


def record(event: str, user: str, ok: bool, detail: str = "", ip: str = "", agent: str = "") -> dict[str, Any]:
    if event not in EVENTS:
        raise ValueError(f"unknown access-log event {event!r}")
    line = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "event": event, "user": _clip(user, 60), "ok": bool(ok),
            "detail": _clip(detail, MAX_DETAIL), "ip": _clip(ip, 64), "agent": _clip(agent, 160)}
    data_store.plugin(FOLDER).append_jsonl(LOG, line)
    return line


def read(limit: int = 500) -> list[dict[str, Any]]:
    """Newest first. Only server/admin_auth.py calls this, after it checked the admin session."""
    raw = data_store.plugin(FOLDER).read_text(LOG, "")
    rows: list[dict[str, Any]] = []
    for ln in raw.splitlines():
        ln = ln.strip()
        if not ln:
            continue
        try:
            row = json.loads(ln)
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    rows.reverse()
    return rows[: max(1, min(int(limit), MAX_READ))]
