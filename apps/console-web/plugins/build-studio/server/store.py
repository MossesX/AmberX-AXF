"""Where Build Studio keeps things (data-store@1, through the console's data layer; never a file of its own).

  live     plugins/build-studio/store.json         plans and builds, their steps and the undo list; the rules table
                                                     and the app list (axf-data: build_studio_items + build_studio_steps +
                                                     build_studio_rules + build_studio_apps, head in store_heads)
  archive  plugins/build-studio/archive/<id>.json   one key per archived plan, step or old build record
                                                     (axf-data: build_studio_archive, one row each)
  test log plugins/build-studio/test-log/<run>.json one key per run of a test-lane build (build-studio-test-run@1:
                                                     who sent it, every report, how it ended; axf-data:
                                                     build_studio_test_log, one row per run, the events in extra)

A change to a test-lane build leaves its events on the document (`_log`, model._log); save() writes them to their
test-log rows in the same data-batch@1 write as the store document, so the log never misses or invents a move.

Reading live data never reads the archive. A move between the two (archive, unarchive, send from the archive) is one
data-batch@1 write: the store document and the archive key land together or not at all. One process lock serialises
this server's read-modify-writes; the store keeps a single writer (this server part).
"""
from __future__ import annotations

import threading
from contextlib import contextmanager
from typing import Any, Iterator

import data_store as ds

from . import apps as A
from . import model as M
from . import rules as R

FOLDER = "build-studio"
STORE = "store.json"
ARCHIVE_DIR = "archive"
ARCHIVE_TABLE = "build_studio_archive"
TEST_LOG_DIR = "test-log"
TEST_LOG_TABLE = "build_studio_test_log"
TEST_LOG_LIGHT = ("id", "build", "title", "lane", "state", "startedBy", "startedAt", "finishedAt", "updatedAt", "steps")
LIGHT = ("id", "kind", "title", "status", "sourceSet", "sourceId", "archivedAt", "archivedBy", "reason", "plan")
LOCK = threading.RLock()


