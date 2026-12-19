"""Media Drop's tools: things that work on an uploaded file, and the contribution point any plugin adds its own to.

A tool (media-tool@1) says what it is called, which files it takes, its settings and what it outputs:

    {"id": "voice-cut", "name": "Voice Cut", "description": "…", "icon": "cut",
     "accepts": ["video/*", "audio/*", ".mkv"],          # MIME patterns and endings; ["*"] = any file
     "settings": [{"key": "buffer", "label": "Buffer", "kind": "number", "default": 10, "min": 0, "max": 300,
                   "step": 1, "unit": " s", "description": "…"}],   # kind: number | choice | toggle | text
     "outputs": {"kind": "file", "description": "One new file next to the clip."},   # file | files | text | data
     "run": run,                                         # run(ctx) on the console server, as a job
     "opens": "mediadrop.voice-cut"}                     # optional: a console action that opens the tool's own screen

Another plugin adds a tool through the capability (never by naming this plugin's folder):

    reg = plugin_services.get("axf.media-tools@1")       # None while Media Drop is not installed or switched off
    if reg: reg.register({...}, owner=FOLDER)            # owner = the contributing plugin's own folder

Plugins load in any order, so a contributor calls this at import and again from a route of its own until it lands
(register is cheap and replaces the same id). A tool is listed only while its owner is installed and switched on:
switching the owner off or uninstalling it takes its tools out of the Tools tab, the right-click menu, the commands
and the axHub service at once, and `unregister_owner(folder)` drops them for good. Nothing is written anywhere.

run(ctx) gets a ToolRun: ctx.path (the file on disk), ctx.file (its row), ctx.folder, ctx.name, ctx.settings (cleaned:
defaults filled in, numbers in range), ctx.out_dir (the file's folder: new files go here), ctx.free_name(name) (a name
not taken there), ctx.progress(fraction, message), ctx.cancelled(). It answers None, a text, or
{"files": [names in out_dir], "text": …, "data": …, "message": …}; raise ToolError("plain words") to refuse.

Jobs live in memory only (like Voice Cut's): a console restart forgets them, the files stay.

  GET    tools                 the tools                         folder + name: only the ones that take that file
  POST   tools/run             job: run a tool on a file         { tool, folder, name, settings? }
  GET    tools/jobs            every tool job since the console started, newest first
  GET    tools/jobs/{jid}      one job: phase, progress, and what it made when it is done
  DELETE tools/jobs/{jid}      stop a job
"""
from __future__ import annotations

import fnmatch
import re
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from .store import StoreError

CAPABILITY = "axf.media-tools@1"
VERSION = 1
KINDS = ("number", "choice", "toggle", "text")
OUTPUTS = ("file", "files", "text", "data", "none")
LIVE = ("queued", "running")
JOBS_KEPT = 50
AT_ONCE = 2          # tool jobs running at a time; the rest wait their turn
_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,47}$")


