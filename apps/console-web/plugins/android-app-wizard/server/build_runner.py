"""APK build runner for the Android App Wizard.

One build, start to finish:

  1. push     the generated project goes to the branch ``wizard/<project id>`` through the GitHub git-data API: one
              commit on top of main's tree with the project under ``wizard-projects/<project id>`` (so the framework's
              Android stack sits next to it). The token comes from the GitHub App broker,
              ``framework/cli/github-token.mjs``; it is never written anywhere.
  2. dispatch ``.github/workflows/android-wizard-build.yml`` (workflow_dispatch) on that branch with the project path.
  3. poll     the run's status with ETag-cached reads (a 304 costs no rate limit), backing off while it waits.
  4. fetch    the ``wizard-apk-<project id>`` artifact into the plugin's dataDir, checked against the sha256 in apk.json.
  5. link     a signed, short-lived download/install link for the phone (HMAC-SHA256, key kept in the dataDir).

Every failure and every finished APK raises a console alert (the alert hub asks axf.notify@1 first).

State: ``<dataDir>/builds.json`` (build records), ``<dataDir>/apks/<project id>/<build id>.apk``,
``<dataDir>/etag-cache.json``, ``<dataDir>/link.key`` (0600). The dataDir is ``AXF_ANDROID_WIZARD_DATA_DIR``, else
``<root>/.axf-console/plugins/android-app-wizard``.

CLI (the same calls the routes and MCP tools use)::

  python build_runner.py start <project id> <project dir> [--wait]
  python build_runner.py status <build id> | list [<project id>] | poll <build id> | link <build id> [--origin URL]
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Callable

FOLDER = "android-app-wizard"
ROOT = Path(__file__).resolve().parents[5]
WORKFLOW = "android-wizard-build.yml"
BRANCH_PREFIX = "wizard/"
PROJECTS_DIR = "wizard-projects"
API = "https://api.github.com"
UA = "axf-android-app-wizard"

PROJECT_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
BUILD_ID = re.compile(r"^b-[a-z0-9]{12}$")
MAX_FILES = 4000
MAX_PROJECT_BYTES = 40 * 1024 * 1024
MAX_APK_BYTES = 200 * 1024 * 1024
LINK_TTL_S = 15 * 60
LINK_TTL_MAX_S = 60 * 60
KEEP_APKS = 5  # per project: older APKs are deleted when a new one lands
SKIP_DIRS = {".git", ".gradle", "build", ".idea", ".kotlin", "local.properties"}
SECRET_FILES = re.compile(r"(^|/)(local\.properties|.*\.(jks|keystore|p12|pem|key)|google-services\.json|secrets?\..*)$", re.I)

DONE = ("ready", "failed", "cancelled")


class BuildError(RuntimeError):
    """A secret-free message for the caller; ``code`` is stable for the API."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


# ─── places ───────────────────────────────────────────────────────────────────────────────────────────────────────

def data_dir() -> Path:
    d = Path(os.environ.get("AXF_ANDROID_WIZARD_DATA_DIR") or (ROOT / ".axf-console" / "plugins" / FOLDER))
    d.mkdir(parents=True, exist_ok=True)
    return d


def _now() -> float:
    return time.time()


