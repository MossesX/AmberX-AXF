"""The console server's data layer: the same calls as `axf_server.storage`, routed by data-store-mode@1.

Brett, Nov 15 2026: "the console goes down, all the data is still available, all the notes are available, and the
builds keep running. That's what I need."

    import data_store as ds
    ds.read_json(path, default)      ds.write_json(path, data, …)      ds.append_jsonl(path, entry, …)
    ds.read_text(path, default)      ds.write_text(path, text, …)      ds.write_bytes(path, data, …)
    ds.private_dir(path)             ds.plugin(folder).read_json("items.json", [])   (a plugin's lifecycle dataDir)
    ds.key_for(path)                 the data-store@1 key a file maps to (None = it always stays local)

Every call takes the same arguments as storage.* and answers the same way. What happens underneath depends on the
mode of the key's namespace (framework/core/data-store-mode.mjs, the document at <data>/data-store/mode.json):

  local     storage.* on the file, nothing else (the default: no behaviour change until a namespace is moved)
  shadow    the file first (its answer is the caller's answer), then the same write to axf-data; reads come from the
            file and a background check compares its hash with axf-data's. A difference or a failed mirror write is a
            data-drift@1 line in <data>/data-store/drift/<ns>.jsonl, never an error for the caller
  cutover   axf-data only. Writes re-read the etag and retry on a conflict; if axf-data can't be reached a read falls
            back to the local read-only copy (logged) and a write raises DataStoreError('unavailable')
  rollback  reads from axf-data, writes raise DataStoreError('read_only') until the rollback finishes

Paths map to keys through framework/schemas/data-store-paths.json (the migration map as rules). axf-data is reached at
AXF_DATA_URL with AXF_DATA_TOKEN (conf/env/console.env from deploy/install-data.sh). No token or body is ever logged.

Build status has one home, the builds store (builds@1, the `builds/store.json` key: rows on Postgres after the cut):

    ds.builds_page(status=…, project=…, limit=…, offset=…)   builds-page@1: one page of builds plus counts per status
    ds.build_row(build_id)                                    one build, or None
    ds.build_update(build_id, {"status": …, "pr": …})         a patch of that build's row only
    ds.rows_query("builds", where={"status": "queued"})       axf-data's row query: filter, order and page in the database
    ds.row_patch("builds", build_id, {"pr": "12"})            merge some fields into one row

After the cut a page of builds and a build update go through the row query (GET /rows/{namespace}, PATCH
/rows/{namespace}/{id}), so neither loads the whole store. An axf-data from before the row query (it answers 404 or
405) is read through the store's key instead, logged once.

The retired pipeline status file (_claude/builds/orchestrator.json and each profile's copy) is not a data file any
more: it has no key, a read answers as if it were missing, a write raises DataStoreError('gone'), and nothing here
caches, mirrors or recreates it (`is_status_file`).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import queue
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable

import axf_framework  # noqa: F401 — framework/python on sys.path
from axf_server import storage

private_dir = storage.private_dir
ROOT = Path(os.environ.get("AXF_ROOT") or Path(__file__).resolve().parents[3])
MODES = ("local", "shadow", "cutover", "rollback")
_SEGMENT = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$")
_FOLDER = re.compile(r"^[a-z0-9][a-z0-9-]*$")
# The retired pipeline status file: the old whole-document export of every build, in the checkout or a data dir.
_STATUS_FILE = re.compile(r"(^|/)_claude/builds/(profiles/[^/]+/)?orchestrator\.json$")
BUILDS_KEY = "builds/store.json"
BUILDS_REL = Path("_claude") / "builds" / "store.json"
BUILDS_NS = "builds"  # the builds store's rows on axf-data (services/axf-data/tables.py BUILDS)
PAGE_MAX = 200
ROWS_MAX = 500  # the most rows axf-data answers in one row query
log = logging.getLogger("axf.data_store")


class DataStoreError(Exception):
    def __init__(self, code: str, message: str = "", status: int = 0, **extra: Any):
        super().__init__(message or code)
        self.code, self.status, self.extra = code, status, extra


# ── where things are ──────────────────────────────────────────────────────────────────────────────────────────────────

def _roots() -> dict[str, Path]:
    data = Path(os.environ["AXF_STATE"]).parent if os.environ.get("AXF_STATE") else ROOT / ".axf-console"
    return {"plugins": Path(os.environ.get("AXF_PLUGINS_DATA_DIR") or data / "plugins"), "data": data, "repo": ROOT,
            "projects": Path(os.environ.get("AXHUB_PROJECTS_DIR") or "/projects")}


def _registry() -> tuple[dict, dict]:
    reg = json.loads((ROOT / "framework/schemas/data-store.json").read_text("utf-8"))
    paths = json.loads((ROOT / "framework/schemas/data-store-paths.json").read_text("utf-8"))
    return reg, paths


_REG, _PATHS = _registry()
_RULES = {root: [(re.compile(r["re"]), r["to"]) for r in rules] for root, rules in _PATHS["rules"].items()}
NAMESPACES: dict = _REG["namespaces"]


def valid_key(key: str) -> bool:
    ns, _, path = key.partition("/")
    if ns not in NAMESPACES or NAMESPACES[ns].get("internal") or not path or len(key) > _REG["limits"]["keyChars"]:
        return False
    segs = path.split("/")
    if not all(_SEGMENT.match(s) and s not in (".", "..") for s in segs):
        return False
    return not NAMESPACES[ns].get("open") or (len(segs) >= 2 and bool(_FOLDER.match(segs[0])))


def short_segment(seg: str) -> str:
    """A segment over 80 characters → its start + '--' + 16 hex of its SHA-256 + its extension, 80 in all (longSegments)."""
    if len(seg) <= 80:
        return seg
    m = re.search(r"(\.[A-Za-z0-9]{1,8})$", seg)
    ext = m.group(1) if m else ""
    return f"{seg[:62 - len(ext)]}--{hashlib.sha256(seg.encode('utf-8')).hexdigest()[:16]}{ext}"


def map_rel(root: str, rel: str) -> str | None:
    """`root` + a path relative to it → its key, or None (stays local). Same rules as data-store-paths.mjs."""
    for rx, to in _RULES.get(root, []):
        m = rx.match(rel)
        if m:
            if to is None:
                return None
            key = "/".join(short_segment(x) for x in re.sub(r"\{(\d)\}", lambda g: m.group(int(g.group(1))), to).split("/"))
            return key if valid_key(key) else None
    return None


def is_status_file(path: str | os.PathLike[str]) -> bool:
    """True for the retired pipeline status file (_claude/builds/orchestrator.json, or a profile's copy of it)."""
    p = Path(path)
    return bool(_STATUS_FILE.search(Path(os.path.normpath(p if p.is_absolute() else ROOT / p)).as_posix()))


def _status_file_gone(path: str | os.PathLike[str]) -> DataStoreError:
    return DataStoreError("gone", f"{Path(path).name} is retired: build status is a row of the builds store (data_store.build_update)", 410)


def key_for(path: str | os.PathLike[str]) -> str | None:
    if is_status_file(path):
        return None  # retired: no key, so it is never fetched from, mirrored to or compared with axf-data
    p = Path(path).resolve() if Path(path).is_absolute() else (ROOT / path).resolve()
    roots = _roots()
    for name in _PATHS["order"]:
        base = roots[name].resolve()
        try:
            rel = p.relative_to(base).as_posix()
        except ValueError:
            continue
        return map_rel(name, rel)
    return None


def kind_of(key: str) -> str:
    s = key.lower()
    kind = "record" if s.endswith(".json") else "journal" if s.endswith((".jsonl", ".ndjson")) or _is_journal_key(key) else "blob"
    ns = key.split("/", 1)[0]
    if kind not in NAMESPACES[ns]["kinds"]:
        kind = "blob"
    return kind


def _is_journal_key(key: str) -> bool:
    # keys whose .jsonl extension the map drops (builds/journal/<month>, planner/shipped-log, console/deploys/log)
    return bool(re.match(r"^(builds/journal/[^/]+|planner/shipped-log|console/deploys/log|notes/_history/.+)$", key))


def nsid_of(key: str) -> str:
    ns, _, path = key.partition("/")
    return f"{ns}/{path.split('/')[0]}" if NAMESPACES.get(ns, {}).get("open") else ns


# ── mode document ─────────────────────────────────────────────────────────────────────────────────────────────────────

def _store_dir() -> Path:
    return Path(os.environ.get("AXF_DATA_STORE_DIR") or _roots()["data"] / "data-store")


_mode_cache: dict[str, Any] = {"mtime": None, "size": None, "file": None, "doc": None}
_MODE_FRESH_NS = 2_000_000_000  # a mode file written in the last 2 s is always read again (framework/core/data-files.mjs)


def mode_doc() -> dict:
    f = _store_dir() / "mode.json"
    try:
        st = f.stat()
    except OSError:
        return {"mode": "local", "namespaces": {}}
    recent = time.time_ns() - st.st_mtime_ns < _MODE_FRESH_NS
    if recent or _mode_cache["file"] != str(f) or _mode_cache["mtime"] != st.st_mtime_ns or _mode_cache["size"] != st.st_size:
        _mode_cache.update(mtime=st.st_mtime_ns, size=st.st_size, file=str(f), doc=storage.read_json(f, {"mode": "local", "namespaces": {}}))
    return _mode_cache["doc"]


def mode_of(key: str) -> str:
    """The key's mode: a key-level override on its namespace entry (exact path or the longest prefix ending in '/'; the
    path is relative to the namespace id, so `builds/store.json` → `store.json`), else the namespace entry, else the store."""
    doc = mode_doc()
    nsid = nsid_of(key)
    e = (doc.get("namespaces") or {}).get(nsid) or {}
    rel = key[len(nsid) + 1:] if key.startswith(nsid + "/") else ""
    best = ""
    m = ""
    for p, k in (e.get("keys") or {}).items() if rel and isinstance(e.get("keys"), dict) else []:
        hit = rel.startswith(p) if p.endswith("/") else rel == p
        if hit and len(p) > len(best) and isinstance(k, dict):
            best, m = p, str(k.get("mode") or "")
    m = m or e.get("mode") or doc.get("mode") or "local"
    return m if m in MODES else "local"


# ── axf-data over HTTP ────────────────────────────────────────────────────────────────────────────────────────────────

Transport = Callable[[str, str, dict, bytes | None], tuple[int, dict, bytes]]


def _urllib(method: str, url: str, headers: dict, body: bytes | None) -> tuple[int, dict, bytes]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=float(os.environ.get("AXF_DATA_TIMEOUT", "10"))) as r:  # noqa: S310
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, e.read() or b""