class ToolError(Exception):
    """A plain-words refusal: a bad tool, a file it does not take, a setting out of range, a run that failed."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


class ToolCancelled(Exception):
    pass


# ── a tool's description ────────────────────────────────────────────────────────────────────────────────────────────

def _setting(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict) or not _KEY.match(str(raw.get("key") or "")):
        raise ValueError("a tool setting needs a key (letters, digits, - and _)")
    kind = raw.get("kind")
    if kind not in KINDS:
        raise ValueError(f"setting {raw['key']}: kind is one of {', '.join(KINDS)}")
    s: dict[str, Any] = {"key": raw["key"], "label": str(raw.get("label") or raw["key"]), "kind": kind,
                         "description": str(raw.get("description") or "")}
    if kind == "number":
        for k in ("min", "max", "step"):
            if raw.get(k) is not None:
                s[k] = float(raw[k])
        s["unit"] = str(raw.get("unit") or "")
        s["default"] = float(raw.get("default") if raw.get("default") is not None else s.get("min", 0))
    elif kind == "choice":
        opts = [o if isinstance(o, dict) else {"value": o} for o in raw.get("options") or []]
        s["options"] = [{"value": str(o["value"]), "label": str(o.get("label") or o["value"])} for o in opts if o.get("value") not in (None, "")]
        if not s["options"]:
            raise ValueError(f"setting {raw['key']}: a choice needs options")
        values = [o["value"] for o in s["options"]]
        s["default"] = str(raw["default"]) if str(raw.get("default")) in values else values[0]
    elif kind == "toggle":
        s["default"] = bool(raw.get("default"))
    else:
        s["default"] = str(raw.get("default") or "")
    return s


def clean_tool(spec: dict[str, Any], owner: str) -> dict[str, Any]:
    """A registered tool from what a plugin handed in. Says what is wrong in plain words (ValueError)."""
    tid = str(spec.get("id") or "").strip()
    if not _ID.match(tid):
        raise ValueError("a tool needs an id: lower-case letters, digits and dashes")
    run, opens = spec.get("run"), str(spec.get("opens") or "")
    if not callable(run) and not opens:
        raise ValueError(f"tool {tid} needs a run(ctx) function, or opens: the action that opens its own screen")
    if not str(owner or "").strip():
        raise ValueError(f"tool {tid} needs an owner: the folder of the plugin that adds it")
    accepts = [str(a).strip().lower() for a in spec.get("accepts") or ["*"] if str(a).strip()]
    out = spec.get("outputs") if isinstance(spec.get("outputs"), dict) else {}
    settings = [_setting(s) for s in spec.get("settings") or []]
    if len({s["key"] for s in settings}) != len(settings):
        raise ValueError(f"tool {tid}: two settings share a key")
    return {"id": tid, "name": str(spec.get("name") or tid), "description": str(spec.get("description") or ""),
            "icon": str(spec.get("icon") or "sliders"), "accepts": accepts or ["*"], "settings": settings,
            "outputs": {"kind": out.get("kind") if out.get("kind") in OUTPUTS else "file", "description": str(out.get("description") or ""),
                        **({"type": str(out["type"])} if out.get("type") else {})},
            "opens": opens, "run": run if callable(run) else None, "owner": str(owner).strip(),
            "order": int(spec.get("order") or 100)}


def takes(tool: dict[str, Any], row: dict[str, Any]) -> bool:
    """True when the tool takes this file: one of its patterns fits the file's type or its ending."""
    mime, name = str(row.get("type") or "").lower(), str(row.get("name") or "").lower()
    for a in tool["accepts"]:
        if a in ("*", "*/*") or (a.startswith(".") and name.endswith(a)) or ("/" in a and fnmatch.fnmatchcase(mime, a)):
            return True
    return False


def view(tool: dict[str, Any]) -> dict[str, Any]:
    """The tool as a caller sees it: everything but its code."""
    return {**{k: v for k, v in tool.items() if k != "run"}, "runs": tool["run"] is not None}


def clean_settings(tool: dict[str, Any], given: Any) -> dict[str, Any]:
    """The settings of one run: the tool's defaults with what the caller gave on top, each checked against its kind."""
    if given in (None, ""):
        given = {}
    if not isinstance(given, dict):
        raise ToolError("settings must be an object: { key: value }.")
    known = {s["key"]: s for s in tool["settings"]}
    unknown = sorted(set(given) - set(known))
    if unknown:
        raise ToolError(f"{tool['name']} has no setting {', '.join(unknown)}." + (f" It has: {', '.join(known)}." if known else " It has none."))
    out: dict[str, Any] = {}
    for key, s in known.items():
        v = given.get(key)
        if v is None or v == "":
            out[key] = s["default"]
        elif s["kind"] == "number":
            try:
                n = float(v)
            except (TypeError, ValueError):
                raise ToolError(f"{s['label']} takes a number.") from None
            if isinstance(v, bool) or n != n or ("min" in s and n < s["min"]) or ("max" in s and n > s["max"]):
                raise ToolError(f"{s['label']} goes from {s.get('min', 'any')} to {s.get('max', 'any')}.")
            out[key] = n
        elif s["kind"] == "choice":
            if str(v) not in [o["value"] for o in s["options"]]:
                raise ToolError(f"{s['label']} is one of: {', '.join(o['value'] for o in s['options'])}.")
            out[key] = str(v)
        elif s["kind"] == "toggle":
            if isinstance(v, str) and v.strip().lower() in ("true", "false", "on", "off", "yes", "no", "1", "0"):
                v = v.strip().lower() in ("true", "on", "yes", "1")
            if not isinstance(v, bool):
                raise ToolError(f"{s['label']} is on or off.")
            out[key] = v
        else:
            out[key] = str(v)
    return out


# ── the registry (the capability other plugins call) ────────────────────────────────────────────────────────────────

