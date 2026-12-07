"""The Codebase changes screen's entries, read from the builds store (builds@1) instead of the change-log@1 folder.

Rule 40 (the separate change log) is switched off: every build already has one record in the builds store, so the
screen shows those records. Each build that has been started is one entry, in the change-log@1 shape the screen
already reads (normalize() in store.py checks it), with a stable id `chg-<created day>-<hash of the build id>` so links
and routes keep working, and `buildRef: {kind: "build", id}` naming the build.

Closing stays Brett's call: nothing here closes an entry by itself. A close (or reopen) from the screen is a small mark
kept next to the hub's data (`closed.json`), keyed by build id; it never writes the builds store. The one exception is
history: a build that had already finished before the switch (CUTOVER) reads as closed ("history"), so the banner does
not fill with hundreds of old builds; reopening one keeps it open.

    view = BuildsView(read_builds, marks_file)
    view.get(cid) / view.query(...) / view.summaries() / view.stamp() / view.close(cid, by) / view.reopen(cid)
"""
from __future__ import annotations

import hashlib
import threading
from pathlib import Path
from typing import Any, Callable

import axf_framework  # noqa: F401 — framework/python on sys.path
from axf_server import storage

from .store import ID_RE, normalize, now_iso, query_rows, redact, summary

# Builds that never started are plans, not changes: they stay off the screen.
NOT_STARTED = {"pending", "splitting", "split", "assigning-models"}
QUEUED = {"queued", "ready", "sending", "pulling-main"}
DONE = {"built", "landing", "landed", "complete", "build-complete", "merging-pr", "pr-pulling-main", "running-ci", "merging-main"}
FAILED = {"failed", "escalated", "fix-merge-failed", "rejected"}
_MODELS = ("fable", "opus", "sonnet", "haiku")
CUTOVER = "2026-12-07T00:00:00.000Z"  # rule 40 switched off: builds finished before this are history
HISTORY = "history"


def entry_id(b: dict[str, Any]) -> str:
    """Stable change id for a build: its created day plus a hash of the build id."""
    day = "".join(ch for ch in str(b.get("createdAt") or "")[:10] if ch.isdigit())
    day = day if len(day) == 8 else "19700101"
    return f"chg-{day}-{hashlib.sha1(str(b.get('id')).encode()).hexdigest()[:12]}"


def _archived_finished(b: dict[str, Any]) -> bool:
    return bool(b.get("builtAt") or b.get("mergedAt") or b.get("archivedFrom") in DONE)


def shown(b: dict[str, Any]) -> bool:
    """A build the screen lists: not deleted, started, and archived ones only when they had finished."""
    if not isinstance(b, dict) or b.get("deleted") or not b.get("id"):
        return False
    st = str(b.get("status") or "pending")
    if st in NOT_STARTED:
        return False
    if st == "archived":
        return _archived_finished(b)
    return True


def _step_state(s: dict[str, Any]) -> str:
    st = str(s.get("status") or "")
    if s.get("skip"):
        return "skipped"
    if s.get("done") or st in ("completed", "in-pr"):
        return "done"
    if st == "failed":
        return "failed"
    if st in ("building", "sending"):
        return "running"
    return "queued"


def _model(b: dict[str, Any]) -> str:
    m = str((b.get("pending") or {}).get("model") or "") if isinstance(b.get("pending"), dict) else ""
    if not m:
        m = next((str(s.get("model")) for s in b.get("steps") or [] if isinstance(s, dict) and s.get("model")), "")
    return m if m.lower() in _MODELS else ""


def _iso(v: Any) -> str | None:
    s = str(v or "")
    return s if len(s) >= 20 and s[4] == "-" and s.endswith("Z") else None


def to_entry(b: dict[str, Any], closed: dict[str, Any] | None = None, repo: str = "MossesX/AmberX-AXF") -> dict[str, Any] | None:
    """One build as a change-log@1 entry (None when it doesn't pass the entry checks)."""
    st = str(b.get("status") or "")
    steps = [s for s in b.get("steps") or [] if isinstance(s, dict)][:100]
    finished = _iso(b.get("mergedAt")) or _iso((b.get("landed") or {}).get("mergedAt") if isinstance(b.get("landed"), dict) else None) or _iso(b.get("builtAt"))
    result = None
    if st in DONE or (st == "archived" and _archived_finished(b)):
        result = {"state": "done", "summary": redact(f"Build {st}." + (f" PR #{b['pr']}." if b.get("pr") else ""), 300)}
    elif st in FAILED:
        result = {"state": "failed", "summary": redact(f"Build {st}.", 300)}
    elif st == "blocked":
        result = {"state": "partial", "summary": "Build blocked."}
    if result is not None:
        branch = str(b.get("branch") or "")
        if branch:
            result["branch"] = branch
        pr = str(b.get("pr") or "")
        if pr.isdigit():
            result["links"] = {"pr": f"https://github.com/{repo}/pull/{pr}"}
        elif pr.startswith("https://"):
            result["links"] = {"pr": pr}
    origin = b.get("origin") if isinstance(b.get("origin"), dict) else {}
    raw: dict[str, Any] = {
        "id": entry_id(b),
        "createdAt": _iso(b.get("createdAt")),
        "updatedAt": _iso(b.get("updatedAt")) or _iso(b.get("createdAt")),
        "kind": "fix" if b.get("fixFor") else "build",
        "title": redact(b.get("title") or b.get("id"), 160) or str(b.get("id"))[:160],
        "asked": redact(origin.get("said") or b.get("detail") or "", 4000, True),
        "repos": [repo],
        "model": _model(b),
        "who": {k: v for k, v in {"session": origin.get("session"), "user": origin.get("by"), "where": origin.get("source") or b.get("source")}.items() if v},
        "steps": [{"text": redact(s.get("title") or s.get("text") or s.get("id") or "step", 300) or "step", "state": _step_state(s),
                   **({"finishedAt": s["doneAt"]} if _iso(s.get("doneAt")) else {})} for s in steps],
        "result": result,
        "closed": closed,
        "buildRef": {"kind": "build", "id": str(b["id"])},
        "status": "queued" if st in QUEUED and result is None else None,
        "branch": str(b.get("branch") or "") or None,
    }
    if finished and result is not None:
        raw["finishedAt"] = finished
    raw = {k: v for k, v in raw.items() if v is not None or k in ("result", "closed")}
    e, _ = normalize(raw, now_iso())
    if e is None:  # a branch name or area the entry checks refuse: drop that field rather than the build
        raw.pop("branch", None)
        if raw.get("result"):
            raw["result"].pop("branch", None)
        e, _ = normalize(raw, now_iso())
    return e


