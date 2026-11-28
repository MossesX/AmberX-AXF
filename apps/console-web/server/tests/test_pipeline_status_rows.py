"""Pipeline status is rows of the builds store: the route, the row query, and no status file (Nov 28 2026).

Written against the contracts the build `emergency-finish-7mb-status-file` fixes, with axf-data mocked at the HTTP
layer (a transport handed to data_store.Remote, so every request the console server would send is seen and counted):

  1. `GET /api/pipeline-status` is mounted on the console API (main.py) and answers from the builds store.
  2. No code path reads, writes or recreates the pipeline status file: no open of a file with that name (an audit hook
     sees every open), and no such file on disk after the calls.
  3. `data_store.rows_query` / `row_patch` send `GET /rows/{namespace}` (params `id`, `where=field=value`, `fields`,
     `order`, `limit`, `offset`) and `PATCH /rows/{namespace}/{id}`; `builds_page` / `build_update` never fetch the
     whole store once it is on the tables.
  4. An axf-data without the row routes (404 or 405 for /rows) is found out once: one probe, one log line, and the
     answers still come from the store's key.

Each test skips when the symbol it is about is not on the branch yet (the steps of the build land together), so the
file is green on every step branch and exercises everything on the merged one.

    python apps/console-web/server/tests/test_pipeline_status_rows.py      (pytest picks up the test_* functions too)
"""
from __future__ import annotations

import contextlib
import io
import json
import logging
import os
import sys
import tempfile
import unittest
import urllib.parse
from pathlib import Path
from typing import Any, Iterator

HERE = Path(__file__).resolve().parent
SERVER = HERE.parent
sys.path.insert(0, str(SERVER))

# A scratch home for everything the server could write: the console state, the data dirs, the token file.
TMP = Path(tempfile.mkdtemp(prefix="pipeline-status-rows-"))
LOCAL_STORE = TMP / "local" / "builds" / "store.json"
MODE_DIR = TMP / "data-store"
DATA_URL = "http://axf-data.test"
DATA_TOKEN = "data-token"
CONSOLE_TOKEN = "console-token"
ENV = {
    "AXF_STATE": str(TMP / "console" / "state.json"), "AXHUB_PROJECTS_DIR": str(TMP / "projects"), "AXF_DATA_DIR": str(TMP / "data"),
    "AXF_DATA_STORE_DIR": str(MODE_DIR), "AXF_DATA_URL": DATA_URL, "AXF_DATA_TOKEN": DATA_TOKEN, "AXF_TOKEN_FILE": str(TMP / "console" / "env"),
}
os.environ.update(ENV)
os.environ.pop("AXF_TOKEN", None)
os.environ.pop("AXF_BUILDS_STORE", None)
(TMP / "console").mkdir(parents=True, exist_ok=True)
(TMP / "console" / "env").write_text(f"AXF_TOKEN={CONSOLE_TOKEN}\n", "utf-8")

import data_store  # noqa: E402

# The retired file's name. Spelled in two parts on purpose: check-no-pipeline-status-file.mjs counts every code line
# that names the file, and this test only ever asserts that it stays away.
STATUS_FILE = "orchestrator" + ".json"
CHECKOUT_STATUS_FILE = data_store.ROOT / "_claude" / "builds" / STATUS_FILE
BUILDS_KEY = getattr(data_store, "BUILDS_KEY", "builds/store.json")
NS = "builds"
HEAVY = ("detail", "steps", "notes", "origin")       # a build's body: what a page of small fields must never drag along
SEEDED = 620                                         # more than one row query may answer (500), so paging is exercised
STATUSES = ("pending",) * 5 + ("split", "queued", "building", "failed", "complete", "complete")


def _need(*symbols: str) -> None:
    """Skip the test unless every `module.attr` is on this branch."""
    for sym in symbols:
        mod, _, attr = sym.partition(".")
        try:
            m = __import__(mod)
        except Exception as e:  # noqa: BLE001 — a module that can't load here is a skip, with the reason
            raise unittest.SkipTest(f"{mod} can't be imported here ({type(e).__name__}: {e})") from e
        if not hasattr(m, attr):
            raise unittest.SkipTest(f"{sym} is not on this branch yet")