class Registry:
    """axf.media-tools@1: register / unregister / list the tools of Media Drop."""
    version = VERSION

    def __init__(self, enabled: Callable[[str], bool] = lambda folder: True) -> None:
        self._tools: dict[str, dict[str, Any]] = {}
        self._lock = threading.RLock()
        self.enabled = enabled

    def register(self, spec: dict[str, Any], owner: str = "") -> str:
        """Add a tool, or replace the one with the same id from the same owner. Answers its id."""
        tool = clean_tool(spec, owner or str(spec.get("owner") or ""))
        with self._lock:
            there = self._tools.get(tool["id"])
            if there and there["owner"] != tool["owner"] and self._on(there["owner"]):
                raise ValueError(f"the tool id {tool['id']} is taken by another plugin")
            self._tools[tool["id"]] = tool
        return tool["id"]

    def unregister(self, tid: str) -> None:
        with self._lock:
            self._tools.pop(tid, None)

    def unregister_owner(self, owner: str) -> None:
        """Drop every tool a plugin added (its uninstall, or its own clean-up)."""
        with self._lock:
            for tid in [k for k, t in self._tools.items() if t["owner"] == owner]:
                self._tools.pop(tid, None)

    def _on(self, owner: str) -> bool:
        try:
            return bool(self.enabled(owner))
        except Exception:  # noqa: BLE001 - a broken check never hides the list
            return False

    def tools(self) -> list[dict[str, Any]]:
        """The tools of plugins that are installed and switched on, in order."""
        with self._lock:
            return sorted((t for t in self._tools.values() if self._on(t["owner"])), key=lambda t: (t["order"], t["name"].lower()))

    def get(self, tid: str) -> dict[str, Any] | None:
        return next((t for t in self.tools() if t["id"] == tid), None)

    def owners(self) -> list[str]:
        with self._lock:
            return sorted({t["owner"] for t in self._tools.values()})


# ── one run ─────────────────────────────────────────────────────────────────────────────────────────────────────────

class ToolRun:
    """What a tool's run(ctx) gets."""

    def __init__(self, job: dict[str, Any], path: Path, row: dict[str, Any], settings: dict[str, Any], jobs: "Jobs") -> None:
        self.path, self.file, self.settings = path, row, settings
        self.folder, self.name, self.out_dir = row["folder"], row["name"], path.parent
        self._job, self._jobs = job, jobs

    def progress(self, fraction: float, message: str | None = None) -> None:
        self._jobs.set(self._job, progress=round(max(0.0, min(1.0, float(fraction))), 4), **({"message": str(message)} if message else {}))

    def cancelled(self) -> bool:
        return self._jobs.stopping(self._job["id"])

    def free_name(self, name: str) -> str:
        """name, or name with a number, so that nothing in the file's folder is written over."""
        p = Path(name)
        stem, ext, n, out = p.stem, p.suffix, 1, p.name
        while (self.out_dir / out).exists():
            n += 1
            out = f"{stem} ({n}){ext}"
        return out