def _iso(t: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def _write_json(p: Path, v: Any) -> None:
    tmp = p.with_suffix(p.suffix + f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(v, indent=1, sort_keys=True))
    os.replace(tmp, p)


def _read_json(p: Path, default: Any) -> Any:
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return default


# ─── GitHub access: broker token, repo, ETag-cached client ────────────────────────────────────────────────────────

def broker_token() -> str:
    """The installation token (else the old GITHUB_TOKEN) from framework/cli/github-token.mjs. Never logged, never stored."""
    env = {**os.environ, "AXF_ROOT": str(ROOT)}
    try:
        r = subprocess.run(["node", str(ROOT / "framework" / "cli" / "github-token.mjs"), "token", "--json"],
                           capture_output=True, text=True, timeout=45, env=env)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise BuildError("no-token", f"the GitHub token broker didn't answer ({type(e).__name__})") from None
    try:
        tok = json.loads((r.stdout or "").strip().splitlines()[-1]).get("token", "")
    except (ValueError, IndexError, AttributeError):
        tok = ""
    if r.returncode != 0 or not tok:
        raise BuildError("no-token", "no GitHub token: set up the GitHub App in Settings → Plugins → GitHub")
    return tok


def repo_slug() -> str:
    """owner/name: AXF_ANDROID_WIZARD_REPO, else the origin remote of this checkout."""
    v = os.environ.get("AXF_ANDROID_WIZARD_REPO", "").strip()
    if not v:
        try:
            v = subprocess.run(["git", "-C", str(ROOT), "remote", "get-url", "origin"], capture_output=True, text=True,
                               timeout=10).stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            v = ""
    m = re.search(r"github\.com[:/]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$", v) or re.match(r"^([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)$", v)
    if not m:
        raise BuildError("no-repo", "no GitHub repo: set AXF_ANDROID_WIZARD_REPO=owner/name")
    return f"{m.group(1)}/{m.group(2)}"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a: Any, **k: Any) -> None:  # artifact downloads: follow by hand, without the token
        return None


Http = Callable[[str, str, dict[str, str], bytes | None], tuple[int, dict[str, str], bytes]]


def urllib_http(method: str, url: str, headers: dict[str, str], body: bytes | None) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=60) as r:
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read(MAX_APK_BYTES + 1)
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, e.read(64 * 1024) if e.fp else b""
    except (urllib.error.URLError, OSError) as e:
        raise BuildError("network", f"GitHub didn't answer ({type(e).__name__})") from None


class GitHub:
    """A small REST client. GETs are ETag-cached on disk: a 304 answers from the cache and costs no rate limit."""

    def __init__(self, repo: str, token: Callable[[], str] = broker_token, http: Http = urllib_http,
                 cache_path: Path | None = None) -> None:
        self.repo = repo
        self._token_fn = token
        self._token = ""
        self._token_at = 0.0
        self.http = http
        self.cache_path = cache_path or (data_dir() / "etag-cache.json")
        self.cache: dict[str, dict[str, Any]] = _read_json(self.cache_path, {})
        self.lock = threading.Lock()
        self.stats = {"requests": 0, "notModified": 0}

    def token(self) -> str:
        if not self._token or _now() - self._token_at > 30 * 60:  # broker tokens live an hour
            self._token, self._token_at = self._token_fn(), _now()
        return self._token

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token()}", "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28", "User-Agent": UA, **(extra or {})}

    def url(self, path: str) -> str:
        return f"{API}/repos/{self.repo}{path}" if path.startswith("/") else path

    def call(self, method: str, path: str, body: Any = None, ok: tuple[int, ...] = (200, 201, 204)) -> Any:
        data = None if body is None else json.dumps(body).encode()
        st, _h, raw = self.http(method, self.url(path), self._headers({"Content-Type": "application/json"} if data else None), data)
        self.stats["requests"] += 1
        if st not in ok:
            raise BuildError(_code(st), f"GitHub {method} {path.split('?')[0]} → {st}: {_gh_message(raw)}")
        return json.loads(raw) if raw.strip() else {}

    def get(self, path: str) -> Any:
        """GET with If-None-Match; the cached body answers a 304."""
        url = self.url(path)
        with self.lock:
            hit = self.cache.get(url)
        extra = {"If-None-Match": hit["etag"]} if hit and hit.get("etag") else None
        st, h, raw = self.http("GET", url, self._headers(extra), None)
        self.stats["requests"] += 1
        if st == 304 and hit:
            self.stats["notModified"] += 1
            return hit["body"]
        if st != 200:
            raise BuildError(_code(st), f"GitHub GET {path.split('?')[0]} → {st}: {_gh_message(raw)}")
        body = json.loads(raw)
        if h.get("etag"):
            with self.lock:
                self.cache[url] = {"etag": h["etag"], "body": body, "at": _now()}
                if len(self.cache) > 200:  # keep the newest 200
                    for k, _ in sorted(self.cache.items(), key=lambda kv: kv[1].get("at", 0))[: len(self.cache) - 200]:
                        self.cache.pop(k, None)
                _write_json(self.cache_path, self.cache)
        return body

    def download(self, path: str) -> bytes:
        """An artifact zip: GitHub answers 302 to short-lived blob storage, fetched without the token."""
        st, h, raw = self.http("GET", self.url(path), self._headers(), None)
        self.stats["requests"] += 1
        if st in (301, 302, 303, 307, 308) and h.get("location"):
            st, h, raw = self.http("GET", h["location"], {"User-Agent": UA}, None)
        if st != 200:
            raise BuildError(_code(st), f"artifact download → {st}")
        if len(raw) > MAX_APK_BYTES:
            raise BuildError("too-large", "the APK artifact is larger than 200 MB")
        return raw