class Store:
    def __init__(self, folder: str = FOLDER):
        self.pd = ds.plugin(folder)
        self._index: list[dict] | None = None   # the archive's light rows (no item), kept until this server writes the archive

    # ── live ──
    def load(self) -> dict:
        raw = self.pd.read_json(STORE, M.empty())
        src = raw if isinstance(raw, dict) else {}
        return A.normalize(R.normalize(M.normalize(raw), src), src)

    def save(self, doc: dict) -> dict:
        doc["rev"] = int(doc.get("rev") or 0) + 1
        A.sync(doc)   # a 'new app' plan made or changed in this write adds its app with it
        rows = self._log_rows(doc)
        if rows:
            ds.batch([{"op": "put", "path": self.pd.path(STORE), "data": doc}, *({"op": "put", "path": self._log_path(r["id"]), "data": r} for r in rows)])
        else:
            self.pd.write_json(STORE, doc, indent=1)
        return doc

    # ── the test log ──
    def _log_path(self, run_id: str):
        return self.pd.path(f"{TEST_LOG_DIR}/{run_id}.json")

    def _log_rows(self, doc: dict) -> list[dict]:
        """The test-log rows this write changes (the events model._log left on the document), taken off the document."""
        rows: dict[str, dict] = {}
        for e in doc.pop("_log", None) or []:
            if e["run"] not in rows and not e.get("start"):
                rows[e["run"]] = self.test_log_get(e["run"]) or {}
            rows[e["run"]] = M.test_log_row(rows.get(e["run"]), e)
        return list(rows.values())

    def test_log_get(self, run_id: str) -> dict | None:
        if not run_id or "/" in run_id or run_id.startswith("."):
            return None
        r = ds.read_json(self._log_path(run_id), None)
        return r if isinstance(r, dict) else None

    def test_log_list(self, build: str = "", state: str = "", limit: int = 50) -> dict:
        """Every test-lane run without its events (newest first): `build` id, `state`, at most `limit`."""
        rows: list[dict] | None = None
        if ds.remote_mode(self._log_path("probe")):
            try:
                rows = ds.rows_all(TEST_LOG_TABLE, fields=list(TEST_LOG_LIGHT), order="-startedAt")
            except ds.DataStoreError:
                rows = None
        if rows is None:
            rows = []
            for rel in ds.list_files(self.pd.path(TEST_LOG_DIR)):
                r = ds.read_json(self.pd.path(f"{TEST_LOG_DIR}/{rel}"), None)
                if isinstance(r, dict) and r.get("id"):
                    rows.append({**{k: r.get(k) for k in TEST_LOG_LIGHT if k in r}, "events": len(r.get("events") or [])})
        rows = sorted(rows, key=lambda r: str(r.get("startedAt") or ""), reverse=True)
        if build:
            rows = [r for r in rows if r.get("build") == build]
        if state:
            rows = [r for r in rows if r.get("state") == state]
        limit = max(1, min(int(limit or 50), 500))
        return {"rows": rows[:limit], "total": len(rows)}

    @contextmanager
    def change(self) -> Iterator[dict]:
        """`with store.change() as doc:` read, change, write (nothing is written when the block raises)."""
        with LOCK:
            doc = self.load()
            yield doc
            self.save(doc)

    # ── archive ──
    def _path(self, row_id: str):
        return self.pd.path(f"{ARCHIVE_DIR}/{row_id}.json")

    def archive_get(self, row_id: str) -> dict | None:
        if not row_id or "/" in row_id or row_id.startswith("."):
            return None
        r = ds.read_json(self._path(row_id), None)
        return r if isinstance(r, dict) else None

    def archive_index(self) -> list[dict]:
        """Every archived row without its item (id, kind, title, set, when, who, why), newest first."""
        with LOCK:
            if self._index is None:
                rows: list[dict] | None = None
                if ds.remote_mode(self._path("probe")):
                    try:
                        rows = ds.rows_all(ARCHIVE_TABLE, fields=list(LIGHT), order="-archivedAt")
                    except ds.DataStoreError:
                        rows = None
                if rows is None:
                    rows = []
                    for rel in ds.list_files(self.pd.path(ARCHIVE_DIR)):
                        r = ds.read_json(self.pd.path(f"{ARCHIVE_DIR}/{rel}"), None)
                        if isinstance(r, dict) and r.get("id"):
                            rows.append({k: r.get(k) for k in LIGHT if k in r})
                self._index = sorted(rows, key=lambda r: str(r.get("archivedAt") or ""), reverse=True)
            return list(self._index)

    def archive_list(self, q: str = "", source: str = "", kind: str = "", limit: int = 100, offset: int = 0, order: str = "-archivedAt") -> dict:
        rows = self.archive_index()
        counts: dict[str, dict[str, int]] = {"sourceSet": {}, "kind": {}}
        for r in rows:
            for f in counts:
                counts[f][str(r.get(f) or "")] = counts[f].get(str(r.get(f) or ""), 0) + 1
        if source:
            rows = [r for r in rows if r.get("sourceSet") == source]
        if kind:
            rows = [r for r in rows if r.get("kind") == kind]
        words = M._fold(q).split()
        if words:
            rows = [r for r in rows if all(w in M._fold(f"{r.get('title', '')} {r.get('reason', '')} {r.get('sourceId', '')} {(r.get('plan') or {}).get('title', '')}") for w in words)]
        key, rev = order.lstrip("-"), order.startswith("-")
        if key in LIGHT and key != "archivedAt":
            rows = sorted(rows, key=lambda r: str(r.get(key) or "").lower(), reverse=rev)
        elif not rev:
            rows = list(reversed(rows))
        total = len(rows)
        limit = max(1, min(int(limit or 100), 500))
        return {"rows": rows[offset:offset + limit], "total": total, "offset": offset, "limit": limit, "counts": counts}

    def move(self, doc: dict | None, put: list[dict] = (), delete: list[str] = ()) -> None:
        """One transaction: the store document (when given) + archive rows written + archive rows removed."""
        ops: list[dict] = []
        if doc is not None:
            doc["rev"] = int(doc.get("rev") or 0) + 1
            A.sync(doc)
            ops.append({"op": "put", "path": self.pd.path(STORE), "data": doc})
            ops += [{"op": "put", "path": self._log_path(r["id"]), "data": r} for r in self._log_rows(doc)]
        ops += [{"op": "put", "path": self._path(r["id"]), "data": r} for r in put]
        ops += [{"op": "delete", "path": self._path(i)} for i in delete]
        with LOCK:
            ds.batch(ops)
            if self._index is not None:
                gone = set(delete) | {r["id"] for r in put}
                self._index = sorted([r for r in self._index if r.get("id") not in gone] + [{k: r.get(k) for k in LIGHT if k in r} for r in put],
                                     key=lambda r: str(r.get("archivedAt") or ""), reverse=True)

    def forget_index(self) -> None:
        with LOCK:
            self._index = None


STORE_ = Store()


def get() -> Store:
    return STORE_


def counts(doc: dict) -> dict[str, Any]:
    by: dict[str, int] = {}
    for it in doc["items"]:
        by[it["status"]] = by.get(it["status"], 0) + 1
    return by
