"""The hand-written threads list of the Claude handoff plugin (handoff-threads@1).

Threads only a person knows about (a claude.ai chat, something waiting on a decision) can't be found from git or
GitHub, so they are written down here. The Handoff Session prompt lists each one under "Threads to recreate" with its
first message, next to the unfinished changes and the open pull requests (threads.mjs).

    list_entries()                       [{id, title, firstMessage}] in their order
    add(title, first_message="")         the new entry (added last)
    edit(id, title=…, first_message=…)   the changed entry (only what is given changes)
    remove(id)                           True when it was there
    reorder(ids)                         the list in the new order (ids left out keep their order, after the named ones)
    import_lines(text)                   adds `Title: where it stood` lines (the older one-per-line list); returns how many

One document, `handoff-threads.json`, in the plugin's data folder, read and written only through the console's data
layer (data-store@1: server/data_store.py, namespace plugins/claude-handoff). No file is written here directly, so
the list follows the namespace's mode (local, shadow, cutover) and `uninstall --all` leaves nothing behind.

Standalone: no routes, no FastAPI. A bad call raises ThreadsError(code, message, status).
"""
from __future__ import annotations

import os
import re
import threading
import uuid
from pathlib import Path
from typing import Any

FOLDER = "claude-handoff"
FORMAT = "handoff-threads@1"
FILE = "handoff-threads.json"
TITLE_MAX = 120
MESSAGE_MAX = 4000
ENTRIES_MAX = 100
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
_LINE = re.compile(r"^(.{1,80}?)\s*(?::|—| - )\s*(.+)$")
_BULLET = re.compile(r"^\s*(?:[-*]|\d+[.)])\s*")
_lock = threading.RLock()  # one change at a time: every change is read, alter, write


class ThreadsError(Exception):
    def __init__(self, code: str, message: str = "", status: int = 400):
        super().__init__(message or code)
        self.code, self.status = code, status


def _ds() -> Any:
    import data_store  # the console's data layer (apps/console-web/server)
    return data_store


def path() -> Path:
    """Where the list lives: the plugin's data folder (AXF_HANDOFF_DATA when the plugin's data was moved)."""
    moved = os.environ.get("AXF_HANDOFF_DATA")
    return Path(moved) / FILE if moved else _ds().plugin(FOLDER).path(FILE)


def _title(v: Any) -> str:
    t = re.sub(r"\s+", " ", str(v if v is not None else "")).strip()
    if not t:
        raise ThreadsError("title_required", "a thread needs a title")
    if len(t) > TITLE_MAX:
        raise ThreadsError("title_too_long", f"a title is at most {TITLE_MAX} characters")
    return t


def _message(v: Any) -> str:
    m = str(v if v is not None else "").replace("\r\n", "\n").strip()
    if len(m) > MESSAGE_MAX:
        raise ThreadsError("message_too_long", f"a first message is at most {MESSAGE_MAX} characters")
    return m


def _clean(raw: Any) -> list[dict[str, str]]:
    """What is stored → a well-formed list: bad rows dropped, ids unique, fields cut to their limits."""
    rows = raw.get("entries") if isinstance(raw, dict) else raw
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict):
            continue
        eid = str(r.get("id") or "")
        title = re.sub(r"\s+", " ", str(r.get("title") or "")).strip()[:TITLE_MAX]
        if not ID_RE.match(eid) or eid in seen or not title:
            continue
        seen.add(eid)
        out.append({"id": eid, "title": title, "firstMessage": str(r.get("firstMessage") or "").strip()[:MESSAGE_MAX]})
    return out[:ENTRIES_MAX]


def _load() -> list[dict[str, str]]:
    return _clean(_ds().read_json(path(), {}))


def _save(entries: list[dict[str, str]]) -> None:
    _ds().write_json(path(), {"$axf": FORMAT, "entries": entries})


def _new_id(taken: set[str]) -> str:
    while True:
        eid = f"t-{uuid.uuid4().hex[:8]}"
        if eid not in taken:
            return eid


def _find(entries: list[dict[str, str]], eid: str) -> int:
    for i, e in enumerate(entries):
        if e["id"] == eid:
            return i
    raise ThreadsError("not_found", f"no thread {str(eid)[:64]!r}", 404)


def list_entries() -> list[dict[str, str]]:
    with _lock:
        return _load()


def add(title: Any, first_message: Any = "") -> dict[str, str]:
    entry = {"title": _title(title), "firstMessage": _message(first_message)}
    with _lock:
        entries = _load()
        if len(entries) >= ENTRIES_MAX:
            raise ThreadsError("too_many", f"the list holds at most {ENTRIES_MAX} threads", 409)
        entry = {"id": _new_id({e["id"] for e in entries}), **entry}
        _save([*entries, entry])
    return entry


def edit(entry_id: str, title: Any = None, first_message: Any = None) -> dict[str, str]:
    with _lock:
        entries = _load()
        i = _find(entries, entry_id)
        e = dict(entries[i])
        if title is not None:
            e["title"] = _title(title)
        if first_message is not None:
            e["firstMessage"] = _message(first_message)
        if e != entries[i]:
            entries[i] = e
            _save(entries)
    return e


def remove(entry_id: str) -> bool:
    with _lock:
        entries = _load()
        left = [e for e in entries if e["id"] != entry_id]
        if len(left) == len(entries):
            return False
        _save(left)
    return True


def reorder(ids: Any) -> list[dict[str, str]]:
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise ThreadsError("bad_order", "the order is a list of thread ids")
    if len(set(ids)) != len(ids):
        raise ThreadsError("bad_order", "a thread id is in the order twice")
    with _lock:
        entries = _load()
        by_id = {e["id"]: e for e in entries}
        unknown = [i for i in ids if i not in by_id]
        if unknown:
            raise ThreadsError("not_found", f"no thread {unknown[0][:64]!r}", 404)
        named = set(ids)
        new = [by_id[i] for i in ids] + [e for e in entries if e["id"] not in named]
        if new != entries:
            _save(new)
    return new


def parse_lines(text: Any) -> list[dict[str, str]]:
    """`Title: where it stood`, one per line (bullets and numbers allowed) → [{title, firstMessage}]."""
    out = []
    for raw in str(text or "").splitlines():
        line = _BULLET.sub("", raw).strip()
        if not line:
            continue
        m = _LINE.match(line)
        title = (m.group(1) if m else line[:80]).strip()
        note = m.group(2).strip() if m else ""
        out.append({"title": title[:TITLE_MAX], "firstMessage": (f'Pick up the thread "{title}" from the other account. Where it stopped: {note}.' if note else "")[:MESSAGE_MAX]})
    return out


def import_lines(text: Any) -> int:
    """Adds the lines that are not in the list yet (same title, any case). Returns how many were added."""
    added = 0
    with _lock:
        entries = _load()
        titles = {e["title"].casefold() for e in entries}
        ids = {e["id"] for e in entries}
        for row in parse_lines(text):
            if row["title"].casefold() in titles or len(entries) >= ENTRIES_MAX:
                continue
            eid = _new_id(ids)
            ids.add(eid)
            titles.add(row["title"].casefold())
            entries.append({"id": eid, **row})
            added += 1
        if added:
            _save(entries)
    return added