def _code(st: int) -> str:
    return {401: "auth", 403: "forbidden", 404: "not-found", 409: "conflict", 422: "invalid"}.get(st, "github")


def _gh_message(raw: bytes) -> str:
    try:
        return str(json.loads(raw).get("message", ""))[:200]
    except (ValueError, AttributeError):
        return ""


# ─── the project's files ─────────────────────────────────────────────────────────────────────────────────────────

def collect_files(project_dir: Path) -> dict[str, bytes]:
    """Every file of a generated project (relative path → bytes), without build output or anything secret."""
    root = Path(project_dir).resolve()
    if not root.is_dir():
        raise BuildError("no-project", "the generated project folder is missing: generate the project first")
    out: dict[str, bytes] = {}
    total = 0
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        for name in sorted(filenames):
            p = Path(dirpath) / name
            if p.is_symlink():
                continue
            rel = p.relative_to(root).as_posix()
            if SECRET_FILES.search(rel):
                continue  # signing keys and local secrets never leave the machine
            b = p.read_bytes()
            total += len(b)
            out[rel] = b
            if len(out) > MAX_FILES or total > MAX_PROJECT_BYTES:
                raise BuildError("too-large", f"the project is larger than {MAX_FILES} files or {MAX_PROJECT_BYTES // 2**20} MB")
    if not any(r in out for r in ("settings.gradle.kts", "settings.gradle")):
        raise BuildError("no-project", "the project has no settings.gradle(.kts) at its root")
    return out


def _safe_rel(rel: str) -> bool:
    parts = rel.split("/")
    return bool(rel) and not rel.startswith("/") and all(p not in ("", ".", "..") for p in parts) and "\\" not in rel


# ─── store ────────────────────────────────────────────────────────────────────────────────────────────────────────

