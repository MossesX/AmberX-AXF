"""Expected state (expected-state@1) on the console: what may run on the VPS right now, and every change to it.

One file on the VPS lists the tmux sessions that may exist, the builds that may be active and the one builds store
with its expected build count (deploy/expected-state/expected-state.mjs, framework/spec/EXPECTED-STATE.md). Claude,
every session and every launcher update it before they change what runs; Brett only reads it. Every route runs the
same CLI that sessions run, so REST, MCP (the expected-state-* plugin commands), the CLI and voice are one path.

  GET  /expected-state                 the document, its summary, where the file is (seeded false = no file yet: the seed)
  GET  /expected-state/history         every change, newest first: who, when, why, the request word for word (?limit=&since=)
  GET  /expected-state/check           may this run now? (?kind=session|build&name=)
  POST /expected-state/allow           {kind, match, why, until?, label?} or {items: [{kind, match}], why}
  POST /expected-state/disallow        {kind, match, why} or {items, why}; protected entries are refused
  POST /expected-state/launch          {build, why, until?}: the build and its sessions (axf-<build>--*) in one change
  POST /expected-state/finish          {build, why}: both off again
  PUT  /expected-state/store           {expectedBuilds | sync: true, tolerance?, key?, where?, mode?, why}
  POST /expected-state/reset           {why, confirm: true}: back to the seed (only the Pipeline Autofixer runs)
  GET  /expected-state/watchdog        the watchdog (expected-state-watchdog@1): settings, the last pass, what it parked
  GET  /expected-state/watchdog/log    the passes that found something, newest first (?limit=)
  PUT  /expected-state/watchdog/settings {enabled?, dryRun?, intervalMin? (5-20), graceSec?, notify?, why}
  POST /expected-state/watchdog/restore  {build, why}: undo a park (back on the list and to the status it left)
  GET  /expected-state/watchdog/blocks   launchers blocked from starting again what the watchdog stopped (?all=1: cleared too)
  POST /expected-state/watchdog/clear    {what, why}: lift a block (block id, launcher key or thing) once its fix landed
  GET  /expected-state/guard           the guard (expected-state-guard@1): what is down since when, alerts held for the console
  GET  /expected-state/guard/log       guard runs that did or found something (disk, load, console, the watchdog), newest first

A refusal is the CLI's own answer: 400 invalid, 404 not on the list, 409 protected or confirm first.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request

HERE = Path(__file__).resolve().parent.parent
ROOT = HERE.parents[3]
CLI = ROOT / "deploy" / "expected-state" / "expected-state.mjs"
GUARD = ROOT / "deploy" / "expected-state" / "guard.mjs"
STATUS = {"invalid": 400, "usage": 400, "not_found": 404, "protected": 409, "confirm": 409, "retired": 410, "locked": 503, "unavailable": 503}
SOURCES = {"api", "mcp", "voice"}
MAX_BODY_KEYS = 20


HEALTH_CAP = "axf.health@1"
STORE_HEALTH_ID = "expected-state-store"


def store_probe(status: dict[str, Any] | None = None) -> dict[str, Any]:
    """Red while the VPS watchdog's last pass could not read the builds store (build-id@1: never a silent pass). The
    watchdog judges nothing while the store is away, so every stray session keeps running until it answers again."""
    try:
        st = status if status is not None else run("status", watchdog=True, timeout=30)
    except HTTPException as e:
        return {"status": "warn", "summary": f"The VPS watchdog's status can't be read: {e.detail}", "details": []}
    last = st.get("last") or {}
    since = str(last.get("storeUnreadableSince") or "")
    if since:
        return {"status": "error", "summary": f"The VPS watchdog can't read the builds store since {since}: it judges nothing until it can.",
                "details": [f"Error: {str(last.get('storeError') or 'the store did not answer')[:240]}", f"Last pass {last.get('at') or '?'}",
                            "Sessions and claude processes that belong to no build are NOT stopped while the store is away."]}
    if not last:
        return {"status": "ok", "summary": "The VPS watchdog has not run yet on this host.", "details": []}
    counts = last.get("counts") or {}
    return {"status": "ok", "summary": f"The VPS watchdog read the builds store on its last pass ({counts.get('builds', '?')} builds, {counts.get('open', '?')} open).", "details": [f"Last pass {last.get('at') or '?'}"]}


_store_health_done = False


def ensure_health(owner: str) -> bool:
    """Registers `expected-state-store` on the systems check once it provides axf.health@1 (plugins load in any order)."""
    global _store_health_done
    if _store_health_done:
        return True
    try:
        import plugin_services
        reg = plugin_services.get(HEALTH_CAP)
        if reg is None:
            return False
        reg.register({"id": STORE_HEALTH_ID, "label": "VPS watchdog reads the builds store", "service": "builds", "order": 58, "severity": "error",
                      "run": lambda: store_probe(), "interval": 300,
                      "breaks": "The watchdog can't tell which sessions belong to a build, so it stops nothing: strays keep running and keep using Claude accounts.",
                      "links": [{"label": "Open the VPS watchdog", "href": "view:expected-state"}],
                      "instructions": ["On the VPS: `node deploy/expected-state/watchdog.mjs run --trigger manual` shows the error of a pass.",
                                       "`node framework/cli/builds-store.mjs verify` checks the store; `node framework/cli/data-mode.mjs status` shows where it is read from."]}, owner)
    except Exception:  # noqa: BLE001 — the routes work without the health item
        return False
    _store_health_done = True
    return True


def run(op: str, data: dict[str, Any] | None = None, timeout: int = 60, watchdog: bool = False, guard: bool = False) -> dict[str, Any]:
    """One op through expected-state.mjs (its watchdog with watchdog=True) → its answer; a refusal becomes the matching
    HTTP status with its words."""
    try:
        p = subprocess.run(["node", str(GUARD), "api", op] if guard else ["node", str(CLI), *(["watchdog"] if watchdog else []), "api", op], cwd=ROOT, capture_output=True, text=True, timeout=timeout, input=json.dumps(data or {}))
    except subprocess.TimeoutExpired:
        raise HTTPException(504, "the expected state took too long to answer") from None
    except OSError as e:
        raise HTTPException(503, f"the expected state could not run: {str(e)[:200]}") from None
    lines = p.stdout.strip().splitlines()
    try:
        out = json.loads(lines[-1]) if lines else None
    except json.JSONDecodeError:
        out = None
    if not isinstance(out, dict):
        raise HTTPException(502, (p.stderr or p.stdout or "no output").strip()[-400:])
    if not out.get("ok"):
        raise HTTPException(STATUS.get(str(out.get("code")), 502), str(out.get("message") or "refused")[:400])
    return out


async def _json(request: Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001 — an empty body is an empty request
        return {}
    return body if isinstance(body, dict) and len(body) <= MAX_BODY_KEYS else {}


def router_for(actor: Callable[[Request], str]) -> APIRouter:
    r = APIRouter()

    def change(request: Request, body: dict[str, Any], op: str, keys: tuple[str, ...]) -> dict[str, Any]:
        """The fields a change may carry, who sent it (Brett's own click, else what the caller says, else api) and
        the request word for word."""
        who = actor(request)
        data = {k: body[k] for k in keys if k in body}
        source = str(body.get("source") or "")
        data.update(why=str(body.get("why") or ""), by=f"console:{who}" if who else str(body.get("by") or "api")[:120],
                    source=source if source in SOURCES else "api", session=str(body.get("session") or "")[:160],
                    buildId=str(body.get("buildId") or "")[:160],
                    said=f"{request.method} {request.url.path} {json.dumps({k: v for k, v in body.items() if k != 'said'}, ensure_ascii=False)}"[:4000])
        return run(op, data)

    @r.get("/expected-state")
    def expected_state() -> dict[str, Any]:
        return run("get")

    @r.get("/expected-state/history")
    def expected_state_history(limit: int = 100, since: str = "") -> dict[str, Any]:
        return run("history", {"limit": max(1, min(int(limit), 5000)), "since": since[:40]})

    @r.get("/expected-state/check")
    def expected_state_check(kind: str = "", name: str = "") -> dict[str, Any]:
        if kind not in ("session", "build") or not name.strip():
            raise HTTPException(400, "send ?kind=session|build&name=<name>")
        return run("check", {"kind": kind, "name": name.strip()[:400]})

    @r.post("/expected-state/allow")
    async def expected_state_allow(request: Request) -> dict[str, Any]:
        return change(request, await _json(request), "allow", ("kind", "match", "items", "label", "until"))

    @r.post("/expected-state/disallow")
    async def expected_state_disallow(request: Request) -> dict[str, Any]:
        return change(request, await _json(request), "disallow", ("kind", "match", "items"))

    @r.post("/expected-state/launch")
    async def expected_state_launch(request: Request) -> dict[str, Any]:
        return change(request, await _json(request), "launch", ("build", "label", "until"))

    @r.post("/expected-state/finish")
    async def expected_state_finish(request: Request) -> dict[str, Any]:
        return change(request, await _json(request), "finish", ("build",))

    @r.put("/expected-state/store")
    async def expected_state_store(request: Request) -> dict[str, Any]:
        body = await _json(request)
        if body.get("sync") is not True and "sync" in body:
            body.pop("sync")
        return change(request, body, "store", ("expectedBuilds", "sync", "tolerance", "key", "where", "mode"))

    @r.post("/expected-state/reset")
    async def expected_state_reset(request: Request) -> dict[str, Any]:
        body = await _json(request)
        if body.get("confirm") is not True:
            raise HTTPException(409, "reset drops every entry that is not in the seed: send confirm: true")
        return change(request, body, "reset", ("confirm",))

    def wd_meta(request: Request, body: dict[str, Any]) -> dict[str, Any]:
        who = actor(request)
        return {"why": str(body.get("why") or ""), "by": f"console:{who}" if who else str(body.get("by") or "api")[:120]}

    @r.get("/expected-state/watchdog")
    def expected_state_watchdog() -> dict[str, Any]:
        return run("status", watchdog=True)

    @r.get("/expected-state/watchdog/log")
    def expected_state_watchdog_log(limit: int = 20) -> dict[str, Any]:
        return run("log", {"limit": max(1, min(int(limit), 500))}, watchdog=True)

    @r.put("/expected-state/watchdog/settings")
    async def expected_state_watchdog_settings(request: Request) -> dict[str, Any]:
        body = await _json(request)
        data = {k: body[k] for k in ("enabled", "dryRun", "intervalMin", "graceSec", "minGapSec", "notify", "serverWatch", "cleanup", "diskPct", "loadFactor") if k in body}
        return run("settings", {**data, **wd_meta(request, body)}, watchdog=True)

    @r.post("/expected-state/watchdog/restore")
    async def expected_state_watchdog_restore(request: Request) -> dict[str, Any]:
        body = await _json(request)
        return run("restore", {"build": str(body.get("build") or "")[:160], **wd_meta(request, body)}, watchdog=True)

    @r.get("/expected-state/watchdog/blocks")
    def expected_state_watchdog_blocks(all: int = 0) -> dict[str, Any]:
        return run("blocks", {"all": bool(all)}, watchdog=True)

    @r.post("/expected-state/watchdog/clear")
    async def expected_state_watchdog_clear(request: Request) -> dict[str, Any]:
        body = await _json(request)
        return run("clear", {"what": str(body.get("what") or "")[:200], **wd_meta(request, body)}, watchdog=True)

    @r.get("/expected-state/guard")
    def expected_state_guard() -> dict[str, Any]:
        return run("status", guard=True)

    @r.get("/expected-state/guard/log")
    def expected_state_guard_log(limit: int = 20) -> dict[str, Any]:
        return run("log", {"limit": max(1, min(int(limit), 500))}, guard=True)

    return r