class Jobs:
    def __init__(self) -> None:
        self._jobs: "OrderedDict[str, dict[str, Any]]" = OrderedDict()
        self._stop: dict[str, threading.Event] = {}
        self._guard = threading.Lock()
        self._room = threading.Semaphore(AT_ONCE)

    def set(self, j: dict[str, Any], **kw: Any) -> None:
        with self._guard:
            j.update(kw)
            j["updated"] = int(time.time())

    def stopping(self, jid: str) -> bool:
        ev = self._stop.get(jid)
        return bool(ev and ev.is_set())

    def view(self, j: dict[str, Any]) -> dict[str, Any]:
        with self._guard:
            return dict(j)

    def list(self) -> list[dict[str, Any]]:
        with self._guard:
            return [dict(j) for j in reversed(self._jobs.values())]

    def get(self, jid: str) -> dict[str, Any]:
        with self._guard:
            j = self._jobs.get(jid)
        if not j:
            raise ToolError("No such tool job. Jobs are forgotten when the console restarts.", 404)
        return j

    def stop(self, jid: str) -> dict[str, Any]:
        j = self.get(jid)
        ev = self._stop.get(jid)
        live = j["phase"] in LIVE
        if ev and live:
            ev.set()
        return {"id": jid, "phase": j["phase"], "stopping": live}

    def start(self, tool: dict[str, Any], path: Path, row: dict[str, Any], settings: dict[str, Any], rows: Callable[[str, list[str]], list[dict[str, Any]]],
              log: Callable[[str], None] = lambda text: None) -> dict[str, Any]:
        jid = uuid.uuid4().hex[:12]
        now = int(time.time())
        j: dict[str, Any] = {"id": jid, "tool": tool["id"], "toolName": tool["name"], "owner": tool["owner"], "folder": row["folder"], "name": row["name"],
                             "phase": "queued", "progress": 0.0, "message": "Waiting its turn", "settings": settings, "started": now, "updated": now}
        with self._guard:
            self._jobs[jid] = j
            self._stop[jid] = threading.Event()
            while len(self._jobs) > JOBS_KEPT:
                old, oj = next(iter(self._jobs.items()))
                if oj["phase"] in LIVE:
                    break
                self._jobs.popitem(last=False)
                self._stop.pop(old, None)
        ctx = ToolRun(j, path, row, settings, self)

        def work() -> None:
            try:
                with self._room:
                    if ctx.cancelled():
                        raise ToolCancelled()
                    self.set(j, phase="running", message=f"Running {tool['name']}")
                    out = tool["run"](ctx)
                    if ctx.cancelled():
                        raise ToolCancelled()
                    res = {"text": out} if isinstance(out, str) else out if isinstance(out, dict) else {}
                    names = [Path(str(n)).name for n in res.get("files") or []]
                    made = rows(row["folder"], names)
                    done: dict[str, Any] = {"files": made}
                    if res.get("text") is not None:
                        done["text"] = str(res["text"])
                    if res.get("data") is not None:
                        done["data"] = res["data"]
                    said = str(res.get("message") or (f"Saved {', '.join(f['name'] for f in made)}" if made else "Done"))
                    log(f"tool {tool['id']} on {row['folder']}/{row['name']}: {said}")
                    self.set(j, phase="done", progress=1.0, message=said, **done)
            except ToolCancelled:
                self.set(j, phase="cancelled", message="Stopped")
            except (ToolError, StoreError) as e:
                self.set(j, phase="error", message=e.message, error=e.message)
            except Exception as e:  # noqa: BLE001 - a tool never takes the server down; the message says what broke
                self.set(j, phase="error", message=f"{type(e).__name__}: {e}", error=f"{type(e).__name__}: {e}")

        threading.Thread(target=work, name=f"media-tool-{jid}", daemon=True).start()
        return self.view(j)


# ── what the routes, the commands and the axHub service all run ─────────────────────────────────────────────────────

class Api:
    """The tools as the plugin's server offers them. api is the plugin's server module (its store, its log)."""

    def __init__(self, api: Any, registry: Registry) -> None:
        self.api, self.registry, self.jobs = api, registry, Jobs()

    def _file(self, folder: Any, name: Any) -> tuple[Path, dict[str, Any]]:
        return self.api.store().get_file(folder, name)

    def list(self, folder: str = "", name: str = "") -> dict[str, Any]:
        tools = self.registry.tools()
        if folder or name:
            _, row = self._file(folder, name)
            tools = [t for t in tools if takes(t, row)]
        return {"tools": [view(t) for t in tools]}

    def run(self, tool: Any, folder: Any, name: Any, settings: Any = None) -> dict[str, Any]:
        t = self.registry.get(str(tool or ""))
        if not t:
            raise ToolError(f"There is no tool {tool}." if tool else "Name the tool to run.", 404 if tool else 400)
        path, row = self._file(folder, name)
        if not takes(t, row):
            raise ToolError(f"{t['name']} doesn't take {row['name']} ({row['type']}). It takes: {', '.join(t['accepts'])}.", 415)
        if t["run"] is None:
            raise ToolError(f"{t['name']} runs on its own screen in the console (action {t['opens']}); it has nothing to run here.", 409)
        opts = clean_settings(t, settings)

        def rows(fld: str, names: list[str]) -> list[dict[str, Any]]:
            return [self._file(fld, n)[1] for n in names]
        return self.jobs.start(t, path, row, opts, rows, log=lambda text: self.api.cx.log(self.api.FOLDER, text))

    def job(self, jid: str) -> dict[str, Any]:
        return self.jobs.view(self.jobs.get(jid))

    def all_jobs(self) -> dict[str, Any]:
        return {"jobs": self.jobs.list()}

    def stop(self, jid: str) -> dict[str, Any]:
        return self.jobs.stop(jid)


def _http(e: Exception) -> HTTPException:
    if isinstance(e, StoreError):
        return HTTPException(e.status, e.message)
    return HTTPException(getattr(e, "status", 400), getattr(e, "message", str(e)))