class Store:
    def __init__(self, root: Path | None = None) -> None:
        self.root = root or data_dir()
        self.path = self.root / "builds.json"
        self.lock = threading.RLock()

    def all(self) -> dict[str, dict[str, Any]]:
        return _read_json(self.path, {})

    def get(self, build_id: str) -> dict[str, Any]:
        b = self.all().get(build_id)
        if not b:
            raise BuildError("not-found", f"no build {build_id}")
        return b

    def put(self, b: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            all_ = self.all()
            b["updatedAt"] = _iso(_now())
            all_[b["id"]] = b
            if len(all_) > 500:  # the oldest finished builds go first
                for k, _ in sorted(((k, v) for k, v in all_.items() if v.get("status") in DONE),
                                   key=lambda kv: kv[1].get("createdAt", ""))[: len(all_) - 500]:
                    all_.pop(k, None)
            _write_json(self.path, all_)
        return b


# ─── alerts (the alert hub asks axf.notify@1 first) ───────────────────────────────────────────────────────────────

def _alert(kind: str, b: dict[str, Any], text: str, severity: str = "info", link: str | None = None) -> None:
    try:
        import console_context as cx
        a: dict[str, Any] = {"source": FOLDER, "key": f"{FOLDER}:{kind}:{b['projectId']}", "title": text[:160],
                             "severity": severity, "meta": {"buildId": b["id"], "projectId": b["projectId"]}}
        if link:
            a["link"] = link
        cx.raise_alert(a)
    except Exception:  # noqa: BLE001 — an alert that can't be raised never stops a build
        pass


def _resolve(kind: str, b: dict[str, Any]) -> None:
    try:
        import console_context as cx
        cx.resolve_alerts([f"{FOLDER}:{kind}:{b['projectId']}"])
    except Exception:  # noqa: BLE001
        pass


# ─── the runner ───────────────────────────────────────────────────────────────────────────────────────────────────

class Runner:
    def __init__(self, gh: GitHub | None = None, store: Store | None = None, base: str = "main",
                 sleep: Callable[[float], None] = time.sleep) -> None:
        self._gh = gh
        self.store = store or Store()
        self.base = base
        self.sleep = sleep
        self._threads: dict[str, threading.Thread] = {}

    @property
    def gh(self) -> GitHub:
        if self._gh is None:
            self._gh = GitHub(repo_slug())
        return self._gh

    # 1 + 2: push and dispatch
    def start(self, project_id: str, files: dict[str, bytes], *, by: str = "", name: str = "") -> dict[str, Any]:
        if not PROJECT_ID.match(project_id or ""):
            raise BuildError("invalid", "a project id is 1 to 63 lowercase letters, digits or dashes")
        bad = [r for r in files if not _safe_rel(r)]
        if bad:
            raise BuildError("invalid", f"not a project path: {bad[0][:80]}")
        b = self.store.put({"id": "b-" + secrets.token_hex(6), "projectId": project_id, "name": name or project_id,
                            "status": "pushing", "createdAt": _iso(_now()), "by": by, "branch": BRANCH_PREFIX + project_id,
                            "projectPath": f"{PROJECTS_DIR}/{project_id}", "requestId": secrets.token_hex(8),
                            "fileCount": len(files), "runId": None, "error": None, "apk": None})
        try:
            b["commit"] = self._push(b, files)
            b["status"] = "queued"
            self.store.put(b)
            self._dispatch(b)
            b["dispatchedAt"] = _iso(_now())
            self.store.put(b)
        except BuildError as e:
            return self._fail(b, e.code, str(e))
        return b

    def _push(self, b: dict[str, Any], files: dict[str, bytes]) -> str:
        gh = self.gh
        base = gh.call("GET", f"/git/ref/heads/{self.base}")["object"]["sha"]
        base_tree = gh.call("GET", f"/git/commits/{base}")["tree"]["sha"]
        tree = []
        for rel, data in sorted(files.items()):
            try:
                entry: dict[str, Any] = {"content": data.decode("utf-8")}
                if "\x00" in entry["content"]:
                    raise UnicodeDecodeError("utf-8", data, 0, 1, "binary")
            except UnicodeDecodeError:
                blob = gh.call("POST", "/git/blobs", {"content": base64.b64encode(data).decode(), "encoding": "base64"})
                entry = {"sha": blob["sha"]}
            tree.append({"path": f"{b['projectPath']}/{rel}", "mode": "100644", "type": "blob", **entry})
        t = gh.call("POST", "/git/trees", {"base_tree": base_tree, "tree": tree})
        c = gh.call("POST", "/git/commits", {"message": f"Android App Wizard: {b['name']} ({b['projectId']})\n\nBuild {b['id']}.",
                                               "tree": t["sha"], "parents": [base]})
        ref = f"heads/{b['branch']}"
        try:
            gh.call("PATCH", f"/git/refs/{ref}", {"sha": c["sha"], "force": True})
        except BuildError as e:
            if e.code not in ("not-found", "invalid"):
                raise
            gh.call("POST", "/git/refs", {"ref": f"refs/{ref}", "sha": c["sha"]})
        return c["sha"]

    def _dispatch(self, b: dict[str, Any]) -> None:
        body = {"ref": b["branch"], "inputs": {"project_path": b["projectPath"], "project_id": b["projectId"],
                                                "request_id": b["requestId"]}, "return_run_details": True}
        try:
            r = self.gh.call("POST", f"/actions/workflows/{WORKFLOW}/dispatches", body)
        except BuildError as e:
            if e.code != "invalid":
                raise
            body.pop("return_run_details")  # older API: 204, the run is found by its request id
            r = self.gh.call("POST", f"/actions/workflows/{WORKFLOW}/dispatches", body)
        if isinstance(r, dict) and r.get("workflow_run_id"):
            b["runId"] = int(r["workflow_run_id"])

    def _find_run(self, b: dict[str, Any]) -> dict[str, Any] | None:
        q = urllib.parse.urlencode({"branch": b["branch"], "event": "workflow_dispatch", "per_page": 20})
        runs = self.gh.get(f"/actions/workflows/{WORKFLOW}/runs?{q}").get("workflow_runs", [])
        for r in runs:
            if b["requestId"] in (r.get("display_title") or r.get("name") or ""):
                return r
        return None

    # 3: poll
    def poll(self, build_id: str) -> dict[str, Any]:
        """One status read (ETag-cached). Moves queued → running → downloading → ready | failed | cancelled."""
        b = self.store.get(build_id)
        if b["status"] in DONE or b["status"] == "pushing":
            return b
        try:
            run = self.gh.get(f"/actions/runs/{b['runId']}") if b.get("runId") else self._find_run(b)
        except BuildError as e:
            if e.code in ("network", "github"):
                return b  # transient: the next poll tries again
            return self._fail(b, e.code, str(e))
        if not run:
            if _now() - _parse(b.get("dispatchedAt") or b["createdAt"]) > 10 * 60:
                return self._fail(b, "no-run", "GitHub never started the build workflow")
            return b
        b["runId"] = run["id"]
        b["runUrl"] = run.get("html_url")
        st, concl = run.get("status"), run.get("conclusion")
        if st != "completed":
            new = "running" if st == "in_progress" else "queued"
            if new != b["status"]:
                b["status"] = new
                self.store.put(b)
            return b
        if concl == "success":
            return self._fetch(b)
        if concl == "cancelled":
            b["status"] = "cancelled"
            return self.store.put(b)
        return self._fail(b, "build-failed", f"assembleDebug failed on GitHub ({concl or 'unknown'})")

    # 4: fetch
    def _fetch(self, b: dict[str, Any]) -> dict[str, Any]:
        b["status"] = "downloading"
        self.store.put(b)
        try:
            arts = self.gh.get(f"/actions/runs/{b['runId']}/artifacts").get("artifacts", [])
            art = next((a for a in arts if a.get("name") == f"wizard-apk-{b['projectId']}" and not a.get("expired")), None)
            if not art:
                raise BuildError("no-apk", "the build finished without an APK artifact")
            if int(art.get("size_in_bytes") or 0) > MAX_APK_BYTES:
                raise BuildError("too-large", "the APK artifact is larger than 200 MB")
            apk, meta = _unzip_apk(self.gh.download(f"/actions/artifacts/{art['id']}/zip"))
        except BuildError as e:
            return self._fail(b, e.code, str(e))
        d = self.store.root / "apks" / b["projectId"]
        d.mkdir(parents=True, exist_ok=True)
        path = d / f"{b['id']}.apk"
        path.write_bytes(apk)
        sha = hashlib.sha256(apk).hexdigest()
        b["apk"] = {"file": path.relative_to(self.store.root).as_posix(), "sizeBytes": len(apk), "sha256": sha,
                    "fileName": meta.get("file") or f"{b['projectId']}-debug.apk"}
        b["status"] = "ready"
        b["finishedAt"] = _iso(_now())
        self.store.put(b)
        self._prune(b["projectId"])
        _resolve("failed", b)
        _alert("ready", b, f"APK ready: {b['name']} ({len(apk) // 1024} KB). Open the wizard to install it on your phone.")
        return b

    def _prune(self, project_id: str) -> None:
        builds = sorted((v for v in self.store.all().values() if v["projectId"] == project_id and v.get("apk")),
                        key=lambda v: v.get("createdAt", ""), reverse=True)
        for old in builds[KEEP_APKS:]:
            try:
                (self.store.root / old["apk"]["file"]).unlink(missing_ok=True)
            except OSError:
                pass
            old["apk"] = None
            old["pruned"] = True
            self.store.put(old)

    def _fail(self, b: dict[str, Any], code: str, msg: str) -> dict[str, Any]:
        b["status"] = "failed"
        b["error"] = {"code": code, "message": msg[:300]}
        b["finishedAt"] = _iso(_now())
        self.store.put(b)
        _alert("failed", b, f"APK build failed: {b['name']}: {msg[:120]}", severity="warn", link=b.get("runUrl"))
        return b

    # the loop: poll until done, backing off (5 s → 30 s), 45 min at most
    def wait(self, build_id: str, timeout_s: float = 45 * 60) -> dict[str, Any]:
        end = _now() + timeout_s
        delay = 5.0
        b = self.store.get(build_id)
        while b["status"] not in DONE:
            if _now() > end:
                return self._fail(b, "timeout", "the build took longer than 45 minutes")
            self.sleep(delay)
            delay = min(30.0, delay * 1.5)
            b = self.poll(build_id)
        return b

    def watch(self, build_id: str) -> None:
        """wait() on a daemon thread (one per build)."""
        t = self._threads.get(build_id)
        if t and t.is_alive():
            return
        t = threading.Thread(target=self.wait, args=(build_id,), name=f"wizard-apk-{build_id}", daemon=True)
        self._threads[build_id] = t
        t.start()

    def resume(self) -> list[str]:
        """After a restart: watch every build still open."""
        ids = [k for k, v in self.store.all().items() if v.get("status") in ("queued", "running", "downloading")]
        for k in ids:
            self.watch(k)
        return ids

    def list(self, project_id: str | None = None) -> list[dict[str, Any]]:
        v = [b for b in self.store.all().values() if not project_id or b["projectId"] == project_id]
        return sorted(v, key=lambda b: b.get("createdAt", ""), reverse=True)

    # 5: link
    def link(self, build_id: str, origin: str = "", ttl_s: int = LINK_TTL_S,
             base_path: str = f"/api/plugins/{FOLDER}/apk") -> dict[str, Any]:
        b = self.store.get(build_id)
        if b["status"] != "ready" or not b.get("apk"):
            raise BuildError("not-ready", "this build has no APK yet")
        exp = int(_now()) + max(60, min(int(ttl_s), LINK_TTL_MAX_S))
        token = sign({"b": b["id"], "s": b["apk"]["sha256"][:16], "exp": exp}, self.store.root)
        url = f"{origin.rstrip('/')}{base_path}/{b['id']}?t={token}"
        return {"url": url, "installUrl": url + "&install=1", "expiresAt": _iso(exp), "fileName": b["apk"]["fileName"],
                "sizeBytes": b["apk"]["sizeBytes"], "sha256": b["apk"]["sha256"]}

    def open_link(self, build_id: str, token: str) -> tuple[Path, dict[str, Any]]:
        """The APK path a signed link opens; BuildError(forbidden) when the link is wrong, for another build or expired."""
        claims = verify(token, self.store.root)
        if not claims or claims.get("b") != build_id:
            raise BuildError("forbidden", "this link is not valid or has expired")
        b = self.store.get(build_id)
        if not b.get("apk") or not b["apk"]["sha256"].startswith(str(claims.get("s"))):
            raise BuildError("forbidden", "this link is for an APK that is no longer here")
        p = (self.store.root / b["apk"]["file"]).resolve()
        if self.store.root.resolve() not in p.parents or not p.is_file():
            raise BuildError("not-found", "the APK file is gone")
        return p, b


def _parse(iso: str) -> float:
    try:
        import calendar
        return float(calendar.timegm(time.strptime(iso, "%Y-%m-%dT%H:%M:%SZ")))
    except (TypeError, ValueError):
        return _now()


def _unzip_apk(raw: bytes) -> tuple[bytes, dict[str, Any]]:
    try:
        z = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile:
        raise BuildError("no-apk", "the artifact is not a zip") from None
    with z:
        meta: dict[str, Any] = {}
        if "apk.json" in z.namelist():
            try:
                meta = json.loads(z.read("apk.json"))
            except ValueError:
                meta = {}
        apks = [i for i in z.infolist() if i.filename.endswith(".apk") and "/" not in i.filename]
        if len(apks) != 1:
            raise BuildError("no-apk", "the artifact holds no single APK")
        if apks[0].file_size > MAX_APK_BYTES:
            raise BuildError("too-large", "the APK is larger than 200 MB")
        apk = z.read(apks[0])
    if apk[:2] != b"PK":
        raise BuildError("no-apk", "the artifact's APK is not an APK")
    if meta.get("sha256") and meta["sha256"] != hashlib.sha256(apk).hexdigest():
        raise BuildError("no-apk", "the APK does not match its checksum")
    return apk, meta


# ─── signed links: HMAC-SHA256 over base64url(JSON), key in the dataDir (0600), never in the repo ─────────────────

def _key(root: Path) -> bytes:
    p = root / "link.key"
    try:
        k = p.read_bytes()
        if len(k) >= 32:
            return k
    except OSError:
        pass
    k = secrets.token_bytes(32)
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(k)
    return k


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sign(claims: dict[str, Any], root: Path | None = None) -> str:
    body = _b64(json.dumps(claims, separators=(",", ":"), sort_keys=True).encode())
    mac = hmac.new(_key(root or data_dir()), body.encode(), hashlib.sha256).digest()
    return f"{body}.{_b64(mac)}"


def verify(token: str, root: Path | None = None) -> dict[str, Any] | None:
    try:
        body, mac = str(token).split(".", 1)
        want = hmac.new(_key(root or data_dir()), body.encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(want, _unb64(mac)):
            return None
        claims = json.loads(_unb64(body))
    except (ValueError, TypeError):
        return None
    if not isinstance(claims, dict) or int(claims.get("exp", 0)) < _now():
        return None
    return claims


# ─── module-level runner + CLI ────────────────────────────────────────────────────────────────────────────────────

_RUNNER: Runner | None = None


def runner() -> Runner:
    global _RUNNER
    if _RUNNER is None:
        _RUNNER = Runner()
    return _RUNNER


def start_build(project_id: str, project_dir: str | Path, *, by: str = "", name: str = "", watch: bool = True) -> dict[str, Any]:
    """Push the generated project and start its APK build; with watch, a thread polls it to the end."""
    r = runner()
    b = r.start(project_id, collect_files(Path(project_dir)), by=by, name=name)
    if watch and b["status"] not in DONE:
        r.watch(b["id"])
    return b


def _main(argv: list[str]) -> int:
    import argparse
    ap = argparse.ArgumentParser(prog="build_runner.py", description="Android App Wizard APK builds")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("start"); s.add_argument("project_id"); s.add_argument("project_dir"); s.add_argument("--wait", action="store_true")
    for c in ("status", "poll"):
        sub.add_parser(c).add_argument("build_id")
    sub.add_parser("list").add_argument("project_id", nargs="?")
    k = sub.add_parser("link"); k.add_argument("build_id"); k.add_argument("--origin", default=""); k.add_argument("--ttl", type=int, default=LINK_TTL_S)
    a = ap.parse_args(argv)
    r = runner()
    try:
        if a.cmd == "start":
            out: Any = start_build(a.project_id, a.project_dir, by="cli", watch=False)
            if a.wait and out["status"] not in DONE:
                out = r.wait(out["id"])
        elif a.cmd == "status":
            out = r.store.get(a.build_id)
        elif a.cmd == "poll":
            out = r.poll(a.build_id)
        elif a.cmd == "list":
            out = r.list(a.project_id)
        else:
            out = r.link(a.build_id, a.origin, a.ttl)
    except BuildError as e:
        print(json.dumps({"ok": False, "code": e.code, "error": str(e)}))
        return 1
    print(json.dumps(out, indent=1))
    return 0 if not (isinstance(out, dict) and out.get("status") == "failed") else 1


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