class BuildsView:
    """The screen's entries: builds from `read_builds()`, closes from `marks_file`."""

    def __init__(self, read_builds: Callable[[], list[dict[str, Any]]], marks_file: Callable[[], Path], repo: str = "MossesX/AmberX-AXF",
                 marker: Callable[[], str] | None = None) -> None:
        self._read = read_builds
        self._repo = repo
        self._marker = marker  # what changes when the builds store does: entries are rebuilt only then
        self._cache: tuple[str, list[dict[str, Any]], dict[str, dict[str, Any]]] | None = None
        self._marks_file = marks_file
        self._lock = threading.Lock()
        self._write_lock = threading.Lock()

    # ---- close marks (Brett's call; never written by anything but the screen's close / reopen)
    def marks(self) -> dict[str, dict[str, Any]]:
        m = storage.read_json(self._marks_file(), {})
        return m if isinstance(m, dict) else {}

    def _write_marks(self, m: dict[str, Any]) -> None:
        p = self._marks_file()
        p.parent.mkdir(parents=True, exist_ok=True)
        storage.write_json(p, m, mode=0o600, dir_mode=None, trailing_newline=True)

    # ---- entries
    @staticmethod
    def _closed(e: dict[str, Any], mark: Any) -> dict[str, Any] | None:
        """A close mark {at, by}; a reopen mark {reopened}; no mark: closed only as history (finished before CUTOVER)."""
        if isinstance(mark, dict) and mark.get("at") and not mark.get("reopened"):
            return {"at": mark["at"], "by": mark.get("by") or "console"}
        if isinstance(mark, dict) and mark.get("reopened"):
            return None
        done = e.get("finishedAt") or e.get("updatedAt") or ""
        if e.get("result") and done and done < CUTOVER:
            return {"at": done, "by": HISTORY}
        return None

    def _key(self) -> str:
        if self._marker is None:
            return ""
        try:
            st = self._marks_file().stat()
            mk = f"{st.st_size}:{st.st_mtime_ns}"
        except OSError:
            mk = "-"
        return f"{self._marker()}|{mk}"

    def _built(self) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
        key = self._key()
        with self._lock:
            if key and self._cache and self._cache[0] == key:
                return self._cache[1], self._cache[2]
        marks = self.marks()
        out = []
        for b in self._read():
            if shown(b):
                e = to_entry(b, None, self._repo)
                if e:
                    e["closed"] = self._closed(e, marks.get(str(b["id"])))
                    out.append(e)
        by_id = {e["id"]: e for e in out}
        if key:
            with self._lock:
                self._cache = (key, out, by_id)
        return out, by_id

    def entries(self) -> list[dict[str, Any]]:
        return list(self._built()[0])

    def summaries(self) -> list[dict[str, Any]]:
        return sorted((summary(e) for e in self._built()[0]), key=lambda s: (s.get("createdAt") or "", s["id"]), reverse=True)

    def get(self, cid: str) -> dict[str, Any] | None:
        if not ID_RE.match(cid or ""):
            return None
        e = self._built()[1].get(cid)
        return dict(e) if e else None

    def query(self, **kw: Any) -> dict[str, Any]:
        return query_rows(self.summaries(), **kw)

    def stamp(self) -> str:
        s = self.summaries()
        return f"{len(s)}:{max((x.get('updatedAt') or '' for x in s), default='')}:{sum(1 for x in s if x.get('closed'))}"

    def _set(self, cid: str, mark: dict[str, Any] | None) -> dict[str, Any]:
        with self._write_lock:
            e = self.get(cid)
            if not e:
                raise KeyError(cid)
            if bool(e.get("closed")) == (mark is not None):
                return e  # already in that state: nothing to write
            m = self.marks()
            m[e["buildRef"]["id"]] = mark if mark is not None else {"reopened": now_iso()}
            self._write_marks(m)
            return {**e, "closed": mark}

    def close(self, cid: str, by: str) -> dict[str, Any]:
        return self._set(cid, {"at": now_iso(), "by": redact(by or "console", 80) or "console"})

    def reopen(self, cid: str) -> dict[str, Any]:
        return self._set(cid, None)