class Remote:
    """A small data-store@1 client (the reference is framework/core/data-store.mjs httpBackend)."""

    def __init__(self, url: str = "", token: str = "", transport: Transport | None = None, actor: str = ""):
        self.url = (url or os.environ.get("AXF_DATA_URL", "")).rstrip("/")
        self.token = token or os.environ.get("AXF_DATA_TOKEN", "")
        self.transport = transport or _urllib
        self.actor = actor

    @property
    def configured(self) -> bool:
        return bool(self.url)

    def _send(self, method: str, path: str, *, headers: dict | None = None, body: bytes | None = None,
              q: dict | list[tuple[str, Any]] | None = None, prefix: str = "/v1/") -> tuple[int, dict, bytes]:
        """One call. `q` is a dict, or pairs when a param repeats; `prefix` is the route's root (the keys live on /v1/)."""
        if not self.configured:
            raise DataStoreError("unavailable", "axf-data isn't configured (AXF_DATA_URL)")
        pairs = [(k, v) for k, v in (q.items() if isinstance(q, dict) else q or []) if v not in (None, "")]
        qs = "?" + urllib.parse.urlencode(pairs) if pairs else ""
        h = {"accept": "application/json", "authorization": f"Bearer {self.token}", **({"x-axf-actor": self.actor} if self.actor else {}), **(headers or {})}
        last: Exception | None = None
        for attempt in range(5):
            try:
                status, rh, data = self.transport(method, f"{self.url}{prefix}{path}{qs}", h, body)
            except OSError as e:
                last = DataStoreError("unavailable", f"axf-data can't be reached ({e})", 503)
                time.sleep(min(8.0, 0.25 * 2 ** attempt))
                continue
            if status in (429, 503) and attempt < 4:
                time.sleep(min(8.0, 0.25 * 2 ** attempt))
                continue
            if status >= 400 and status != 304:
                try:
                    f = json.loads(data)
                except ValueError:
                    f = {}
                raise DataStoreError(f.get("code") or "internal", f.get("message") or f"axf-data answered {status}", status, rev=f.get("rev"), etag=f.get("etag"))
            return status, rh, data
        raise last or DataStoreError("unavailable", "axf-data kept answering busy", 503)

    def get(self, key: str) -> tuple[dict, bytes] | None:
        try:
            _s, h, data = self._send("GET", urllib.parse.quote(key))
        except DataStoreError as e:
            if e.code == "not_found":
                return None
            raise
        return {"etag": (h.get("etag") or "").strip('"'), "rev": int(h.get("x-axf-rev") or 0), "kind": h.get("x-axf-kind") or "record",
                "contentType": h.get("content-type") or ""}, data

    def put(self, key: str, body: bytes, content_type: str, *, if_match: str = "", create: bool = False) -> dict:
        h = {"content-type": content_type, **({"if-match": if_match} if if_match else {}), **({"if-none-match": "*"} if create else {})}
        return json.loads(self._send("PUT", urllib.parse.quote(key), headers=h, body=body)[2])

    def put_latest(self, key: str, body: bytes, content_type: str, tries: int = 5) -> dict:
        """Write `body` as the new value whatever is there now (re-read the etag, retry on a conflict)."""
        for i in range(tries):
            cur = self.get(key)
            try:
                return self.put(key, body, content_type, if_match=cur[0]["etag"] if cur else "", create=cur is None)
            except DataStoreError as e:
                if e.code not in ("conflict", "exists") or i == tries - 1:
                    raise
        raise DataStoreError("conflict", key)

    def append(self, key: str, entries: list, idem: str = "") -> dict:
        h = {"content-type": "application/json", **({"idempotency-key": idem} if idem else {})}
        return json.loads(self._send("POST", urllib.parse.quote(key) + ":append", headers=h, body=json.dumps({"entries": entries}).encode())[2])

    def read_all(self, key: str) -> list[dict] | None:
        out, since = [], 0
        while True:
            try:
                r = json.loads(self._send("GET", urllib.parse.quote(key), q={"since": since, "limit": 5000})[2])
            except DataStoreError as e:
                if e.code == "not_found":
                    return None
                raise
            out.extend(e["entry"] for e in r["entries"])
            if not r.get("next"):
                return out
            since = r["next"]

    def patch(self, key: str, body: dict) -> dict:
        """data-patch@1: some rows of a table-backed record (the builds store's builds) and its head fields in one
        transaction on axf-data; only the named rows are locked. A row changed since `ifRev` raises `conflict`."""
        return json.loads(self._send("POST", urllib.parse.quote(key) + ":patch", headers={"content-type": "application/json"}, body=json.dumps(body).encode())[2])

    def json(self, method: str, path: str, body: Any = None, q: dict | None = None) -> Any:
        b = json.dumps(body).encode() if body is not None else None
        return json.loads(self._send(method, path, headers={"content-type": "application/json"} if b else None, body=b, q=q)[2] or b"null")

    def rows(self, namespace: str, q: list[tuple[str, Any]], prefix: str) -> dict:
        """GET {prefix}rows/{namespace}: { rows, total, limit, offset }, filtered, ordered and paged by axf-data."""
        return json.loads(self._send("GET", "rows/" + urllib.parse.quote(namespace, safe=""), q=q, prefix=prefix)[2])

    def row_patch(self, namespace: str, row_id: str, patch: dict, prefix: str) -> Any:
        """PATCH {prefix}rows/{namespace}/{id}: merge `patch` into one row; the answer is the row as stored."""
        path = f"rows/{urllib.parse.quote(namespace, safe='')}/{urllib.parse.quote(row_id, safe='')}"
        return json.loads(self._send("PATCH", path, headers={"content-type": "application/json"}, body=json.dumps(patch).encode(), prefix=prefix)[2] or b"null")