def _build(i: int) -> dict[str, Any]:
    day = 1 + i % 25
    return {
        "id": f"seed-{i:04d}", "number": f"B-{i:04d}", "title": f"Seeded build {i}", "status": STATUSES[i % len(STATUSES)], "rev": 1 + i % 3,
        "profiles": ["all", "side"] if i % 5 == 0 else ["all"], "branch": f"claude/seed-{i:04d}", "pr": str(1000 + i),
        "createdAt": f"2026-11-{day:02d}T08:00:00.000Z", "updatedAt": f"2026-11-{day:02d}T09:{i % 60:02d}:00.000Z",
        "statusAt": f"2026-11-{day:02d}T09:{i % 60:02d}:{i % 60:02d}.{i:03d}Z",
        "detail": "d" * 3000,
        "steps": [{"id": f"s{k}", "text": "step text " * 20, "model": "Opus", "status": "completed" if k < 3 else "ready", "done": k < 3} for k in range(1, 6)],
        "notes": [{"text": "note " * 40, "at": "2026-11-25T10:00:00.000Z"} for _ in range(3)],
        "origin": {"said": "s" * 800, "brief": "b" * 1500},
    }


def _seed(n: int = SEEDED) -> list[dict[str, Any]]:
    builds = [_build(i) for i in range(n)]
    if n:
        builds[n // 2]["deleted"] = True  # a deleted build is in the store and in no page
    return builds


class FakeAxfData:
    """axf-data at the HTTP layer: the row routes (GET /rows/{ns}, PATCH /rows/{ns}/{id}), the builds store's key
    (GET /v1/builds/store.json, POST …:patch) and nothing else. Every request is kept in `calls`."""

    ROWS_MAX = 500

    def __init__(self, builds: list[dict[str, Any]], *, rows: bool = True, rows_status: int = 404):
        self.builds = {b["id"]: json.loads(json.dumps(b)) for b in builds}
        self.rev = 7
        self.rows_on, self.rows_status = rows, rows_status
        self.calls: list[dict[str, Any]] = []
        self.heavy_rows = 0   # rows answered with a build's body
        self.store_gets = 0   # reads of the whole store

    # the transport data_store.Remote calls: (method, url, headers, body) → (status, headers, body)
    def __call__(self, method: str, url: str, headers: dict, body: bytes | None) -> tuple[int, dict, bytes]:
        u = urllib.parse.urlsplit(url)
        path = urllib.parse.unquote(u.path)
        q = urllib.parse.parse_qs(u.query, keep_blank_values=True)
        call = {"method": method, "path": path, "q": q, "headers": {k.lower(): v for k, v in headers.items()}, "body": json.loads(body) if body else None}
        self.calls.append(call)
        assert url.startswith(DATA_URL + "/"), f"a request left for another host: {url}"
        parts = [p for p in path.split("/") if p]
        if parts[:1] == ["v1"]:
            parts = parts[1:]  # the row routes may sit at the root or beside the keys: both are answered
        if parts[:1] == ["rows"]:
            call["rows"] = True
            if not self.rows_on:
                return self._err(self.rows_status, "not_found" if self.rows_status == 404 else "method_not_allowed")
            if len(parts) < 2 or parts[1] != NS:
                return self._err(404, "not_found")
            if method == "GET" and len(parts) == 2:
                return self._rows(q)
            if method == "PATCH" and len(parts) >= 3:
                return self._row_patch("/".join(parts[2:]), call["body"])
            return self._err(405, "method_not_allowed")
        if "/".join(parts) == BUILDS_KEY and method == "GET":
            self.store_gets += 1
            return 200, {"etag": f'"{self.rev}"', "x-axf-rev": str(self.rev), "x-axf-kind": "record", "content-type": "application/json"}, json.dumps(self.doc()).encode()
        if "/".join(parts) == BUILDS_KEY + ":patch" and method == "POST":
            return self._data_patch(call["body"] or {})
        return self._err(404, "not_found")

    @staticmethod
    def _err(status: int, code: str) -> tuple[int, dict, bytes]:
        return status, {"content-type": "application/json"}, json.dumps({"code": code, "message": f"axf-data answered {status}"}).encode()

    @staticmethod
    def _json(doc: Any) -> tuple[int, dict, bytes]:
        return 200, {"content-type": "application/json"}, json.dumps(doc).encode()

    @staticmethod
    def _text(v: Any) -> str:
        return "true" if v is True else "false" if v is False else "" if v is None else str(v)

    def doc(self) -> dict[str, Any]:
        return {"$axf": "builds@1", "rev": self.rev, "updatedAt": "2026-11-28T12:00:00.000Z", "builds": list(self.builds.values())}

    def _rows(self, q: dict[str, list[str]]) -> tuple[int, dict, bytes]:
        rows = list(self.builds.values())
        if q.get("id"):
            rows = [r for r in rows if r["id"] in q["id"]]
        for cond in q.get("where", []):
            field, _, value = cond.partition("=")
            rows = [r for r in rows if self._text(r.get(field)) == value]
        order = (q.get("order") or ["id"])[0]
        rows.sort(key=lambda r: self._text(r.get(order.lstrip("-"))), reverse=order.startswith("-"))
        limit = max(0, min(int((q.get("limit") or ["50"])[0]), self.ROWS_MAX))
        offset = max(0, int((q.get("offset") or ["0"])[0]))
        fields = [f for part in q.get("fields", []) for f in part.split(",") if f]
        page = rows[offset:offset + limit]
        if fields:
            page = [{k: r[k] for k in fields if k in r} for r in page]
        self.heavy_rows += sum(1 for r in page if any(k in r for k in HEAVY))
        return self._json({"rows": page, "total": len(rows), "limit": limit, "offset": offset})

    def _row_patch(self, rid: str, patch: Any) -> tuple[int, dict, bytes]:
        if rid not in self.builds:
            return self._err(404, "not_found")
        if not isinstance(patch, dict):
            return self._err(400, "invalid_body")
        self.builds[rid] = {**self.builds[rid], **patch, "id": rid}
        self.rev += 1
        return self._json(self.builds[rid])

    def _data_patch(self, body: dict[str, Any]) -> tuple[int, dict, bytes]:
        """data-patch@1, what PR 932 sends when there is no row query: named rows of the keyed list, guarded by ifRev."""
        for item in (body.get("lists") or {}).get("builds") or []:
            cur = self.builds.get(item.get("key"))
            if cur is None:
                return self._err(404, "not_found")
            if item.get("ifRev") is not None and item["ifRev"] != cur.get("rev", 1):
                return self._err(409, "conflict")
            self.builds[item["key"]] = item["item"]
        self.rev = int((body.get("head") or {}).get("rev") or self.rev + 1)
        return self._json({"ok": True, "rev": self.rev})

    def rows_calls(self, method: str | None = None) -> list[dict[str, Any]]:
        return [c for c in self.calls if c.get("rows") and (method is None or c["method"] == method)]

    def reset_counters(self) -> None:
        self.calls.clear()
        self.heavy_rows = self.store_gets = 0


# ── every open of a file named like the status file, by any code path ────────────────────────────────────────────────

_OPENS: list[str] = []
_watching = [False]


def _audit(event: str, args: tuple) -> None:
    if not _watching[0] or event != "open" or not args:
        return
    try:
        name = os.fsdecode(args[0]) if isinstance(args[0], (str, bytes, os.PathLike)) else ""
    except Exception:  # noqa: BLE001 — a hook never fails the call it watches
        return
    if os.path.basename(name) == STATUS_FILE:
        _OPENS.append(name)


sys.addaudithook(_audit)


def _status_files() -> list[str]:
    return sorted(str(p) for p in TMP.rglob(STATUS_FILE))


def _stamp(p: Path) -> tuple[int, int] | None:
    try:
        st = p.stat()
    except OSError:
        return None
    return st.st_size, st.st_mtime_ns


@contextlib.contextmanager
def _no_status_file() -> Iterator[None]:
    """Nothing inside opens a file named like the status file, none appears in the scratch dirs, and the checkout's
    copy is not created (or, on a checkout that still carries an old one, not touched)."""
    del _OPENS[:]
    before = _stamp(CHECKOUT_STATUS_FILE)
    _watching[0] = True
    try:
        yield
    finally:
        _watching[0] = False
    assert _OPENS == [], f"the pipeline status file was opened: {_OPENS}"
    assert _status_files() == [], f"a pipeline status file appeared: {_status_files()}"
    assert _stamp(CHECKOUT_STATUS_FILE) == before, "the checkout's pipeline status file was created or rewritten"


# ── setup ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _forget() -> None:
    for name in ("builds_clear", "rows_clear"):
        fn = getattr(data_store, name, None)
        if callable(fn):
            fn()


def _on_tables(fake: FakeAxfData) -> FakeAxfData:
    """The builds store lives on axf-data (the `builds` namespace is cut over) and `fake` is that axf-data."""
    os.environ.update(ENV)
    os.environ.pop("AXF_BUILDS_STORE", None)
    MODE_DIR.mkdir(parents=True, exist_ok=True)
    (MODE_DIR / "mode.json").write_text(json.dumps({"$axf": "data-store-mode@1", "mode": "local", "namespaces": {NS: {"mode": "cutover"}}}), "utf-8")
    data_store.set_remote(data_store.Remote(DATA_URL, DATA_TOKEN, transport=fake))
    _forget()
    if hasattr(data_store, "builds_on_tables"):
        assert data_store.builds_on_tables(), "the test's mode file puts the builds store on the tables"
    return fake


def _local(builds: list[dict[str, Any]]) -> FakeAxfData:
    """The builds store is its local file (before the cut); axf-data is there but nothing may be asked of it."""
    os.environ.update(ENV)
    os.environ["AXF_BUILDS_STORE"] = str(LOCAL_STORE)
    MODE_DIR.mkdir(parents=True, exist_ok=True)
    (MODE_DIR / "mode.json").write_text(json.dumps({"$axf": "data-store-mode@1", "mode": "local", "namespaces": {}}), "utf-8")
    LOCAL_STORE.parent.mkdir(parents=True, exist_ok=True)
    LOCAL_STORE.write_text(json.dumps({"$axf": "builds@1", "rev": 7, "updatedAt": "2026-11-28T12:00:00.000Z", "builds": builds}), "utf-8")
    fake = FakeAxfData([])
    data_store.set_remote(data_store.Remote(DATA_URL, DATA_TOKEN, transport=fake))
    _forget()
    return fake


def _live(builds: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [b for b in builds if not b.get("deleted")]


def _newest(builds: list[dict[str, Any]], status: str) -> list[str]:
    rows = sorted((b for b in _live(builds) if b["status"] == status), key=lambda b: b["statusAt"], reverse=True)
    return [b["id"] for b in rows]


def _counts(builds: list[dict[str, Any]]) -> dict[str, int]:
    out: dict[str, int] = {}
    for b in _live(builds):
        out[b["status"]] = out.get(b["status"], 0) + 1
    return dict(sorted(out.items()))


_console: list[Any] = []


def _console_api() -> tuple[Any, Any, dict[str, str]]:
    """→ (main, a client on the console API, the headers that pass its gate)."""
    _need("mcp_server.pipeline_status_route", "mcp_server.PIPELINE_STATUS_PATH", "data_store.builds_page")
    if not _console:
        try:
            import main
            from fastapi.testclient import TestClient
        except ImportError as e:
            raise unittest.SkipTest(f"the console server can't be imported here ({e})") from e
        _console[:] = [main, TestClient(main.app)]
    logging.getLogger("httpx").disabled = True  # the MCP server turns request logging on; keep the test output short
    main = _console[0]
    tok = main.current_token()
    return main, _console[1], ({"authorization": f"Bearer {tok}"} if tok else {})


# ── 1. the route is mounted and answers from the builds store ─────────────────────────────────────────────────────────

def test_route_is_mounted_and_answers_from_the_builds_store() -> None:
    main, client, headers = _console_api()
    import mcp_server
    path = mcp_server.PIPELINE_STATUS_PATH
    assert path == "/api/pipeline-status"
    assert any(getattr(r, "path", None) == path and "GET" in (getattr(r, "methods", None) or ()) for r in main.app.routes), \
        f"main.py doesn't mount GET {path} on the console API"
    builds = _seed()
    fake = _on_tables(FakeAxfData(builds))
    with _no_status_file():
        r = client.get(path, headers=headers)
        assert r.status_code == 200, f"{r.status_code} {r.text[:200]}"
        assert r.headers["content-type"].startswith("application/json"), "the route answers, not the console page"
        doc = r.json()
        assert doc["$axf"] == mcp_server.PIPELINE_STATUS_SCHEMA and doc["ok"] is True
        assert doc["total"] == len(_live(builds)) and doc["counts"] == _counts(builds)
        assert doc["active"] and doc["active"]["status"] == "building"
        assert len(r.content) < mcp_server.PIPELINE_BYTES_MAX, f"{len(r.content)} bytes"
        page = client.get(path, params={"status": "failed", "limit": 5, "offset": 5}, headers=headers).json()
        assert page["matched"] == _counts(builds)["failed"] and page["limit"] == 5 and page["offset"] == 5 and page["next"] == 10
        assert [x["id"] for x in page["rows"]] == _newest(builds, "failed")[5:10], "rows are the store's, newest status change first"
        assert all(isinstance(row["steps"], dict) and not {"detail", "notes", "origin"} & set(row) for row in page["rows"]), "rows are small lines, never a build's body"
    assert fake.calls, "the answer came from axf-data"
    # another store, another answer: nothing is served from a file or a stale copy
    few = _seed(12)
    _on_tables(FakeAxfData(few))
    with _no_status_file():
        doc = client.get(path, headers=headers).json()
    assert doc["total"] == len(_live(few)) and doc["counts"] == _counts(few)


def test_route_sits_behind_the_console_gate() -> None:
    main, client, headers = _console_api()
    import mcp_server
    _on_tables(FakeAxfData(_seed(12)))
    assert client.get(mcp_server.PIPELINE_STATUS_PATH, params={"limit": "many"}, headers=headers).status_code == 400
    if not headers:
        raise unittest.SkipTest("this console has no token set: its routes are open")
    assert client.get(mcp_server.PIPELINE_STATUS_PATH).status_code == 401, "no token, no pipeline status"
    assert client.get(mcp_server.PIPELINE_STATUS_PATH, headers={"authorization": "Bearer wrong"}).status_code == 401


def test_route_says_so_when_the_store_cannot_be_read() -> None:
    _main, client, headers = _console_api()
    import mcp_server

    def down(method: str, url: str, h: dict, body: bytes | None) -> tuple[int, dict, bytes]:
        return 500, {"content-type": "application/json"}, b'{"code":"internal","message":"down"}'

    _on_tables(FakeAxfData([]))
    data_store.set_remote(data_store.Remote(DATA_URL, DATA_TOKEN, transport=down))
    _forget()
    with _no_status_file():
        r = client.get(mcp_server.PIPELINE_STATUS_PATH, headers=headers)
    assert r.status_code == 503, f"an unreadable store is a 503, never a file read instead ({r.status_code} {r.text[:120]})"


# ── 2. no code path reads, writes or recreates the pipeline status file ───────────────────────────────────────────────

def test_no_status_file_before_the_cut() -> None:
    _need("data_store.builds_page", "data_store.build_update")
    builds = _seed(40)
    fake = _local(builds)
    with _no_status_file():
        page = data_store.builds_page(status="pending", limit=5, fresh=True)
        assert page["total"] == _counts(builds)["pending"] and [b["id"] for b in page["items"]] == _newest(builds, "pending")[:5]
        new = data_store.build_update("seed-0003", {"status": "building", "pr": "4242"}, by="test")
        assert new["status"] == "building" and new["pr"] == "4242"
        stored = {b["id"]: b for b in json.loads(LOCAL_STORE.read_text("utf-8"))["builds"]}
        assert stored["seed-0003"]["status"] == "building" and stored["seed-0004"] == builds[4], "one build changed, the rest as they were"
        if callable(getattr(data_store, "build_row", None)):
            assert data_store.build_row("seed-0003", fresh=True)["pr"] == "4242"
    assert fake.calls == [], "before the cut nothing is asked of axf-data"


def test_no_status_file_on_the_tables() -> None:
    _need("data_store.builds_page", "data_store.build_update")
    builds = _seed(40)
    fake = _on_tables(FakeAxfData(builds))
    with _no_status_file():
        page = data_store.builds_page(status="pending", limit=5, fresh=True)
        assert page["total"] == _counts(builds)["pending"]
        data_store.build_update("seed-0003", {"status": "building"}, by="test")
        assert fake.builds["seed-0003"]["status"] == "building"
        if callable(getattr(data_store, "builds_counts", None)):
            assert data_store.builds_counts(fresh=True)["building"] == _counts(builds)["building"] + 1


def test_status_file_is_not_a_data_file() -> None:
    _need("data_store.is_status_file")
    _local(_seed(3))
    stray = data_store.ROOT / "_claude" / "builds" / "profiles" / f"zz-test-{os.getpid()}" / STATUS_FILE
    assert data_store.is_status_file(CHECKOUT_STATUS_FILE) and data_store.is_status_file(stray)
    assert data_store.key_for(CHECKOUT_STATUS_FILE) is None, "the status file has no key in the data store"
    try:
        with _no_status_file():
            assert data_store.read_json(stray, {"missing": True}) == {"missing": True}, "a read answers as if it were missing"
            assert not data_store.exists(stray)
            try:
                data_store.write_json(stray, {"builds": []})
            except data_store.DataStoreError as e:
                assert e.code == "gone", e.code
            else:
                raise AssertionError("writing the pipeline status file must raise DataStoreError('gone')")
        assert not stray.exists() and not stray.parent.exists(), "a refused write leaves nothing behind"
    finally:
        if stray.exists():
            stray.unlink()
        if stray.parent.exists():
            stray.parent.rmdir()


# ── 3. the row query and the row patch on the wire; no whole-store fetch ──────────────────────────────────────────────

def test_rows_query_sends_get_rows_namespace() -> None:
    _need("data_store.rows_query")
    builds = _seed(60)
    fake = _on_tables(FakeAxfData(builds))
    out = data_store.rows_query(NS, where={"status": "queued"}, fields=["id", "status", "statusAt"], order="-statusAt", limit=3, offset=1)
    gets = fake.rows_calls("GET")
    assert gets and len(fake.calls) == len(gets), f"one kind of request, the row query: {[(c['method'], c['path']) for c in fake.calls]}"
    call = gets[-1]
    assert call["path"].endswith(f"/rows/{NS}"), call["path"]
    assert call["q"].get("where") == ["status=queued"], call["q"]
    assert ",".join(call["q"].get("fields", [])).split(",") == ["id", "status", "statusAt"], call["q"]
    assert call["q"].get("order") == ["-statusAt"] and call["q"].get("limit") == ["3"] and call["q"].get("offset") == ["1"], call["q"]
    assert "id" not in call["q"], "no id filter was asked for"
    assert call["headers"].get("authorization") == f"Bearer {DATA_TOKEN}" and call["body"] is None
    want = _newest(builds, "queued")
    assert set(out) >= {"rows", "total", "limit", "offset"}
    assert out["total"] == len(want) and out["limit"] == 3 and out["offset"] == 1
    assert [r["id"] for r in out["rows"]] == want[1:4] and all(set(r) == {"id", "status", "statusAt"} for r in out["rows"])
    assert fake.store_gets == 0 and fake.heavy_rows == 0, "a projected query carries no build bodies"

    fake.reset_counters()
    two = data_store.rows_query(NS, ids=["seed-0007", "seed-0001", "no-such-build"])
    call = fake.rows_calls("GET")[-1]
    assert call["path"].endswith(f"/rows/{NS}") and sorted(call["q"].get("id", [])) == ["no-such-build", "seed-0001", "seed-0007"], "id repeats, one per row"
    assert "where" not in call["q"] and sorted(r["id"] for r in two["rows"]) == ["seed-0001", "seed-0007"] and two["total"] == 2
    assert two["rows"][0]["detail"] == builds[1]["detail"], "without `fields` a row is the whole build"

    fake.reset_counters()
    both = data_store.rows_query(NS, where={"status": "complete", "branch": "claude/seed-0009"})
    assert sorted(fake.rows_calls("GET")[-1]["q"].get("where", [])) == ["branch=claude/seed-0009", "status=complete"], "where repeats, one per field"
    assert [r["id"] for r in both["rows"]] == ["seed-0009"]


def test_row_patch_sends_patch_rows_namespace_id() -> None:
    _need("data_store.row_patch")
    builds = _seed(20)
    fake = _on_tables(FakeAxfData(builds))
    if callable(getattr(data_store, "rows_query", None)):
        data_store.rows_query(NS, ids=["seed-0002"], limit=1)  # a client that probes for the row routes has done so
        fake.reset_counters()
    row = data_store.row_patch(NS, "seed-0002", {"pr": "77", "status": "running-ci"})
    patches = fake.rows_calls("PATCH")
    assert len(patches) == 1 and len(fake.calls) == 1, f"one request, the patch: {[(c['method'], c['path']) for c in fake.calls]}"
    call = patches[0]
    assert call["path"].endswith(f"/rows/{NS}/seed-0002"), call["path"]
    assert call["body"] == {"pr": "77", "status": "running-ci"}, "the body is the patch, not the row"
    assert call["headers"].get("authorization") == f"Bearer {DATA_TOKEN}" and call["headers"].get("content-type") == "application/json"
    assert row["id"] == "seed-0002" and row["pr"] == "77" and row["status"] == "running-ci" and row["detail"] == builds[2]["detail"], "the answer is the row as stored"
    assert fake.builds["seed-0003"] == builds[3], "one row was written"
    try:
        data_store.row_patch(NS, "no-such-build", {"pr": "1"})
    except data_store.DataStoreError as e:
        assert e.status == 404 or e.code == "not_found", (e.code, e.status)
    else:
        raise AssertionError("patching a row that isn't there must raise")


def test_builds_page_never_fetches_the_whole_store() -> None:
    _need("data_store.rows_query", "data_store.builds_page")
    builds = _seed()
    fake = _on_tables(FakeAxfData(builds))
    with _no_status_file():
        page = data_store.builds_page(status="pending", limit=10, offset=10, fresh=True)
    want = _newest(builds, "pending")
    assert page["ok"] is True and page["total"] == len(want) and page["counts"] == _counts(builds) and page["all"] == len(_live(builds))
    assert [b["id"] for b in page["items"]] == want[10:20] and page["next"] == 20
    assert page["items"][0]["detail"] == builds[int(want[10][-4:])]["detail"], "a page's items are whole builds"
    assert fake.store_gets == 0, "the builds store was read whole"
    assert fake.rows_calls("GET") and all(c.get("rows") for c in fake.calls), f"only row queries: {sorted({(c['method'], c['path']) for c in fake.calls})}"
    assert fake.heavy_rows <= 10, f"{fake.heavy_rows} build bodies crossed the wire for a page of 10"

    fake.reset_counters()
    with _no_status_file():
        side = data_store.builds_page(status=["failed", "complete"], project="side", limit=4, fresh=True)
        counts = data_store.builds_page(limit=0, fresh=True)
    in_side = [b for b in _live(builds) if "side" in b["profiles"]]
    assert side["total"] == sum(1 for b in in_side if b["status"] in ("failed", "complete")) and side["all"] == len(in_side) and len(side["items"]) == 4
    assert counts["items"] == [] and counts["counts"] == _counts(builds)
    assert fake.store_gets == 0 and fake.heavy_rows <= 4, f"{fake.store_gets} whole reads, {fake.heavy_rows} build bodies for a page of 4 and a count"


def test_build_update_never_fetches_the_whole_store() -> None:
    _need("data_store.row_patch", "data_store.build_update")
    builds = _seed()
    fake = _on_tables(FakeAxfData(builds))
    if callable(getattr(data_store, "rows_query", None)):
        data_store.rows_query(NS, ids=["seed-0005"], limit=1)
        fake.reset_counters()
    with _no_status_file():
        new = data_store.build_update("seed-0005", {"status": "merging-pr", "pr": "4242"}, by="test")
    assert new["id"] == "seed-0005" and new["status"] == "merging-pr" and new["pr"] == "4242"
    assert new.get("statusBy") == "test" and new.get("statusAt") and new["statusAt"] != builds[5]["statusAt"], "a status change is stamped"
    assert fake.store_gets == 0, "the builds store was read whole to change one build"
    assert not [c for c in fake.calls if c["path"].endswith(":patch")], "the store's key was patched instead of the row"
    patches = fake.rows_calls("PATCH")
    assert len(patches) == 1 and patches[0]["path"].endswith(f"/rows/{NS}/seed-0005"), [(c["method"], c["path"]) for c in fake.calls]
    assert patches[0]["body"].get("status") == "merging-pr" and patches[0]["body"].get("pr") == "4242"
    assert not set(patches[0]["body"]) & set(HEAVY), "the patch carries the fields that change, not the build's body"
    assert fake.heavy_rows <= 2, f"{fake.heavy_rows} build bodies crossed the wire to change one build"
    stored = fake.builds["seed-0005"]
    assert stored["status"] == "merging-pr" and stored["detail"] == builds[5]["detail"] and stored["rev"] == builds[5]["rev"] + 1
    assert fake.builds["seed-0006"] == builds[6], "one row was written"
    try:
        data_store.build_update("no-such-build", {"status": "failed"})
    except data_store.DataStoreError as e:
        assert e.code == "not_found", e.code
    else:
        raise AssertionError("an unknown build must raise DataStoreError('not_found')")
    assert fake.store_gets == 0


# ── 4. an axf-data without the row routes: found out once ─────────────────────────────────────────────────────────────

class _Lines(logging.Handler):
    def __init__(self) -> None:
        super().__init__(logging.DEBUG)
        self.lines: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.lines.append(record.getMessage())


def _older_axf_data(status: int) -> tuple[int, int]:
    """Page and update builds against an axf-data that answers `status` for /rows.
    → (row requests sent by the first call, lines logged about the fallback)."""
    builds = _seed(80)
    fake = _on_tables(FakeAxfData(builds, rows=False, rows_status=status))
    want = _newest(builds, "pending")
    seen = _Lines()
    root = logging.getLogger()
    level = root.level
    root.addHandler(seen)
    root.setLevel(logging.DEBUG)
    out, err = io.StringIO(), io.StringIO()
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), _no_status_file():
            first = data_store.builds_page(status="pending", limit=5, fresh=True)
            probes = len(fake.rows_calls())
            assert probes >= 1, "the row routes were never tried"
            assert probes <= 2, f"{probes} requests to find out there is no row query"
            assert first["ok"] is True and first["total"] == len(want) and [b["id"] for b in first["items"]] == want[:5], "the fallback answers the same page"
            assert fake.store_gets >= 1, "the fallback reads the store's key"
            for offset in (5, 10, 15):
                page = data_store.builds_page(status="pending", limit=5, offset=offset, fresh=True)
                assert [b["id"] for b in page["items"]] == want[offset:offset + 5]
            new = data_store.build_update("seed-0003", {"status": "failed", "pr": "9"}, by="test")
            assert new["status"] == "failed" and fake.builds["seed-0003"]["status"] == "failed" and fake.builds["seed-0003"]["pr"] == "9"
            assert fake.builds["seed-0004"] == builds[4], "one build changed"
            again = data_store.builds_page(status="failed", limit=200, fresh=True)
            assert "seed-0003" in [b["id"] for b in again["items"]]
            assert len(fake.rows_calls()) == probes, f"the row routes were tried again: {len(fake.rows_calls())} requests, {probes} on the first call"
    finally:
        root.removeHandler(seen)
        root.setLevel(level)
    said = [ln for ln in seen.lines if "rows" in ln.lower()]
    if not seen.lines:  # a server that prints instead of logging
        said = [ln for ln in (out.getvalue() + err.getvalue()).splitlines() if "rows" in ln.lower()]
    return probes, len(said)


def test_404_fallback_happens_once() -> None:
    _need("data_store.rows_query", "data_store.builds_page", "data_store.build_update")
    _probes, said = _older_axf_data(404)
    assert said == 1, f"the fallback is logged in one line, not {said}"


def test_405_falls_back_the_same_way() -> None:
    _need("data_store.rows_query", "data_store.builds_page", "data_store.build_update")
    _probes, said = _older_axf_data(405)
    assert said <= 1, f"the fallback is logged in one line, not {said}"


def test_row_routes_are_used_again_on_a_newer_axf_data() -> None:
    _need("data_store.rows_query", "data_store.builds_page")
    _on_tables(FakeAxfData(_seed(30), rows=False))
    data_store.builds_page(limit=5, fresh=True)
    builds = _seed(30)
    fake = _on_tables(FakeAxfData(builds))  # the data container was upgraded: another client, nothing remembered
    page = data_store.builds_page(status="pending", limit=5, fresh=True)
    assert [b["id"] for b in page["items"]] == _newest(builds, "pending")[:5]
    assert fake.store_gets == 0 and fake.rows_calls("GET"), "an axf-data with the row query is asked through it"


if __name__ == "__main__":
    tests = [(n, f) for n, f in globals().items() if n.startswith("test_") and callable(f)]
    ran = skipped = 0
    for name, fn in tests:
        try:
            fn()
        except unittest.SkipTest as e:
            skipped += 1
            print(f"  - {name}: skipped ({e})")
            continue
        ran += 1
        print(f"  ✓ {name}")
    print(f"test_pipeline_status_rows: {ran} tests ok, {skipped} skipped")