def mount(router: APIRouter, api: Any, tools: Api) -> None:
    """Add the tools' routes to the plugin's router."""

    async def call(fn: Callable[..., Any], *args: Any) -> dict[str, Any]:
        try:
            return {"ok": True, **await run_in_threadpool(fn, *args)}
        except (ToolError, StoreError) as e:
            raise _http(e) from None

    @router.get("/tools")
    async def tools_list(folder: str = "", name: str = "") -> dict:
        """The tools: what each is called, the files it takes, its settings and what it outputs."""
        return await call(tools.list, folder, name)

    @router.post("/tools/run")
    async def tool_run(request: Request) -> dict:
        """Run a tool on a file (a job)."""
        b = await api._body(request)
        return await call(tools.run, b.get("tool"), b.get("folder"), b.get("name"), b.get("settings"))

    @router.get("/tools/jobs")
    async def tool_jobs() -> dict:
        """Every tool job since the console started, newest first."""
        return await call(tools.all_jobs)

    @router.get("/tools/jobs/{jid}")
    async def tool_job(jid: str) -> dict:
        """One tool job: phase, progress, and what it made when it is done."""
        return await call(tools.job, jid)

    @router.delete("/tools/jobs/{jid}")
    async def tool_stop(jid: str) -> dict:
        """Stop a tool job. The tool stops at its next check."""
        return await call(tools.stop, jid)


# ── the first tool: Voice Cut ───────────────────────────────────────────────────────────────────────────────────────

def voice_cut_tool(api: Any) -> dict[str, Any]:
    """Voice Cut as a tool: the same cut the Voice Cut screen and its routes run, started on one file."""
    vc = api.vc

    def run(ctx: ToolRun) -> dict[str, Any]:
        t = api._vc_tools()
        if not t["ready"]:
            raise ToolError(f"Voice Cut needs {', '.join(t['need'])}: use Get what's missing first.", 503)
        try:
            opts = vc.clean_options({"buffer": ctx.settings["buffer"], "mergeGap": ctx.settings["mergeGap"], "threshold": ctx.settings["threshold"], "minHit": None})
        except vc.VoiceCutError as e:
            raise ToolError(str(e)) from None
        j = api._new_job("cut", ctx.folder, ctx.name, opts)
        worker = threading.Thread(target=api._run_job, args=(j, ctx.path), name=f"voicecut-{j['id']}", daemon=True)
        worker.start()
        while worker.is_alive():
            worker.join(0.2)
            if ctx.cancelled():
                api._cancel[j["id"]].set()
            ctx.progress(j["progress"], j["message"])
        if j["phase"] == "cancelled":
            raise ToolCancelled()
        if j["phase"] != "done":
            raise ToolError(j.get("error") or j["message"])
        return {"files": [j["file"]["name"]], "message": j["message"], "data": {"plan": j["plan"], "voiceCutJob": j["id"]}}

    lim, d = vc.LIMITS, vc.DEFAULTS
    return {
        "id": "voice-cut", "name": "Voice Cut", "icon": "cut", "order": 10,
        "description": "Cuts a clip down to the parts where someone speaks, with a little before and after each, joined into one new file next to the clip.",
        "accepts": ["video/*", "audio/*", ".mkv", ".mov", ".m4v", ".opus"],
        "settings": [
            {"key": "buffer", "label": "Buffer before and after", "kind": "number", "default": d["buffer"], "min": lim["buffer"][0], "max": lim["buffer"][1], "step": 1, "unit": " s",
             "description": "Seconds kept before and after every part where a voice is heard."},
            {"key": "mergeGap", "label": "Merge gap", "kind": "number", "default": d["mergeGap"], "min": lim["mergeGap"][0], "max": lim["mergeGap"][1], "step": 1, "unit": " s",
             "description": "Voice parts closer together than this many seconds become one."},
            {"key": "threshold", "label": "Voice threshold", "kind": "number", "default": d["threshold"], "min": lim["threshold"][0], "max": lim["threshold"][1], "step": 0.05,
             "description": "How sure it must be that a sound is a voice. Lower finds quieter voices, and more noise."},
        ],
        "outputs": {"kind": "file", "description": "One new file next to the clip, named like it with _cut at the end (.mp4, or .m4a for a recording). The clip is kept."},
        "opens": "mediadrop.voice-cut",
        "run": run,
    }