REMOTE = Remote()


def set_remote(r: Remote) -> None:
    """Tests and the data-store plugin swap the client (e.g. a transport into an in-process axf-data)."""
    global REMOTE
    REMOTE = r


# ── drift (shadow) ────────────────────────────────────────────────────────────────────────────────────────────────────

def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + f".{int(time.time() * 1000) % 1000:03d}Z"


def _hash16(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()[:16]


def canonical(v: Any) -> str:
    def norm(x: Any) -> Any:
        if isinstance(x, float) and x.is_integer() and abs(x) < 2 ** 53:
            return int(x)
        if isinstance(x, list):
            return [norm(i) for i in x]
        if isinstance(x, dict):
            return {k: norm(i) for k, i in x.items()}
        return x
    return json.dumps(norm(v), sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def log_drift(op: str, key: str, kind: str, local: dict | None, remote: dict | None, error: str = "") -> dict:
    e = {"$axf": "data-drift@1", "at": _now(), "op": op, "key": key, "kind": kind, "local": local, "remote": remote}
    if error:
        e["error"] = error[:300]
    storage.append_jsonl(_store_dir() / "drift" / f"{nsid_of(key).replace('/', '__')}.jsonl", e)
    return e


_checks: queue.Queue = queue.Queue(maxsize=256)


def _checker() -> None:
    while True:
        key, local_hash = _checks.get()
        try:
            r = REMOTE.get(key)
            if r is None:
                log_drift("read", key, "missing-remote", {"etag": f"0-{local_hash}"}, None)
            elif r[0]["etag"].split("-", 1)[-1] != local_hash:
                log_drift("read", key, "etag", {"etag": f"0-{local_hash}"}, {"rev": r[0]["rev"], "etag": r[0]["etag"]})
        except DataStoreError as e:
            log_drift("read", key, "write-failed", {"etag": f"0-{local_hash}"}, None, f"{e.code}: {e}")
        except Exception:  # noqa: BLE001 — a background compare never takes the server down
            pass
        finally:
            _checks.task_done()


def drain() -> None:
    """Wait for the shadow compares queued so far (tests, and the CLI before it reports drift)."""
    if _checker_started.is_set():
        _checks.join()


_checker_started = threading.Event()


def _compare_later(key: str, body: bytes) -> None:
    if not _checker_started.is_set():
        _checker_started.set()
        threading.Thread(target=_checker, name="data-store-shadow", daemon=True).start()
    try:
        _checks.put_nowait((key, _hash16(body)))
    except queue.Full:
        pass  # sampling: a busy console checks what it can


def _record_body(text_or_bytes: bytes) -> tuple[bytes, str] | None:
    try:
        return canonical(json.loads(text_or_bytes)).encode("utf-8"), "application/json"
    except ValueError:
        return None


def _remote_body(key: str, raw: bytes) -> tuple[bytes, str]:
    if kind_of(key) == "record":
        rb = _record_body(raw)
        if rb:
            return rb
    ext = key.rsplit(".", 1)[-1].lower() if "." in key.rsplit("/", 1)[-1] else ""
    ct = {"md": "text/markdown", "txt": "text/plain", "png": "image/png", "jpg": "image/jpeg", "webp": "image/webp", "sqlite": "application/vnd.sqlite3",
          "db": "application/vnd.sqlite3", "html": "text/html", "json": "application/octet-stream"}.get(ext, "application/octet-stream")
    return raw, ct


# ── the storage-shaped API ────────────────────────────────────────────────────────────────────────────────────────

def _route(path: str | os.PathLike[str]) -> tuple[str | None, str]:
    key = key_for(path)
    return key, (mode_of(key) if key else "local")


def _read_bytes(path: str | os.PathLike[str]) -> bytes | None:
    if is_status_file(path):
        return None  # retired: never opened, not even a leftover local copy
    key, mode = _route(path)
    if mode in ("cutover", "rollback"):
        try:
            if kind_of(key) == "journal":
                entries = REMOTE.read_all(key)
                return None if entries is None else "".join(json.dumps(e) + "\n" for e in entries).encode("utf-8")
            r = REMOTE.get(key)
            return None if r is None else r[1]
        except DataStoreError as e:
            if e.code != "unavailable":
                raise
            log_drift("read", key, "write-failed", None, None, f"axf-data unreachable in {mode}: served the local read-only copy")
    try:
        data = Path(path).read_bytes()
    except OSError:
        return None
    if mode == "shadow" and kind_of(key) != "journal":
        body = _record_body(data) if kind_of(key) == "record" else None
        _compare_later(key, body[0] if body else data)
    return data


def read_json(path: str | os.PathLike[str], default: Any) -> Any:
    import copy
    raw = _read_bytes(path)
    if raw is None:
        return copy.deepcopy(default)
    try:
        return json.loads(raw)
    except ValueError:
        return copy.deepcopy(default)


def read_text(path: str | os.PathLike[str], default: str = "") -> str:
    raw = _read_bytes(path)
    if raw is None:
        return default
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return default


def read_bytes(path: str | os.PathLike[str]) -> bytes | None:
    return _read_bytes(path)


def _write(path: str | os.PathLike[str], raw: bytes, local: Callable[[], Path]) -> Path:
    if is_status_file(path):
        raise _status_file_gone(path)
    key, mode = _route(path)
    if mode == "rollback":
        raise DataStoreError("read_only", f"{nsid_of(key)} is rolling back: writes wait until it is local again", 423)
    if mode == "cutover":
        body, ct = _remote_body(key, raw)
        REMOTE.put_latest(key, body, ct)
        return Path(path)
    out = local()
    if mode == "shadow":
        body, ct = _remote_body(key, raw)
        try:
            REMOTE.put_latest(key, body, ct)
        except DataStoreError as e:
            log_drift("write", key, "write-failed", {"etag": f"0-{_hash16(body)}"}, None, f"{e.code}: {e}")
    return out


def write_bytes(path: str | os.PathLike[str], data: bytes, **kw: Any) -> Path:
    return _write(path, data, lambda: storage.write_bytes(path, data, **kw))


def write_text(path: str | os.PathLike[str], text: str, **kw: Any) -> Path:
    return _write(path, text.encode(kw.get("encoding") or "utf-8"), lambda: storage.write_text(path, text, **kw))


def write_json(path: str | os.PathLike[str], data: Any, **kw: Any) -> Path:
    text = json.dumps(data, indent=kw.get("indent", 2), ensure_ascii=kw.get("ensure_ascii", True))
    return _write(path, text.encode("utf-8"), lambda: storage.write_json(path, data, **kw))


def append_jsonl(path: str | os.PathLike[str], entry: Any, **kw: Any) -> None:
    if is_status_file(path):
        raise _status_file_gone(path)
    key, mode = _route(path)
    if key and kind_of(key) != "journal":
        key = None  # a .jsonl that maps onto a non-journal namespace stays a local file
        mode = "local"
    if mode == "rollback":
        raise DataStoreError("read_only", f"{nsid_of(key)} is rolling back", 423)
    if mode == "cutover":
        REMOTE.append(key, [entry], idem=uuid.uuid4().hex)
        return
    storage.append_jsonl(path, entry, **kw)
    if mode == "shadow":
        try:
            REMOTE.append(key, [entry], idem=uuid.uuid4().hex)
        except DataStoreError as e:
            log_drift("append", key, "append-failed", None, None, f"{e.code}: {e}")


def remote_mode(path: str | os.PathLike[str]) -> bool:
    """True when the file's namespace is in cutover or rollback (axf-data is the store, the file is a backup)."""
    return _route(path)[1] in ("cutover", "rollback")


def mirror(path: str | os.PathLike[str], raw: bytes) -> None:
    """For callers that keep their own local write (modes, owners): in shadow, the same bytes to axf-data."""
    key, mode = _route(path)
    if mode != "shadow" or not key:
        return
    body, ct = _remote_body(key, raw)
    try:
        REMOTE.put_latest(key, body, ct)
    except DataStoreError as e:
        log_drift("write", key, "write-failed", {"etag": f"0-{_hash16(body)}"}, None, f"{e.code}: {e}")


def exists(path: str | os.PathLike[str]) -> bool:
    if is_status_file(path):
        return False
    if remote_mode(path):
        key = key_for(path)
        try:
            return REMOTE.get(key) is not None
        except DataStoreError as e:
            if e.code != "unavailable":
                raise
    return Path(path).is_file()


def remove(path: str | os.PathLike[str]) -> bool:
    """Delete a file (a tombstone on axf-data in cutover; mirrored in shadow). False when it wasn't there."""
    key, mode = _route(path)  # the retired status file has no key: only a leftover local copy is unlinked
    if mode == "rollback":
        raise DataStoreError("read_only", f"{nsid_of(key)} is rolling back", 423)

    def remote_delete() -> bool:
        try:
            REMOTE._send("DELETE", urllib.parse.quote(key), q={"force": 1})
            return True
        except DataStoreError as e:
            if e.code == "not_found":
                return False
            raise
    if mode == "cutover":
        return remote_delete()
    try:
        Path(path).unlink()
        was = True
    except FileNotFoundError:
        was = False
    if mode == "shadow":
        try:
            remote_delete()
        except DataStoreError as e:
            log_drift("write", key, "write-failed", None, None, f"delete: {e.code}: {e}")
    return was


def list_files(directory: str | os.PathLike[str]) -> list[str]:
    """Every file under `directory`, as posix paths relative to it (from axf-data in cutover / rollback)."""
    d = Path(directory)
    probe = key_for(d / "__probe__.md")
    if probe and mode_of(probe) in ("cutover", "rollback"):
        ns, _, rest = probe.partition("/")
        prefix = rest[: -len("__probe__.md")]
        out, after = [], ""
        try:
            while True:
                r = REMOTE.json("GET", ns, q={"prefix": prefix, "after": after, "limit": 1000})
                out += [rel for rel in (i["path"][len(prefix):] for i in r["items"]) if not is_status_file(d / rel)]
                if not r.get("next"):
                    return sorted(out)
                after = r["next"]
        except DataStoreError as e:
            if e.code != "unavailable":
                raise
    if not d.is_dir():
        return []
    return sorted(p.relative_to(d).as_posix() for p in d.rglob("*") if p.is_file() and not is_status_file(p))


def sqlite_hydrate(path: str | os.PathLike[str]) -> bool:
    """A SQLite file kept as one blob (blob-sqlite): in cutover / rollback, fetch axf-data's newer copy before opening it
    (same `<file>.axf-etag` marker as framework/core/data-files.mjs sqliteHydrate)."""
    if not remote_mode(path):
        return False
    key, f = key_for(path), Path(path)
    tag = Path(f"{f}.axf-etag")
    have = tag.read_text().strip() if tag.is_file() else ""
    try:
        r = REMOTE.get(key)
    except DataStoreError as e:
        if e.code != "unavailable":
            raise
        log_drift("read", key, "write-failed", None, None, "axf-data unreachable: opened the local copy")
        return False
    if r is None or r[0]["etag"] == have:
        return False
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_name(f"{f.name}.axf-fetch-{os.getpid()}")
    tmp.write_bytes(r[1])
    for x in ("-wal", "-shm"):
        Path(f"{f}{x}").unlink(missing_ok=True)
    os.replace(tmp, f)
    tag.write_text(r[0]["etag"])
    return True


def sqlite_upload(path: str | os.PathLike[str], conn: Any) -> bool:
    """After a write transaction on a blob-sqlite file: in shadow / cutover, a consistent copy (VACUUM INTO) to axf-data.
    A newer copy found there is logged as drift and overwritten; in shadow any failure is drift only."""
    key, mode = _route(path)
    if not key or mode == "local":
        return False
    if mode == "rollback":
        raise DataStoreError("read_only", f"{nsid_of(key)} is rolling back", 423)
    f = Path(path)
    tmp = f.with_name(f"{f.name}.axf-upload-{os.getpid()}")
    tmp.unlink(missing_ok=True)
    try:
        conn.execute("VACUUM INTO ?", (str(tmp),))
        raw = tmp.read_bytes()
    finally:
        tmp.unlink(missing_ok=True)
    tag = Path(f"{f}.axf-etag")
    have = tag.read_text().strip() if tag.is_file() else ""
    try:
        try:
            r = REMOTE.put(key, raw, "application/vnd.sqlite3", if_match=have) if have else json.loads(REMOTE._send("PUT", urllib.parse.quote(key), headers={"content-type": "application/vnd.sqlite3"}, body=raw, q={"force": 1})[2])
        except DataStoreError as e:
            if e.code != "conflict":
                raise
            log_drift("write", key, "etag", {"etag": have}, {"rev": e.extra.get("rev"), "etag": e.extra.get("etag")}, "a newer copy was on axf-data: overwritten")
            r = json.loads(REMOTE._send("PUT", urllib.parse.quote(key), headers={"content-type": "application/vnd.sqlite3"}, body=raw, q={"force": 1})[2])
        tag.write_text(r["etag"])
        return True
    except DataStoreError as e:
        if mode == "shadow":
            log_drift("write", key, "write-failed", None, None, f"{e.code}: {e}")
            return False
        raise


# ── the row query: filter, order and page on axf-data, one row patched on its own ─────────────────────────────────────

_ROWS_PREFIXES = ("/", "/v1/")  # where axf-data mounts the row routes: the root, or beside the keys
_ROWS_RETRY_S = 300.0           # an axf-data without the row routes is asked again after this long (it may be upgraded)
_rows_lock = threading.Lock()
_rows_state: dict[str, Any] = {"remote": None, "prefix": None, "missing_at": 0.0, "logged": False}


class RowsUnsupported(DataStoreError):
    """This axf-data has no row routes (it answered 404 or 405 for /rows): the caller reads the store's key instead."""

    def __init__(self, message: str = ""):
        super().__init__("rows_unsupported", message or "this axf-data has no row query", 404)


def rows_clear() -> None:
    """Forget what is known about axf-data's row routes (tests, and after axf-data is upgraded)."""
    with _rows_lock:
        _rows_state.update(remote=None, prefix=None, missing_at=0.0, logged=False)


def _rows_call(namespace: str, call: Callable[[str], Any], *, probe: bool) -> Any:
    """Run `call(prefix)` against the row routes. A 404 or 405 on a probing call (a read) means the routes aren't there:
    RowsUnsupported, remembered for a while and logged once. On a non-probing call a 404 is the row that is missing."""
    with _rows_lock:
        if _rows_state["remote"] is not REMOTE:  # another axf-data (a test's, a re-pointed one): nothing is known yet
            _rows_state.update(remote=REMOTE, prefix=None, missing_at=0.0)
        prefix, missing_at = _rows_state["prefix"], _rows_state["missing_at"]
    if prefix is not None:
        candidates: tuple[str, ...] = (prefix,)
    elif missing_at and time.time() - missing_at < _ROWS_RETRY_S:
        raise RowsUnsupported()
    elif not probe:
        candidates = _ROWS_PREFIXES[:1]
    else:
        candidates = _ROWS_PREFIXES
    for pfx in candidates:
        try:
            out = call(pfx)
        except DataStoreError as e:
            # an older axf-data has no /rows route (404, 405) and reads /v1/rows/… as a key in a namespace named
            # "rows" (invalid_key) until the routes are known to be there
            if probe and (e.status in (404, 405) or (prefix is None and pfx == "/v1/" and e.code == "invalid_key")):
                continue
            raise
        with _rows_lock:
            _rows_state.update(prefix=pfx, missing_at=0.0)
        return out
    with _rows_lock:
        _rows_state.update(prefix=None, missing_at=time.time())
        first, _rows_state["logged"] = not _rows_state["logged"], True
    if first:
        log.warning("axf-data answered 404/405 for /rows/%s (an older data container): reading the store's key instead", namespace)
    raise RowsUnsupported()


def rows_query(namespace: str, ids: list[str] | tuple[str, ...] | str | None = None, where: dict[str, Any] | None = None,
               fields: list[str] | tuple[str, ...] | str | None = None, order: str | None = None, limit: int = 50, offset: int = 0) -> dict:
    """Rows of a table-backed namespace on axf-data (GET /rows/{namespace}), filtered, ordered and paged there.

    `ids` are exact row ids (any of them), `where` equality on top-level fields (all of them), `fields` the fields to
    answer (all when empty), `order` a field or `-field` for newest first, `limit` at most ROWS_MAX. Answers
    { rows, total, limit, offset }: `total` counts every match, not only this page. Raises RowsUnsupported when this
    axf-data has no row routes or doesn't know the namespace."""
    if not _SEGMENT.match(namespace or ""):
        raise DataStoreError("invalid_key", f"bad namespace {namespace!r}", 400)
    limit = max(0, min(int(limit or 0), ROWS_MAX))
    offset = max(0, int(offset or 0))
    q: list[tuple[str, Any]] = [("id", str(i)) for i in ([ids] if isinstance(ids, str) else ids or [])]
    q += [("where", f"{k}={_where_value(v)}") for k, v in (where or {}).items()]
    cols = ",".join([fields] if isinstance(fields, str) else fields or [])
    q += [("fields", cols), ("order", order), ("limit", str(limit)), ("offset", str(offset))]
    r = _rows_call(namespace, lambda pfx: REMOTE.rows(namespace, q, pfx), probe=True)
    rows = r.get("rows") if isinstance(r, dict) else None
    if not isinstance(rows, list):
        raise DataStoreError("internal", f"axf-data answered no rows list for {namespace}", 502)
    rows = [x for x in rows if isinstance(x, dict)]
    return {"rows": rows, "total": int(r.get("total") if r.get("total") is not None else len(rows)),
            "limit": int(r.get("limit") if r.get("limit") is not None else limit), "offset": int(r.get("offset") or 0)}


def _where_value(v: Any) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    return "" if v is None else str(v)


def rows_all(namespace: str, where: dict[str, Any] | None = None, fields: list[str] | tuple[str, ...] | str | None = None, order: str = "id") -> list[dict]:
    """Every matching row, read a page of ROWS_MAX at a time (meant for a narrow `fields` list, not whole rows)."""
    out: list[dict] = []
    while True:
        r = rows_query(namespace, where=where, fields=fields, order=order, limit=ROWS_MAX, offset=len(out))
        out.extend(r["rows"])
        if not r["rows"] or len(out) >= r["total"]:
            return out


def row_patch(namespace: str, id: str, patch: dict) -> dict:  # noqa: A002 — the row's id, named as the route names it
    """Merge `patch` into one row on axf-data (PATCH /rows/{namespace}/{id}); returns the row as stored.

    Only that row is written. An unknown row raises DataStoreError('not_found'); RowsUnsupported when this axf-data is
    known to have no row routes (a read through rows_query finds that out; a patch never probes for it)."""
    if not _SEGMENT.match(namespace or ""):
        raise DataStoreError("invalid_key", f"bad namespace {namespace!r}", 400)
    if not isinstance(patch, dict) or not isinstance(id, str) or not id:
        raise DataStoreError("invalid_body", "a row patch is an object for one row id", 400)
    try:
        r = _rows_call(namespace, lambda pfx: REMOTE.row_patch(namespace, id, patch, pfx), probe=False)
    except RowsUnsupported:
        raise
    except DataStoreError as e:
        if e.status == 404:
            raise DataStoreError("not_found", f"no row {id} in {namespace}", 404) from e
        raise
    if isinstance(r, dict) and "id" not in r and isinstance(r.get("row"), dict):
        r = r["row"]
    if not isinstance(r, dict):
        raise DataStoreError("internal", f"axf-data answered no row for {namespace}/{id}", 502)
    return r


# ── build status: rows of the builds store (builds@1), never a status file ────────────────────────────────────────────

_BUILDS_CACHE_S = 3.0
_builds_lock = threading.Lock()
_builds_cache: dict[str, tuple[float, str, Any]] = {}
_builds_index_cache: dict[str, tuple[float, list[dict]]] = {}
# what a page is filtered, counted and ordered by: a few short fields of every build, never a build's body
_BUILDS_INDEX_FIELDS = ("id", "status", "project", "profile", "profiles", "deleted", "statusAt", "updatedAt", "createdAt", "rev")
_BUILDS_IDS_PER_CALL = 50  # ids in one row query (keeps the URL short)


def _builds_file() -> Path:
    """The store's local twin (a test store, a scratch data dir, else the checkout's): the store before the cut."""
    if os.environ.get("AXF_BUILDS_STORE"):
        return Path(os.environ["AXF_BUILDS_STORE"])
    d = os.environ.get("AXF_DATA_DIR")
    return (Path(d) if d and d != "off" else ROOT) / BUILDS_REL


def builds_on_tables() -> bool:
    """True once the builds store lives on the axf-data tables (Postgres); a test store override never does."""
    return not os.environ.get("AXF_BUILDS_STORE") and mode_of(BUILDS_KEY) in ("cutover", "rollback")


def _builds_doc(fresh: bool = False) -> dict | None:
    """The builds store, shared for a few seconds between readers. After the cut it comes from axf-data only: an
    unreachable axf-data is the caller's DataStoreError('unavailable'), never a stale file read instead."""
    on_tables = builds_on_tables()
    f = None if on_tables else _builds_file()
    sig = ""
    if f is not None:
        try:
            st = f.stat()
            sig = f"{st.st_size}:{st.st_mtime_ns}"
        except OSError:
            return None
    ck = "tables" if on_tables else str(f)
    now = time.time()
    with _builds_lock:
        hit = _builds_cache.get(ck)
        if hit and not fresh and hit[1] == sig and (not on_tables or now - hit[0] < _BUILDS_CACHE_S):
            return hit[2]
    if on_tables:
        r = REMOTE.get(BUILDS_KEY)
        doc = None if r is None else json.loads(r[1])
    else:
        try:
            doc = json.loads(f.read_text("utf-8"))
        except (OSError, ValueError):
            doc = None
    if not isinstance(doc, dict):
        doc = None
    with _builds_lock:
        _builds_cache.clear()
        _builds_cache[ck] = (now, sig, doc)
    return doc


def builds_clear() -> None:
    """Forget the shared read (tests, and after a write made elsewhere that must be seen at once)."""
    with _builds_lock:
        _builds_cache.clear()
        _builds_index_cache.clear()


def _in_project(build: dict, project: str) -> bool:
    profiles = build.get("profiles")
    return build.get("project") == project or build.get("profile") == project or (isinstance(profiles, list) and project in profiles)


def _statuses(status: str | list[str] | tuple[str, ...] | None) -> set[str] | None:
    if status is None or status == "":
        return None
    vals = status.split(",") if isinstance(status, str) else list(status)
    return {str(v).strip() for v in vals if str(v).strip()} or None


def _builds_index(fresh: bool = False) -> list[dict] | None:
    """The short fields of every build from the row query (shared for a few seconds), or None when this axf-data has no
    row query: the caller then reads the store's key as before."""
    now = time.time()
    with _builds_lock:
        hit = _builds_index_cache.get("tables")
        if hit and not fresh and now - hit[0] < _BUILDS_CACHE_S:
            return hit[1]
    try:
        rows = rows_all(BUILDS_NS, fields=_BUILDS_INDEX_FIELDS)
    except RowsUnsupported:
        return None
    with _builds_lock:
        _builds_index_cache["tables"] = (now, rows)
    return rows


def _builds_by_id(ids: list[str]) -> list[dict]:
    """Whole builds for these ids, in the order given (a build gone since the index was read is left out)."""
    got: dict[str, dict] = {}
    for i in range(0, len(ids), _BUILDS_IDS_PER_CALL):
        chunk = ids[i:i + _BUILDS_IDS_PER_CALL]
        for b in rows_query(BUILDS_NS, ids=chunk, limit=len(chunk))["rows"]:
            got[str(b.get("id"))] = b
    return [got[i] for i in ids if i in got]


def builds_page(status: str | list[str] | tuple[str, ...] | None = None, project: str | None = None, limit: int = 50, offset: int = 0,
                *, deleted: bool = False, fresh: bool = False) -> dict:
    """builds-page@1: one page of the builds store, newest change first.

    `status` is one status, a comma list or a list; `project` a profile / project id. `counts` is builds per status
    for the project filter alone (so the tabs can show every status while one is open), `total` the builds that match
    both filters, `items` at most `limit` (capped at PAGE_MAX) of them from `offset`, `next` the offset of the page
    after this one (None on the last). Deleted builds are left out unless asked for. `ok` is False when the store
    can't be read before the cut (no file)."""
    limit = max(0, min(int(limit or 0), PAGE_MAX))
    offset = max(0, int(offset or 0))
    want = _statuses(status)
    index = _builds_index(fresh) if builds_on_tables() else None
    doc = _builds_doc(fresh) if index is None else None
    every = index if index is not None else [b for b in ((doc or {}).get("builds") or []) if isinstance(b, dict)]
    rows = [b for b in every if deleted or not b.get("deleted")]
    if project:
        rows = [b for b in rows if _in_project(b, project)]
    counts: dict[str, int] = {}
    for b in rows:
        s = str(b.get("status") or "")
        counts[s] = counts.get(s, 0) + 1
    if want is not None:
        rows = [b for b in rows if str(b.get("status") or "") in want]
    rows.sort(key=lambda b: str(b.get("statusAt") or b.get("updatedAt") or b.get("createdAt") or ""), reverse=True)
    items = rows[offset:offset + limit]
    if index is not None:
        try:
            items = _builds_by_id([str(b.get("id")) for b in items])
        except RowsUnsupported:  # axf-data was swapped for an older one between the two reads
            builds_clear()
            return builds_page(status, project, limit, offset, deleted=deleted, fresh=fresh)
        # the store's own rev isn't a row: the page's rev is the sum of the builds' revs, which moves on every change
        rev = sum(b["rev"] if isinstance(b.get("rev"), int) and not isinstance(b.get("rev"), bool) else 1 for b in every)
    else:
        rev = int(doc.get("rev") or 0) if doc is not None else -1
    return {"$axf": "builds-page@1", "ok": index is not None or doc is not None, "rev": rev,
            "status": sorted(want) if want is not None else None, "project": project or None, "limit": limit, "offset": offset,
            "total": len(rows), "counts": dict(sorted(counts.items())), "all": sum(counts.values()), "items": items,
            "next": offset + len(items) if items and offset + len(items) < len(rows) else None}


def builds_counts(project: str | None = None, *, fresh: bool = False) -> dict[str, int]:
    """Builds per status (the small summary: no build bodies)."""
    return builds_page(project=project, limit=0, fresh=fresh)["counts"]


def build_row(build_id: str, *, fresh: bool = False) -> dict | None:
    """One build of the store by its id (deleted ones too), or None."""
    if builds_on_tables():
        try:
            return next(iter(_builds_by_id([build_id])), None)
        except RowsUnsupported:
            pass
    for b in (_builds_doc(fresh) or {}).get("builds") or []:
        if isinstance(b, dict) and b.get("id") == build_id:
            return b
    return None


def _build_update_row(build_id: str, fields: dict, by: str) -> dict:
    """build_update through the row routes: read one row, send the fields that change, get the row back."""
    cur = next(iter(_builds_by_id([build_id])), None)
    if cur is None:
        raise DataStoreError("not_found", f"no build {build_id} in the builds store", 404)
    now = _now()
    rev = cur.get("rev") if isinstance(cur.get("rev"), int) and not isinstance(cur.get("rev"), bool) else 1
    patch = {**fields, "id": build_id, "rev": rev + 1, "updatedAt": now}
    if "status" in fields and fields["status"] != cur.get("status"):
        patch["statusAt"] = fields.get("statusAt") or now
        patch["statusBy"] = fields.get("statusBy") or by
    patch.pop("pipelineView", None)  # worked out on read (pipeline-status@1), never stored
    new = row_patch(BUILDS_NS, build_id, patch)
    builds_clear()
    return new if new.get("id") == build_id else {**cur, **patch}


def build_update(build_id: str, fields: dict, *, by: str = "console", tries: int = 4) -> dict:
    """Change some fields of one build (status, step, note, branch, pr, …) as a row update; returns the build as stored.

    After the cut the build is read and written as one row (the row query, then PATCH /rows/builds/{id} with only the
    fields that change): the store is never loaded. An axf-data without the row routes gets data-patch@1 instead: that
    build's row is locked and rewritten, guarded by the rev it was read at; another writer's change in between is
    re-read and the fields applied again. Before the cut the store's local file is the store and is rewritten atomically. `id` can't be changed; an unknown build raises
    DataStoreError('not_found'); in rollback the store is read-only."""
    if not isinstance(fields, dict) or ("id" in fields and fields["id"] != build_id):
        raise DataStoreError("invalid_body", "fields is an object and can't change the build's id", 400)
    on_tables = builds_on_tables()
    if on_tables and mode_of(BUILDS_KEY) == "rollback":
        raise DataStoreError("read_only", "builds is rolling back: writes wait until it is local again", 423)
    if on_tables:
        try:
            return _build_update_row(build_id, fields, by)
        except RowsUnsupported:
            pass
    tries = max(1, tries)
    for attempt in range(tries):
        doc = _builds_doc(fresh=True)
        cur = next((b for b in (doc or {}).get("builds") or [] if isinstance(b, dict) and b.get("id") == build_id), None)
        if cur is None:
            raise DataStoreError("not_found", f"no build {build_id} in the builds store", 404)
        now = _now()
        rev = cur.get("rev") if isinstance(cur.get("rev"), int) and not isinstance(cur.get("rev"), bool) else 1
        new = {**cur, **fields, "id": build_id, "rev": rev + 1, "updatedAt": now}
        if "status" in fields and fields["status"] != cur.get("status"):
            new["statusAt"] = fields.get("statusAt") or now
            new["statusBy"] = fields.get("statusBy") or by
        new.pop("pipelineView", None)  # worked out on read (pipeline-status@1), never stored
        head = {"rev": int(doc.get("rev") or 0) + 1, "updatedAt": now}
        if on_tables:
            try:
                REMOTE.patch(BUILDS_KEY, {"head": head, "lists": {"builds": [{"key": build_id, "ifRev": rev, "item": new}]}})
            except DataStoreError as e:
                if e.code == "conflict" and attempt < tries - 1:
                    continue
                raise
        else:
            doc = {**doc, **head, "builds": [new if b is cur else b for b in doc["builds"]]}
            storage.write_json(_builds_file(), doc, indent=1, mode=0o644, dir_mode=None)
        builds_clear()
        return new
    raise DataStoreError("conflict", build_id, 409)


class PluginData:
    """A plugin's lifecycle dataDir through the data layer: relative paths, same calls."""

    def __init__(self, folder: str):
        if not _FOLDER.match(folder or ""):
            raise ValueError(f"bad plugin folder {folder!r}")
        self.folder = folder
        self.dir = _roots()["plugins"] / folder

    def path(self, rel: str) -> Path:
        p = (self.dir / rel).resolve()
        if self.dir.resolve() not in p.parents and p != self.dir.resolve():
            raise ValueError(f"{rel!r} leaves the plugin's data folder")
        return p

    def read_json(self, rel: str, default: Any) -> Any:
        return read_json(self.path(rel), default)

    def read_text(self, rel: str, default: str = "") -> str:
        return read_text(self.path(rel), default)

    def write_json(self, rel: str, data: Any, **kw: Any) -> Path:
        return write_json(self.path(rel), data, **kw)

    def write_text(self, rel: str, text: str, **kw: Any) -> Path:
        return write_text(self.path(rel), text, **kw)

    def write_bytes(self, rel: str, data: bytes, **kw: Any) -> Path:
        return write_bytes(self.path(rel), data, **kw)

    def append_jsonl(self, rel: str, entry: Any, **kw: Any) -> None:
        append_jsonl(self.path(rel), entry, **kw)

    def key(self, rel: str) -> str | None:
        return key_for(self.path(rel))


def plugin(folder: str) -> PluginData:
    return PluginData(folder)


def status() -> dict:
    """What Settings → Plugins → Data store and `axf data status` show about this console's side."""
    doc = mode_doc()
    drift_dir = _store_dir() / "drift"
    drift = {}
    if drift_dir.is_dir():
        for f in drift_dir.glob("*.jsonl"):
            try:
                drift[f.stem.replace("__", "/")] = sum(1 for _ in f.open("rb"))
            except OSError:
                pass
    return {"$axf": "data-store-status@1", "configured": REMOTE.configured, "url": REMOTE.url, "mode": doc.get("mode") or "local",
            "namespaces": doc.get("namespaces") or {}, "driftLines": drift, "modeFile": str(_store_dir() / "mode.json")}
