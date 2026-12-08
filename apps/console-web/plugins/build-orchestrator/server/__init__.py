"""Server part of the build orchestrator. Mounted at /api/plugins/build-orchestrator/.

The console adds the console-token check (every method) and the 404 while disabled. Every read and change goes
through the plugin's CLI (orchestrator.mjs --json), so the console, the CLI and other sessions share one set of
rules and one home for build status: the builds store (builds@1, rows on Postgres after the cut). Never exposed on the
console MCP.

fix-merge-failed (Brett, Dec 2 2026): a build the lander merged right after its green fix PR, whose merge broke the
smoke test on main and was reverted, has the status `fix-merge-failed` on every list and get below, with the store's
record beside it (`fixMergeFailure`: {at, mergeSha, revertSha, failed, fixBuild}). ?status=fix-merge-failed cuts any
list to those builds; GET /fix-merge and /fix-merge/{build} read the record with its fix build (fix-merge@1).

No status file (Brett, Nov 25 2026): no route here opens, serves or writes a pipeline status file, and no answer
carries every build. The lists (GET /state, /table, /pipeline, /pipeline/tab/{name}, /pipeline/fill) go out one page
at a time: ?status= (one or a comma list) and ?project= filter, ?limit= (50 by default, 200 at most) and ?offset= page,
and the answer says limit, offset and total beside the rows (server/paging.py). The server's own reads and writes of
a build are rows through the data layer (paging.store_build / store_page → data_store); every status change is one
build's row, written by the orchestrator CLIs under the store lock.

Model upgrades (framework/core/model-switch.mjs, Brett, Nov 3 2026): approving an upgrade (or answering an upgrade
request) counts only as Brett's own click: a browser signed in to axHub as an admin (wall session), with no
X-Axhub-Session / X-Axhub-Source header naming a session, build or agent. Only then does this route hand the CLI
AXF_APPROVER (his hub name) and AXF_APPROVER_VIA=console. The console token alone is not Brett: scripts and Claude
sessions hold it too. Downgrades need nobody.

Priority tags (Nov 5 2026): GET /priority (every tag), GET /priority/{build} (what is waiting on it), POST /priority.

Live sync (Nov 3 2026, orch-live-sync): the systems check gets the item `builds-live` (axf.health@1): red when store
changes can't reach main (framework/cli/builds-live.mjs keeps them queued), amber when the reconciler
(framework/cli/builds-reconcile.mjs) finds open PRs or claude/* branches that belong to no build, or hasn't run lately.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request

import plugin_services
import readcache  # server/readcache.py: one shared, single-flight read per source + the cap on node spawns

from . import paging

router = APIRouter()
CLI = Path(__file__).resolve().parent.parent / "orchestrator.mjs"
ROOT = CLI.parents[4]  # the repo root
MAX_BODY = 256 * 1024
FOLDER = CLI.parent.name
LIVE_CLI = ROOT / "framework" / "cli" / "builds-live.mjs"
HEALTH_CAP = "axf.health@1"
TABLE_HEALTH_ID = "builds-one-table"
TABLE_CUT_STEPS = ["Once this code is on main and the dispatcher and the console have been restarted on it, on the VPS in /opt/axf:",
                   "`node framework/cli/data-mode.mjs table shadow` (repairs what writers on older code left behind; must end with drift 0).",
                   "`node framework/cli/data-mode.mjs table cutover` (refused unless the counts are equal and nothing differs).",
                   "Back out: `node framework/cli/data-mode.mjs table rollback`."]
HEALTH_ID = "builds-live"
STUCK_MIN = 15  # store changes waiting this long for main = red
STALE_MIN = 40  # no reconciler report this long (it runs every 10 min) = amber


APPROVER_KEYS = ("AXF_APPROVER", "AXF_APPROVER_VIA")
AGENT_HEADERS = ("x-axhub-session", "x-axhub-source")


def _node_json(cmd: list[str], timeout: float, **kw: Any) -> dict[str, Any]:
    """Run a node CLI that prints one JSON line last. A CLI that times out or can't start is an answer
    ({ok: false, error, timeout?}), never an exception: an uncaught TimeoutExpired was a raw 500 after 30-60 s."""
    try:
        proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=timeout, **kw)
    except subprocess.TimeoutExpired:
        return {"ok": False, "timeout": True, "error": f"{Path(cmd[1]).name} took longer than {timeout:g} s (the host is busy); try again"}
    except OSError as e:
        return {"ok": False, "error": f"{Path(cmd[1]).name} could not start: {e}"[:600]}
    out = proc.stdout.strip().splitlines()
    try:
        return json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        return {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-600:]}


def _run(*args: str, approver: str = "") -> dict[str, Any]:
    env = {k: v for k, v in os.environ.items() if k not in APPROVER_KEYS}  # never inherited: only Brett's click sets them
    if approver:
        env.update(AXF_APPROVER=approver, AXF_APPROVER_VIA="console")
    return _node_json(["node", str(CLI), *args, "--json"], 60, env=env)


def brett_click(request: Request) -> str:
    """The signed-in hub admin's name when this request is Brett's own click in the console, else ''."""
    c = getattr(request.state, "axf_user", None)
    if c is None or getattr(c, "via", "token") != "session" or not getattr(c, "admin", False):
        return ""
    for h in AGENT_HEADERS:
        v = (request.headers.get(h) or "").strip()
        if v and v != "console":
            return ""
    return str(getattr(c, "name", "") or "")[:120]


STATE_KEY = "build-orchestrator:state"
STATE_CACHE_S = 4  # a screen paging through the builds costs one CLI read, not one per page


@router.get("/state")
def state(status: str = "", project: str = "", limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    """The orchestrator's rules and upgrade policy with one page of its builds (state.builds): the builds still being
    worked on first, hidden and settled ones after. ?status= / ?project= filter; limit, offset and total say where the
    page sits. Never every build in one answer."""
    ensure_health()
    lim, off = paging.window(limit, offset)
    res = readcache.cached(STATE_KEY, lambda: _run("state"), ttl=STATE_CACHE_S)
    st = res.get("state") if isinstance(res, dict) else None
    if not res.get("ok") or not isinstance(st, dict):
        return res
    builds, total = paging.cut(paging.live_first(st.get("builds")), lim, off, paging.Filter(status, project))
    return {**res, "state": {**st, "builds": builds}, "limit": lim, "offset": off, "total": total}


# ---- the one status-driven table (status-table@1, Pipeline 2.0): compact rows from the builds store on axf-data
TABLE_CLI = Path(__file__).resolve().parent.parent / "status-table.mjs"
TABLE_CACHE_S = 4  # every open console polls; one store read serves them all


@router.get("/table")
def status_table(queue: bool = False, landed: bool = False, since: int | None = None, status: str = "", project: str = "",
                 limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    """Builds as rows (status, steps done/total, model, account, slot, PR, status `at`), the merge queue with queue=1.
    since=<rev>: { unchanged: true } while the store is still at that rev, so a poll carries nothing new.
    One page per answer: ?status= / ?project= filter, ?limit= / ?offset= page, `total` = the rows that match."""
    lim, off = paging.window(limit, offset)
    # Shared and single-flight: every console and tab polling at once costs one node process per cache miss, and a
    # stale table is served at once while it refreshes in the background (refresh no longer waits on the CLI).
    args = [*(["--queue"] if queue else []), *(["--landed"] if landed else [])]
    res = readcache.cached(f"build-orchestrator:table:{int(queue)}{int(landed)}",
                           lambda: _node_json(["node", str(TABLE_CLI), *args, "--json"], 60), ttl=TABLE_CACHE_S)
    if res.get("timeout"):
        raise HTTPException(503, res["error"])
    if res.get("ok") and since is not None and res.get("rev") == since:
        return {"ok": True, "unchanged": True, "rev": since}
    if not res.get("ok"):
        return res
    if queue:
        return paging.paged(res, "rows", lim, off, paging.Filter(status, project))
    rows, act = _with_active(res.get("rows"), project)
    out = paging.paged({**res, "rows": rows}, "rows", lim, off, paging.Filter(status, project))
    # the profile this answer is for is the one asked; activeCount is the summary's (build_lookup.active_rows)
    return {**out, "profile": str(project).strip()[:80] or res.get("profile"), "activeCount": int(act.get("total") or 0)}


ACTIVE_CACHE_S = 4


def _active(project: str = "") -> dict[str, Any]:
    """build_lookup.active_rows for a project (whole table, 'all' rows in every profile), shared for a few seconds."""
    import build_lookup  # server/build_lookup.py: the one active query (build-lookup@1)
    key = str(project or "").strip()[:80]
    return readcache.cached(f"build-lookup:active:{key}", lambda: build_lookup.active_rows(project=key or None), ttl=ACTIVE_CACHE_S)


def _with_active(rows: Any, project: str = "") -> tuple[list[Any], dict[str, Any]]:
    """The rows of a profile-bound CLI view plus every active build of the store it left out (a row tagged 'all' or
    another profile's), each as a status-table row, first: the Active tab, the table and the summary's activeCount
    are then the same set. → (rows, the active_rows answer)."""
    import build_lookup
    rows = list(rows or []) if isinstance(rows, list) else []
    act = _active(project)
    have = {str(r.get("id")) for r in rows if isinstance(r, dict)}
    extra = [build_lookup.table_row(b) for b in act.get("items") or [] if isinstance(b, dict) and str(b.get("id")) not in have]
    return extra + rows, act


# ---- priority tags (framework/core/build-priority.mjs, framework/cli/build-priority.mjs)
PRIORITY_CLI = ROOT / "framework" / "cli" / "build-priority.mjs"
PRIORITY_CACHE_S = 5
PRIORITY_KEY = "build-orchestrator:priority"


def _priority_sources() -> dict[str, Any]:
    """What the other plugins know about a build, each through its capability; a plugin that is off adds nothing."""
    out: dict[str, Any] = {}
    calls = {
        "slots": ("axf.agent-slots@1", lambda s: s.status()),
        "mergeQueue": ("axf.merge-queue@1", lambda s: s.queue()),
        "pulls": ("axf.merge-queue@1", lambda s: s.stacked()),
        "ui": ("ui-review@1", lambda s: s.items()),
        "plans": ("plans@1", lambda s: s.list()),
    }
    for key, (cap, read) in calls.items():
        svc = plugin_services.get(cap)
        if svc is None:
            continue
        try:
            value = read(svc)
        except Exception:  # noqa: BLE001 - a source that can't answer leaves its rows out, never the tag
            continue
        out[key] = value
    return out


def _priority_raw(*args: str, sources: bool = False) -> dict[str, Any]:
    cmd = ["node", str(PRIORITY_CLI), *args, "--json"]
    if sources:
        cmd.append("--sources")
    body = json.dumps(_priority_sources()) if sources else None
    return _node_json(cmd, 30, input=body)


def _checked(res: dict[str, Any]) -> dict[str, Any]:
    if not res.get("ok"):
        code = 503 if res.get("timeout") else 404 if "no build" in str(res.get("error")) else 400
        raise HTTPException(code, str(res.get("error") or "priority failed")[:400])
    return res


def _priority(*args: str, sources: bool = False) -> dict[str, Any]:
    return _checked(_priority_raw(*args, sources=sources))


@router.get("/priority")
def priority_list() -> dict[str, Any]:
    """Every build's priority tag and how much waits on it (cached: every tag on every screen reads this one list)."""
    # shared and single-flight: a screen full of tags, in every tab, costs one node process per cache miss
    return _checked(readcache.cached(PRIORITY_KEY, lambda: _priority_raw("list", sources=True), ttl=PRIORITY_CACHE_S))


@router.get("/priority/{build}")
def priority_get(build: str) -> dict[str, Any]:
    """One build (id or name): its priority and everything waiting on it."""
    if len(build) > 200:
        raise HTTPException(400, "bad build")
    return _priority("get", build, sources=True)


@router.post("/priority")
async def priority_set(request: Request) -> dict[str, Any]:
    """{builds: [id or name…], priority: urgent|high|normal|low|P0-P3}. Higher priority starts and lands first."""
    body = await _json_body(request)
    builds = body.get("builds") if isinstance(body.get("builds"), list) else [body.get("build")]
    names = [str(x)[:200] for x in builds if isinstance(x, str) and x.strip()][:100]
    priority = str(body.get("priority") or "")[:10]
    if not names or not priority:
        raise HTTPException(400, "needs builds and priority")
    res = _priority("set", *names, priority, "--by", brett_click(request) or "console")
    readcache.invalidate(PRIORITY_KEY)
    return res


@router.get("/brief/{build_id}")
def brief(build_id: str) -> dict[str, Any]:
    if len(build_id) > 80:
        raise HTTPException(400, "id too long")
    return _run("brief", build_id)


CONTEXT_CLI = ROOT / "framework" / "cli" / "headless-context.mjs"


@router.get("/headless/{build}")
def headless_runs(build: str) -> dict[str, Any]:
    """A build's headless runs with their start tokens and cost (headless-context@1): the live meters where this host
    can read them, else the end-of-run notes the launcher wrote on the build."""
    if len(build) > 80 or not build.replace("-", "").replace("_", "").replace(".", "").isalnum():
        raise HTTPException(400, "bad build id")
    return _node_json(["node", str(CONTEXT_CLI), "runs", "--build", build, "--json"], 30)


@router.post("/act")
async def act(request: Request) -> dict[str, Any]:
    body = await request.body()
    if len(body) > MAX_BODY:
        raise HTTPException(413, "change too large")
    try:
        change = json.loads(body or b"{}")
    except json.JSONDecodeError:
        raise HTTPException(400, "not JSON")
    if not isinstance(change, dict) or not isinstance(change.get("action"), str):
        raise HTTPException(400, "a change needs an action")
    change.pop("approver", None)  # who approves comes from the sign-in, never from the body
    res = _run("act", json.dumps(change), approver=brett_click(request))
    readcache.invalidate("build-orchestrator:table:")  # the next table read shows the change, not a stale copy
    readcache.invalidate(STATE_KEY)
    return res


# ---- what Brett said (build-origin@1): framework/cli/build-origin.mjs, zero tokens

ORIGIN_CLI = ROOT / "framework" / "cli" / "build-origin.mjs"
SAID_MAX = 8000


def _origin(*args: str) -> dict[str, Any]:
    res = _node_json(["node", str(ORIGIN_CLI), *args, "--json"], 60)
    if not res.get("ok"):
        raise HTTPException(503 if res.get("timeout") else 404 if "no build" in str(res.get("error", "")) else 400, str(res.get("error", "failed")))
    return res


def _said_args(body: dict[str, Any], who: str) -> list[str]:
    said = body.get("said")
    if not isinstance(said, str) or not said.strip():
        raise HTTPException(400, "said is required: Brett's exact words, unedited")
    if len(said) > SAID_MAX:
        raise HTTPException(413, "said is too long")
    args = ["--said", said, "--by", str(body.get("by") or who or "console")[:120]]
    for k in ("source", "at", "session", "link"):
        v = body.get(k)
        if isinstance(v, str) and v.strip():
            args += [f"--{k}", v.strip()[:500]]
    return args


async def _json_body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if len(raw) > MAX_BODY:
        raise HTTPException(413, "too large")
    try:
        body = json.loads(raw or b"{}")
    except json.JSONDecodeError:
        raise HTTPException(400, "not JSON")
    if not isinstance(body, dict):
        raise HTTPException(400, "a JSON object is needed")
    return body


@router.get("/origin/{build_id}")
def origin_get(build_id: str) -> dict[str, Any]:
    """What Brett said that started a build: his verbatim words, when, where, who launched it, the brief, addenda."""
    if len(build_id) > 80:
        raise HTTPException(400, "id too long")
    return _origin("get", build_id)


@router.post("/origin/{build_id}")
async def origin_set(build_id: str, request: Request) -> dict[str, Any]:
    """Record what Brett said (verbatim) on a build that has no words yet; his words are never replaced."""
    if len(build_id) > 80:
        raise HTTPException(400, "id too long")
    body = await _json_body(request)
    return _origin("set", build_id, *_said_args(body, brett_click(request)))


@router.post("/origin/{build_id}/addendum")
async def origin_addendum(build_id: str, request: Request) -> dict[str, Any]:
    """Add a later change Brett asked for (verbatim) to a build's origin."""
    if len(build_id) > 80:
        raise HTTPException(400, "id too long")
    body = await _json_body(request)
    return _origin("addendum", build_id, *_said_args(body, brett_click(request)))


# ---- systems check: live sync + reconciler (axf.health@1)

def _report_file() -> Path:
    data = os.environ.get("AXF_DATA_DIR") or ""
    if data and data != "off":
        return Path(data) / "builds" / "reconcile.json"
    hub = Path(os.environ.get("AXHUB_PROJECTS_DIR") or "/projects") / "amberx-axf" / "_data"
    return hub / "builds" / "reconcile.json" if hub.is_dir() else ROOT / ".axf-console" / "builds-reconcile.json"


def _age_min(iso: str, now: float) -> float:
    try:
        return (now - datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()) / 60
    except (ValueError, AttributeError):
        return 1e9


_LIVE_CACHE: tuple | None = None


def health_probe(live: dict[str, Any] | None = None, report: dict[str, Any] | None = None, now: float | None = None) -> dict[str, Any]:
    """Red: changes stuck before main. Amber: orphans, or the reconciler hasn't run. Green otherwise."""
    now = now if now is not None else time.time()
    if live is None:
        try:
            global _LIVE_CACHE
            if _LIVE_CACHE and now - _LIVE_CACHE[0] < 15:
                live = _LIVE_CACHE[1]
            else:
                p = subprocess.run(["node", str(LIVE_CLI), "status", "--json"], cwd=ROOT, capture_output=True, text=True, timeout=20)
                live = json.loads(p.stdout.strip().splitlines()[-1]) if p.stdout.strip() else {}
                _LIVE_CACHE = (now, live)
        except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError, IndexError):
            live = {}
    if report is None:
        try:
            report = json.loads(_report_file().read_text())
        except (OSError, json.JSONDecodeError):
            report = {}
    details: list[str] = []
    queued = int(live.get("queued") or 0)
    if queued and live.get("error") and _age_min(str(live.get("lastError") or ""), now) < 60 and _age_min(str(live.get("lastOk") or ""), now) >= STUCK_MIN:
        return {"status": "error", "summary": f"{queued} build change(s) haven't reached main: {str(live.get('error'))[:200]}",
                "details": ["Banners and THREADS on main are behind until they go through.", "On the VPS: `node framework/cli/builds-live.mjs flush` retries and prints why."]}
    orphans = report.get("orphans") or {}
    prs, branches = orphans.get("prs") or [], orphans.get("branches") or []
    if report.get("at"):
        details.append(f"Reconciled {report.get('at')}: {report.get('prs', 0)} PRs, {report.get('branches', 0)} branches; {len(report.get('changes') or [])} fix(es), {len(report.get('suggestions') or [])} to check.")
    if not report.get("at") or _age_min(str(report.get("at")), now) > STALE_MIN:
        return {"status": "warn", "summary": "The builds reconciler hasn't run lately: PRs and branches may not be linked to their builds.", "details": details + [
            "It runs at session start and every 10 min (cron axf-builds-reconcile). Run it: `node framework/cli/builds-reconcile.mjs --apply`."]}
    if report.get("error"):
        return {"status": "warn", "summary": f"The builds reconciler has a problem: {str(report.get('error'))[:200]}", "details": details}
    if prs or branches:
        lines = [f"PR #{p.get('number')} {p.get('branch')}: {p.get('title')}" for p in prs[:12]] + [f"branch {b.get('branch')} ({b.get('ahead')} commits, no PR)" for b in branches[:12]]
        return {"status": "warn", "summary": f"{len(prs)} open PR(s) and {len(branches)} branch(es) belong to no build.", "details": details + lines + [
            "Add each to a build in the Build orchestrator (set its branch / PR), or close it."]}
    return {"status": "ok", "summary": f"Builds are live on main; every open PR belongs to a build ({queued} change(s) queued).", "details": details}


SEES_ID = "console-sees-builds"
LIVE_FRESH_MIN = 20  # a Build manager entry whose heartbeat is newer than this is a build running right now


def _changes_dir() -> Path:
    data = os.environ.get("AXF_DATA_DIR") or ""
    if data and data != "off":
        return Path(data) / "changes"
    return Path(os.environ.get("AXHUB_PROJECTS_DIR") or "/projects") / "amberx-axf" / "_data" / "changes"


def running_now(now: float | None = None, root: Path | None = None) -> list[str]:
    """Titles of Build manager (change-log@1) entries running right now: status running, heartbeat fresh. Independent of
    the builds store, so it still says builds are running when the console can't read the store."""
    now = now if now is not None else time.time()
    root = root or _changes_dir()
    out: list[str] = []
    months = {time.strftime("%Y/%m", time.gmtime(now)), time.strftime("%Y/%m", time.gmtime(now - 32 * 86400))}
    for m in months:
        for f in sorted((root / m).glob("chg-*.json")) if (root / m).is_dir() else []:
            try:
                e = json.loads(f.read_text())
            except (OSError, json.JSONDecodeError):
                continue
            if isinstance(e, dict) and e.get("status") == "running" and _age_min(str(e.get("lastSeenAt") or ""), now) < LIVE_FRESH_MIN:
                out.append(str(e.get("title") or f.stem)[:80])
    return out


def sees_probe(summary: dict[str, Any] | None = None, running: list[str] | None = None) -> dict[str, Any]:
    """Red when builds are running but the console reads zero builds (auto-land s5, Nov 3 2026: overview, build queue
    and plan said 0 while builds ran). `summary` = what the console's own engine read gives (build-queue.mjs)."""
    if summary is None:
        try:
            p = subprocess.run(["node", "--input-type=module", "-e", "import('./framework/cli/build-queue.mjs').then((m) => console.log(JSON.stringify(m.buildsSummary())))"],
                               cwd=ROOT, capture_output=True, text=True, timeout=30)
            summary = json.loads(p.stdout.strip().splitlines()[-1]) if p.stdout.strip() else {"error": (p.stderr or "no output")[-200:], "total": 0}
        except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError, IndexError) as e:
            summary = {"error": str(e)[:200], "total": 0}
    running = running_now() if running is None else running
    total = int((summary or {}).get("total") or 0)
    if running and total == 0:
        why = (summary or {}).get("error") or "the builds store read came back empty"
        return {"status": "error", "summary": f"The console sees 0 builds while {len(running)} build(s) run: {str(why)[:160]}",
                "details": [f"Running: {', '.join(running[:6])}", "Overview, Build queue and Plan read the builds store through framework/cli/build-queue.mjs (buildsSummary).",
                            "On the VPS: `node framework/cli/builds-store.mjs verify`, then `node framework/cli/builds-live.mjs sync` in /opt/axf."]}
    run_store = len((summary or {}).get("running") or [])
    return {"status": "ok", "summary": f"The console sees {total} build(s) ({run_store} running in the store, {len(running)} live in the Build manager).", "details": []}


ESCALATED_ID = "builds-escalated"


def escalated_probe(rows: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """done-means-merged@1: red while any build is escalated (the retry ladder ran out): what broke, every try, since when."""
    if rows is None:
        try:
            r = _pipeline("escalated")
        except Exception:  # noqa: BLE001 — the probe answers unknown, never throws
            r = None
        rows = r.get("escalated") if isinstance(r, dict) else None
        if rows is None:
            return {"status": "unknown", "summary": "Couldn't read the builds store.", "unreachable": True}
    if not rows:
        return {"status": "ok", "summary": "No build is stuck: every failure is being retried or is fixed."}
    lines = [f"{x.get('id')}: {x.get('why') or x.get('kind')} Tried: {', '.join(x.get('tried') or []) or 'nothing'}. Since {x.get('since')}." for x in rows[:10]]
    names = ", ".join(str(x.get("id")) for x in rows[:5]) + ("…" if len(rows) > 5 else "")
    return {"status": "error", "summary": f"{len(rows)} build{'s' if len(rows) != 1 else ''} failed, every option used up: {names}. Press Retry to start the ladder over.",
            "details": lines, "link": f"row:{rows[0].get('id')}/tab:attempts"}


def _retry_escalated() -> dict[str, Any]:
    try:
        r = _pipeline("retry-all", "--by", "systems-check", "--why", "Retry from the systems check banner")  # axf-not-plugin:systems-check (actor name)
    except Exception as e:  # noqa: BLE001
        return {"state": "failed", "message": str(e)[:200]}
    done = r.get("retried") if isinstance(r, dict) else None
    if not isinstance(done, list):
        return {"state": "failed", "message": str((r or {}).get("error") or "retry failed")[:200]}
    return {"state": "done", "message": f"Retrying {len(done)} build(s): the ladder starts over."}


LAUNCH_CRASH_ID = "builds-launch-crash"


def launch_crash_probe() -> dict[str, Any]:
    """launch-retry: red while a build stopped retrying after LAUNCH_RETRY_MAX launch crashes in a row (E2BIG, a launcher
    error, a session that died before its first output): what broke and since when. Requeue = the auto fix."""
    try:
        r = _pipeline("launch-crashed")
    except Exception:  # noqa: BLE001 — the probe answers unknown, never throws
        return {"status": "unknown", "summary": "Couldn't read the builds store.", "unreachable": True}
    rows = r.get("crashed") if isinstance(r, dict) else None
    if not isinstance(rows, list):
        return {"status": "unknown", "summary": "Couldn't read the builds store.", "unreachable": True}
    if not rows:
        return {"status": "ok", "summary": "No build is stuck crashing at launch."}
    lines = [f"{x.get('id')}: {x.get('retries')} launch crashes in a row, last error: {x.get('lastLaunchError') or 'none printed'} (since {(x.get('launchRetry') or {}).get('at', '?')})." for x in rows[:10]]
    names = ", ".join(str(x.get("id")) for x in rows[:5]) + ("…" if len(rows) > 5 else "")
    return {"status": "error", "summary": f"{len(rows)} build{'s' if len(rows) != 1 else ''} keep{'s' if len(rows) == 1 else ''} crashing at launch: {names}. Fix the launcher error, then Requeue.",
            "details": lines, "link": f"row:{rows[0].get('id')}/tab:attempts"}


def _requeue_launch_crashed() -> dict[str, Any]:
    try:
        r = _pipeline("launch-crashed", "--requeue", "--by", "systems-check")  # axf-not-plugin:systems-check (actor name)
    except Exception as e:  # noqa: BLE001
        return {"state": "failed", "message": str(e)[:200]}
    done = r.get("requeued") if isinstance(r, dict) else None
    if not isinstance(done, list):
        return {"state": "failed", "message": str((r or {}).get("error") or "requeue failed")[:200]}
    return {"state": "done", "message": f"Requeued {len(done)} build(s) with fresh launch retries."}


_health_done = False


def ensure_health() -> bool:
    """Registers the live-sync item on the systems check once it provides axf.health@1 (plugins load in any order)."""
    global _health_done
    if _health_done:
        return True
    reg = plugin_services.get(HEALTH_CAP)
    if reg is None:
        return False
    try:
        reg.register({"id": HEALTH_ID, "label": "Builds reach main live", "service": "github", "order": 55, "severity": "error",
                      "run": lambda: health_probe(), "interval": 300,
                      "breaks": "The Build orchestrator, banners and THREADS on main show stale build status; finished work shows as pending.",
                      "instructions": ["`node framework/cli/builds-live.mjs status` / `flush` on the VPS.",
                                       "`node framework/cli/builds-reconcile.mjs` lists what it would link; `--apply` writes it (live)."]}, FOLDER)
        reg.register({"id": SEES_ID, "label": "Console sees the builds", "service": "console", "order": 56, "severity": "error",
                      "run": lambda: sees_probe(), "interval": 300,
                      "breaks": "Overview, Build queue and Plan (console and MCP) show 0 builds, so nobody sees what is running.",
                      "instructions": ["`node framework/cli/builds-store.mjs verify` on the VPS.", "`node framework/cli/builds-live.mjs sync` in /opt/axf brings main's store in."]}, FOLDER)
        reg.register({"id": ESCALATED_ID, "label": "Builds that need you", "service": "builds", "order": 54, "severity": "error",
                      "run": lambda: escalated_probe(), "interval": 60,
                      "breaks": "A build Brett asked for is not being built: the server tried every retry and stopped.",
                      "fix": {"type": "action", "label": "Retry"},
                      "autoFix": {"label": "Retry", "run": _retry_escalated, "mode": "ask"},
                      "links": [{"label": "Open the Build orchestrator", "href": "view:build-orchestrator"}],
                      "instructions": ["`node apps/console-web/plugins/build-orchestrator/pipeline.mjs escalated` lists them with every try.",
                                       "`… pipeline.mjs retry <build> [strategy]` retries one (the ladder starts over); `retry-all` retries every one."]}, FOLDER)
        reg.register({"id": LAUNCH_CRASH_ID, "label": "Builds crashing at launch", "service": "builds", "order": 53, "severity": "error",
                      "run": lambda: launch_crash_probe(), "interval": 120,
                      "breaks": "A queued build never gets started: every launch died before Claude ran (E2BIG, a launcher error), so it stopped retrying.",
                      "fix": {"type": "action", "label": "Requeue"},
                      "autoFix": {"label": "Requeue", "run": _requeue_launch_crashed, "mode": "ask"},
                      "links": [{"label": "Open the Build orchestrator", "href": "view:build-orchestrator"}],
                      "instructions": ["`node apps/console-web/plugins/build-orchestrator/pipeline.mjs launch-crashed` lists them with the last error.",
                                       "`… pipeline.mjs requeue-launch <build>` puts one back in the Queue with fresh retries; `launch-crashed --requeue` all."]}, FOLDER)
        reg.register({"id": TABLE_HEALTH_ID, "label": "Plans and builds in one table", "service": "builds", "order": 57, "severity": "warn",
                      "run": lambda: table_probe(), "interval": 600,
                      "breaks": "Until the cutover, Plan Studio and the Build orchestrator still read the older stores; build store profiles do not change what they show.",
                      "instructions": TABLE_CUT_STEPS}, FOLDER)
    except Exception:  # noqa: BLE001 — the orchestrator works without its health item
        return False
    _health_done = True
    return True


ensure_health()

# ---- the build watchdog (build-watchdogs@1): every watch through one set of routes under /watchdogs and one systems
# check item (server/watchdogs.py). The two blocks below are the row cleaner's and the session watch's own routes.
from . import watchdogs as _watchdogs  # noqa: E402

router.include_router(_watchdogs.router_for(FOLDER, brett_click))
_watchdogs.ensure_health(FOLDER)

# ---- expected state (expected-state@1): what may run on the VPS right now and every change to it, word for word
# (server/expected_state.py; the file and its one command are deploy/expected-state/expected-state.mjs).
from . import expected_state as _expected_state  # noqa: E402

router.include_router(_expected_state.router_for(brett_click))
_expected_state.ensure_health(FOLDER)  # health@1 `expected-state-store`: red while the watchdog can't read the builds store (never silent)
# The overnight check-in (claude-loop@1, deploy/claude-loop): its settings and its switch (server/checkin.py; the one
# true source is the check-in's own settings file, through deploy/claude-loop/loop.mjs).
from . import checkin as _checkin  # noqa: E402

router.include_router(_checkin.router_for(brett_click))
# The gate drill (gate-drill@1, deploy/gate-drill): the last report and a run on demand (server/gate_drill.py).
from . import gate_drill as _gate_drill  # noqa: E402

router.include_router(_gate_drill.router_for(brett_click))
# The lander's settings as a console service (axf.lander-settings@1): console-control reads and sets `setting:lander.<key>`
# through it (server/lander_settings.py → deploy/lander/settings.mjs, the one writer).
from . import lander_settings as _lander_settings  # noqa: E402

_lander_settings.provide(FOLDER)
router.include_router(_lander_settings.router_for(brett_click))  # the lander card's form (Pipeline → Services)
# Lander stalls (lander-stalls@1): a lander line repeated pass after pass with no change, read from the data-store
# namespace lander/stalls, and the clear that re-arms the watchdog (server/lander_stalls.py; MCP through plugin commands).
from . import lander_stalls as _lander_stalls  # noqa: E402

router.include_router(_lander_stalls.router_for(brett_click))
# A build's PRs as the lander sees them (landing-prs@1): per PR its onFix and whether CI is held on it, read-only
# (server/landing_prs.py → framework/cli/landing-line.mjs status <build> --prs; MCP through plugin commands).
from . import landing_prs as _landing_prs  # noqa: E402

router.include_router(_landing_prs.router_for())
# The pipeline status as plugin commands (MCP tools pipeline_status / pipeline_events / pipeline_service, voice): the same
# reader as GET /api/pipeline/* (server/pipeline_api.py → the console's pipeline_status.py).
from . import pipeline_api as _pipeline_api  # noqa: E402

router.include_router(_pipeline_api.router_for(brett_click))

# ---- the stale-row watchdog (stale-row@1): its routes under /watchdog and its systems check item (server/watchdog.py)
from . import watchdog as _watchdog  # noqa: E402

router.include_router(_watchdog.router_for(FOLDER, brett_click))
_watchdog.ensure_health(FOLDER)


# The build watchdog (build-watchdog@1): its systems check items ('Build watchdog', 'Builds the watchdog gave up on')
from . import recovery_watchdog as watchdog_mod  # noqa: E402

watchdog_mod.ensure_health()


def _watchdog(*args: str, who: str = "", timeout: int = 120) -> dict[str, Any]:
    res = watchdog_mod.run_cli(*args, actor=who, timeout=timeout)
    if res.get("ok") is False:
        err = str(res.get("error") or "watchdog failed")
        raise HTTPException(400 if "unknown setting" in err or "key=value" in err else 500, err[:400])
    return res


# REST (Brett, Nov 8 2026: "Everything comes with an API"): the same calls as the Watchdog tab, the watchdog_* MCP
# commands, `axf watchdog …` and voice. In the console container (AXF_WATCHDOG_HOST=request) the host does the work:
# scan answers with the host's last scan, run asks the host's cron for a pass (it runs within a minute).


@router.get("/recovery-watchdog/status")
def recovery_watchdog_status() -> dict[str, Any]:
    """watchdog-status@1: on/off, cron, last pass + age (stale after 3 min), the host's last scan, recent fixes, gave-up builds."""
    return {**_watchdog("status"), "host": watchdog_mod.on_host()}


@router.get("/recovery-watchdog/scan")
def recovery_watchdog_scan() -> dict[str, Any]:
    """The dry run: every build marked running, what the probe saw, its cause and the planned action. Nothing changes."""
    if watchdog_mod.on_host():
        return {**_watchdog("scan"), "ok": True, "source": "live"}
    st = _watchdog("status")
    scan = st.get("lastScan") or {"at": "", "builds": []}
    return {"ok": True, "source": "host-last-pass", "at": scan.get("at", ""), "builds": scan.get("builds", []), "stuck": [b for b in scan.get("builds", []) if b.get("stuck")],
            "note": "The console can't see the VPS's processes: this is what the host's last watchdog pass saw."}


@router.post("/recovery-watchdog/run")
async def recovery_watchdog_run(request: Request) -> dict[str, Any]:
    """One pass now ({build?} limits it to one build). On the host it runs here; from the container the host runs it."""
    body = await _json_body(request)
    build = _build_id(body["build"]) if body.get("build") else ""
    who = brett_click(request) or "console"
    if not watchdog_mod.on_host():
        r = _watchdog("request", "--by", who, *(["--build", build] if build else []), who=who)
        return {**r, "ok": True, "requested": True}
    r = _watchdog("run", *(["--build", build] if build else []), who=who, timeout=300)
    return {**r, "ok": True, "requested": False}


@router.post("/recovery-watchdog/requeue")
async def recovery_watchdog_requeue(request: Request) -> dict[str, Any]:
    """Fix (requeue): builds the watchdog gave up on back to the Queue with a fresh retry count ({builds?: [id…]}; none = all)."""
    body = await _json_body(request)
    ids = [_build_id(x) for x in (body.get("builds") or [])]
    who = brett_click(request) or "console"
    return _watchdog("requeue", *ids, who=who)


@router.get("/builds/{build_id}/recoveries")
def build_recoveries(build_id: str) -> dict[str, Any]:
    """One build's recoveries[] (watchdog-recovery@1, oldest first) and the retries it has used since its last progress."""
    try:
        return _watchdog("recoveries", _build_id(build_id))
    except HTTPException as e:
        if "no build" in str(e.detail):
            raise HTTPException(404, str(e.detail)) from e
        raise


@router.get("/recovery-watchdog/settings")
def recovery_watchdog_settings() -> dict[str, Any]:
    """The Watchdog settings (Settings → Plugins → Build orchestrator → Watchdog): {settings, keys, defaults}."""
    return _watchdog("settings")


@router.put("/recovery-watchdog/settings")
async def recovery_watchdog_settings_set(request: Request) -> dict[str, Any]:
    """Save a patch of the Watchdog settings ({key: value}; unknown keys → 400). Hot: the next pass reads them."""
    body = await _json_body(request)
    if not body:
        raise HTTPException(400, "send {key: value} (keys: enabled, intervalMin, staleMin, graceMin, maxRetries, retryOtherAccount, fyi, cooldownMin)")
    who = brett_click(request) or "console"
    return _watchdog("set", "--patch", json.dumps(body), "--by", who, who=who)



# ---- the build pipeline (Brett, Nov 8 2026): Pending → Queue → Building, run by pipeline.mjs on the VPS host

PIPELINE_CLI = CLI.parent / "pipeline.mjs"
ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,79}$")


def _pipeline_run(*args: str, who: str = "") -> dict[str, Any]:
    """Run the pipeline CLI (reads the store, the slots store, the accounts and the dispatcher's state file; writes go
    through the builds store under its lock). `who` = Brett's name on a queue / unqueue so the build says who moved it."""
    env = {k: v for k, v in os.environ.items() if k not in APPROVER_KEYS}
    if who:
        env["AXF_ACTOR"] = who
    cmd = ["node", str(PIPELINE_CLI), *args, "--json"]
    proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=120, env=env)
    out = proc.stdout.strip().splitlines()
    try:
        res = json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        res = {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-600:]}
    if not res.get("ok"):
        err = str(res.get("error") or "pipeline failed")
        raise HTTPException(404 if "no build" in err else 400 if proc.returncode == 2 else 500, err[:400])
    return res


import threading as _thr
_PIPE_CACHE: dict = {}
_PIPE_LOCK = _thr.Lock()
_PIPE_READ_ONLY = {("status",), ("launch-crashed",)}
_PIPE_TTL = 10.0


def _pipeline(*args: str, who: str = "") -> dict[str, Any]:
    """Read-only calls (status, launch-crashed) share one Node run per 10 s; any write clears the cache."""
    key = tuple(args)
    if key in _PIPE_READ_ONLY and not who:
        with _PIPE_LOCK:
            hit = _PIPE_CACHE.get(key)
            if hit and time.time() - hit[0] < _PIPE_TTL:
                return hit[1]
            res = _pipeline_run(*args)
            _PIPE_CACHE[key] = (time.time(), res)
            return res
    _PIPE_CACHE.clear()
    return _pipeline_run(*args, who=who)


def _build_id(v: Any) -> str:
    s = str(v or "").strip()
    if not ID_RE.match(s):
        raise HTTPException(400, "bad build id")
    return s


def _resolved_id(v: str) -> str:
    """The stored id of the build an id or number names (build_lookup.find_build: whole table, any profile tag,
    'all' included); the id as given when no row has it, so the CLI says what is wrong."""
    import build_lookup
    try:
        return build_lookup.resolve_id(v)
    except Exception:  # noqa: BLE001 - a store that can't answer leaves the id as given; the CLI reports it
        return v


PIPELINE_LISTS = ("table", "tabs")  # the two maps of build lists in the pipeline status: each list goes out as one page


def _pipeline_paged(res: dict[str, Any], lim: int, off: int, flt: paging.Filter) -> dict[str, Any]:
    """The pipeline status with every build list cut to one page. `totals` = rows that match per list
    ({table: {pending…}, tabs: {pending, queue, active…}}), `total` = the builds that match over all tabs."""
    out = dict(res)
    totals: dict[str, dict[str, int]] = {}
    for group in PIPELINE_LISTS:
        lists = res.get(group)
        if not isinstance(lists, dict):
            continue
        out[group], totals[group] = {}, {}
        for name, rows in lists.items():
            if isinstance(rows, list):
                out[group][name], totals[group][name] = paging.cut(rows, lim, off, flt)
            else:
                out[group][name] = rows
    return {**out, "limit": lim, "offset": off, "total": sum(totals.get("tabs", {}).values()), "totals": totals}


@router.get("/pipeline")
def pipeline_status(status: str = "", project: str = "", limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    """The pipeline table (Pending / Queue / Building), every Claude account with Fable yes / no and its parallel cap,
    the agent slots, what the dispatcher's next tick would start and why the rest waits, and the last tick's state.
    Every build list (table.*, tabs.*) is one page: ?status= / ?project= filter, ?limit= / ?offset= page, `totals` has
    the full count per list. The rest of a long tab comes from GET /pipeline/tab/{name}?offset=."""
    ensure_health()
    lim, off = paging.window(limit, offset)
    return _pipeline_paged(_pipeline("status"), lim, off, paging.Filter(status, project))


SELFCHECK_REASONS = {"console-load", "on demand", "voice"}


@router.post("/pipeline/selfcheck")
async def pipeline_selfcheck(request: Request) -> dict[str, Any]:
    """{reason?: console-load | on demand | voice}: ask the dispatcher for a self-check (every Claude account one by one,
    stale claims / slots / builds released). The console can't see the logins, so the host runs it on its next tick
    (within a minute); the answer carries the last result (state.selfCheck in GET /pipeline after that)."""
    try:
        body = await request.json()
    except (ValueError, UnicodeDecodeError):
        body = {}
    reason = str((body or {}).get("reason") or "on demand") if isinstance(body, dict) else "on demand"
    if reason not in SELFCHECK_REASONS:
        reason = "on demand"
    return _pipeline("selfcheck", "--request", "--reason", reason, who=(brett_click(request) or "console")[:80])


@router.post("/pipeline/requeue-stuck")
async def pipeline_requeue_stuck(request: Request) -> dict[str, Any]:
    """{apply?: bool}: Pending builds whose last run finished its phase with steps left (parked by the old exit rule):
    listed (dry run) or, with apply, moved back to the Queue at their place, journalled. Same function as the CLI
    (pipeline.mjs requeue-stuck), the MCP tool, voice and builds-reconcile --apply."""
    try:
        body = await request.json()
    except (ValueError, UnicodeDecodeError):
        body = {}
    apply = bool(isinstance(body, dict) and body.get("apply") is True)
    return _pipeline("requeue-stuck", *(["--apply"] if apply else []), who=(brett_click(request) or "console")[:80])


PIPELINE_TABS = ("pending", "queue", "active", "incomplete", "complete", "errors", "archive", "deleted")


@router.get("/pipeline/tab/{name}")
def pipeline_tab(name: str, status: str = "", project: str = "", limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    """One of the orchestrator's tabs (pending, queue, active, incomplete, complete, errors, archive, deleted): one page
    of the builds in it, each with its steps, the planned model + account, the account that took it, whether it is on
    hold and the actions it offers. ?status= / ?project= filter, ?limit= / ?offset= page, `total` = the builds that
    match. Read from the same shared pipeline read as GET /pipeline, so paging a tab starts no process per page."""
    if name not in PIPELINE_TABS:
        raise HTTPException(400, f"tab is one of {', '.join(PIPELINE_TABS)}")
    lim, off = paging.window(limit, offset)
    rows = (_pipeline("status").get("tabs") or {}).get(name)
    rows = rows if isinstance(rows, list) else []
    if name == "active":  # the same set as the summary's activeCount and the status table (build_lookup.active_rows)
        rows, act = _with_active(rows, project)
        return {**paging.paged({"ok": True, "tab": name, "rows": rows}, "rows", lim, off, paging.Filter(status, project)),
                "activeCount": int(act.get("total") or 0)}
    return paging.paged({"ok": True, "tab": name, "rows": rows}, "rows", lim, off, paging.Filter(status, project))


@router.get("/pipeline/health")
def pipeline_health() -> dict[str, Any]:
    """The last account health sweep (every 5 minutes on the VPS host): per account, can sign in, has credits, takes Fable."""
    res = _pipeline("status")
    return {"ok": True, "health": res.get("health"), "every": (res.get("settings") or {}).get("healthEveryMin")}


@router.post("/pipeline/health")
async def pipeline_health_now(request: Request) -> dict[str, Any]:
    """Ask for an account health sweep now: the dispatcher starts it in the background on its next tick (within a
    minute). Headless, on private login copies: never touches a running build, never signs anything out."""
    return _pipeline("health", "--request", "--by", (brett_click(request) or "console")[:80])


@router.post("/pipeline/queue")
async def pipeline_queue(request: Request) -> dict[str, Any]:
    """{id}: Pending → Queue. Brett's move: the dispatcher starts it when a slot and an account for its model are free."""
    body = await _json_body(request)
    return _pipeline("queue", _build_id(body.get("id")), "--by", (brett_click(request) or "console")[:80])


@router.post("/pipeline/unqueue")
async def pipeline_unqueue(request: Request) -> dict[str, Any]:
    """{id}: Queue → Pending (a queued build that has not started)."""
    body = await _json_body(request)
    return _pipeline("unqueue", _build_id(body.get("id")), "--by", (brett_click(request) or "console")[:80])


EMERGENCY_CLI = ROOT / "framework" / "cli" / "emergency-builds.mjs"
EMERGENCY_ONLY_BRETT = ("Only Brett sends a build to emergency, from his own signed-in console (Build orchestrator or Plan Studio 2.0). "
                        "The console token, MCP, voice and sessions cannot.")


def _emergency(*args: str, approver: str = "") -> dict[str, Any]:
    """Run framework/cli/emergency-builds.mjs. `approver` (Brett's click) is the only way AXF_APPROVER is ever set."""
    env = {k: v for k, v in os.environ.items() if k not in APPROVER_KEYS}
    if approver:
        env.update(AXF_APPROVER=approver, AXF_APPROVER_VIA="console")
    proc = subprocess.run(["node", str(EMERGENCY_CLI), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=60, env=env)
    out = proc.stdout.strip().splitlines()
    try:
        res = json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        res = {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-600:]}
    if not res.get("ok"):
        raise HTTPException(403 if proc.returncode == 3 else 400 if proc.returncode == 2 else 500, str(res.get("error") or "emergency failed")[:400])
    return res


# ---- build-id@1 (framework/spec/BUILD-ID.md): the same two calls as the console's /api/build-id, as plugin commands, so
# REST, MCP (plugin commands), the CLI and AmberX voice reach them the same way. The id is made by the one maker in Node
# (server/build_id.py → framework/cli/build-id.mjs); nothing here makes one.

@router.post("/build-id")
async def build_id_create(request: Request) -> dict[str, Any]:
    """{title, body?, via?}: a new plan in Plan Studio and its build ID (the plan and its build share it)."""
    import build_id  # server/build_id.py
    body = await _json_body(request)
    try:
        return build_id.create(body, who=str(body.get("by") or brett_click(request) or ""))
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    except (RuntimeError, subprocess.TimeoutExpired) as e:
        raise HTTPException(502, f"no build ID was made: {e}") from e


@router.get("/build-id")
def build_id_list() -> dict[str, Any]:
    """Every build ID ever made, with where it came from."""
    import build_id
    try:
        return build_id.records()
    except (RuntimeError, subprocess.TimeoutExpired) as e:
        raise HTTPException(502, str(e)) from e


@router.get("/build-id/{build_id_}")
def build_id_get(build_id_: str) -> dict[str, Any]:
    """One build ID: was it made by Plan Studio, by whom and when, its build's status, and what the intake gate says."""
    import build_id
    try:
        return build_id.state(build_id_[:200])
    except (RuntimeError, subprocess.TimeoutExpired) as e:
        raise HTTPException(502, str(e)) from e


# ---- build-id@1: the builds and requests the intake gate refused, and the one way back (a person's un-reject)

REJECT_ONLY_BRETT = ("Un-reject is Brett's own decision, from his signed-in console session. The console token (this command through REST, MCP, "
                     "the CLI or voice), a session and an agent are refused: a rejected build never runs again without a human.")


@router.get("/rejected")
def rejected_list(request: Request) -> dict[str, Any]:
    """The rejected builds and requests, newest first: { rejected: [{ kind, key, id, title, reason, detail, line, at,
    by, from, canUnreject }], canUnreject }. `canUnreject` = this request is Brett's own signed-in console."""
    return {**_pipeline_run("rejected"), "canUnreject": bool(brett_click(request))}


@router.post("/rejected/unreject")
async def rejected_unreject(request: Request) -> dict[str, Any]:
    """{key, confirm}: put a rejected build (key = its build ID) or request (key = its rejected ref) back. Brett only,
    from his own signed-in console session: everything else gets 403. Needs confirm: true."""
    who = brett_click(request)
    if not who:
        raise HTTPException(403, REJECT_ONLY_BRETT)
    body = await _json_body(request)
    key = str(body.get("key") or body.get("id") or "").strip()
    if not key or len(key) > 200:
        raise HTTPException(400, "key: the build ID or the rejected ref")
    if body.get("confirm") is not True:
        raise HTTPException(400, "un-reject needs confirm: true")
    env = {k: v for k, v in os.environ.items() if k not in APPROVER_KEYS}
    env.update(AXF_APPROVER=who, AXF_APPROVER_VIA="console", AXF_ACTOR=who)
    proc = subprocess.run(["node", str(PIPELINE_CLI), "unreject", key, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=120, env=env)
    out = proc.stdout.strip().splitlines()
    try:
        res = json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        res = {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-600:]}
    if not res.get("ok"):
        err = str(res.get("error") or "un-reject failed")
        raise HTTPException(403 if proc.returncode == 3 else 404 if "no rejected" in err else 400, err[:400])
    readcache.invalidate("build-orchestrator:table:")
    _PIPE_CACHE.clear()
    return res


@router.get("/pipeline/emergency")
def pipeline_emergency_list(request: Request) -> dict[str, Any]:
    """The emergency builds (sent by Brett: they skip the line, build in the 2 emergency slots and land first), each
    with its status and whether its slot grant is on file. `canSend` = this request is Brett's own signed-in console."""
    return {**_emergency("list"), "canSend": bool(brett_click(request))}


@router.post("/pipeline/emergency")
async def pipeline_emergency(request: Request) -> dict[str, Any]:
    """{id}: send a Pipeline 2.0 build to emergency. Brett only, from his own signed-in console session: the console
    token (MCP, REST commands, voice) and every session are refused with 403. The build is tagged emergency, skips the
    one-active-build line, builds in the emergency slot pool (2 places beside the orchestrator's) and lands first."""
    who = brett_click(request)
    if not who:
        raise HTTPException(403, EMERGENCY_ONLY_BRETT)
    body = await _json_body(request)
    readcache.invalidate("build-orchestrator:table:")
    return _emergency("send", _build_id(body.get("id")), approver=who)


@router.post("/pipeline/emergency/clear")
async def pipeline_emergency_clear(request: Request) -> dict[str, Any]:
    """{id}: an emergency build becomes an ordinary build again (the tag and the slot grant go; running sessions finish)."""
    body = await _json_body(request)
    readcache.invalidate("build-orchestrator:table:")
    return _emergency("clear", _build_id(body.get("id")))


BUILD_ACTIONS = ("unqueue", "hold", "release", "archive", "unarchive", "delete", "restore")


@router.post("/pipeline/action")
async def pipeline_action(request: Request) -> dict[str, Any]:
    """{action, ids: [id…] | id, why?}: the Queue / Archive / Deleted actions on one build or many (bulk select).
    unqueue = back to Pending; hold / release = stays in the Queue, skipped by the dispatcher until released; archive /
    unarchive; delete = soft delete (kept in the builds store forever, Deleted tab) / restore. Builds with a live session
    are refused, the others still go: { done: [{ id, status, tab }], refused: [{ id, error }] }."""
    body = await _json_body(request)
    action = str(body.get("action") or "")
    if action not in BUILD_ACTIONS:
        raise HTTPException(400, f"action is one of {', '.join(BUILD_ACTIONS)}")
    raw = body.get("ids")
    ids = raw if isinstance(raw, list) else [body.get("id")]
    ids = [_resolved_id(_build_id(x)) for x in ids[:200]]
    if not ids:
        raise HTTPException(400, "no build id given")
    why = str(body.get("why") or "")[:300]
    args = [action, *ids, "--by", (brett_click(request) or "console")[:80]]
    if why.strip():
        args += ["--why", why]
    return _pipeline(*args)


@router.get("/fix-prs/{build}")
def build_fix_prs(build: str) -> dict[str, Any]:
    """A build's fix PRs (fix-prs@1; fix-pr@1: red CI is fixed by its own PR off main, the build lands on top). An
    original: `fixPrs`, every fix attempt oldest first ({build, pr, branch, attempt, state, label, url, target}), `state`
    (fix-pending, fix-open, fix-landed, landing-on-fix) and `needsLook` from the third attempt on. A fix build:
    `fixFor` {build, attempt, failedHead, failedChecks} and `chain`, the chain it is part of. Read-only: the lander
    writes these records. The same answer as `orchestrator.mjs fix-prs <id>`, MCP build-orchestrator_fix-prs and the
    voice action build.fixPrs; the deep link is row:<build>/fix-pr:<n>."""
    res = _run("fix-prs", _build_id(build))
    if not res.get("ok"):
        raise HTTPException(404, res.get("error") or f'no build "{build}"')
    return res


FIX_MERGE_FAILED = "fix-merge-failed"  # builds@1 status: merged right after its green fix PR, smoke test failed, merge reverted


@router.get("/fix-merge")
def fix_merge_list() -> dict[str, Any]:
    """Every build in fix-merge-failed (fix-merge@1): { status, label, count, builds: [the record of GET
    fix-merge/{build}] }, newest failure first. The same builds as ?status=fix-merge-failed on the lists (GET /state,
    /table, /pipeline, /pipeline/tab/errors). The same answer as `orchestrator.mjs fix-merge`."""
    res = _run("fix-merge")
    if res.get("timeout"):
        raise HTTPException(503, res["error"])
    return res


@router.get("/fix-merge/{build}")
def build_fix_merge(build: str) -> dict[str, Any]:
    """A build's failed fix merge (fix-merge@1): the lander merged it right after its green fix PR, the smoke test on
    main failed and the merge was reverted. `failed` (is it in fix-merge-failed now), `fixMergeFailure` ({at, mergeSha,
    revertSha, failed: [smoke checks], fixBuild}), `failedChecks`, `fixBuild` ({id, title, status, pr, branch, landed}),
    `waitsFor` ('fix-build' until that build landed), `returnsTo` (queued; build-complete on Pipeline 2.0) and `line`,
    the same in one sentence. Asked of the fix build, it answers with the build it fixes (`fixes`). A build with no
    such record answers failed: false, fixMergeFailure: null. Read-only: the lander writes the record. The same answer
    as `orchestrator.mjs fix-merge <id>` and MCP build-orchestrator_fix-merge; the deep link is row:<build>."""
    res = _run("fix-merge", _build_id(build))
    if res.get("timeout"):
        raise HTTPException(503, res["error"])
    if not res.get("ok"):
        raise HTTPException(404, res.get("error") or f'no build "{build}"')
    return res


@router.get("/attempts/{build}")
def build_attempts(build: str) -> dict[str, Any]:
    """done-means-merged@1: every attempt on a build (strategy, model, account, result), the open failure, the merge +
    CI + verify evidence, the escalation and what the retry ladder tries next (pipeline.mjs attempts)."""
    return _pipeline("attempts", _build_id(build))


RETRY_STRATEGIES = ("retry", "merge-main", "fix:targeted", "fix:regenerate", "fix:redo-step", "fresh-session", "switch-model", "switch-account")


@router.post("/retry/{build}")
async def build_retry(build: str, request: Request) -> dict[str, Any]:
    """{strategy?, why?}: Retry by hand. The open failure's attempts so far are marked skipped (they stay in the log), the
    escalation clears and the build is fixing again: the next tick relaunches it on the ladder's first rung, or at once
    on the strategy given (never above the step's pinned model). A build with no failure goes back to the Queue."""
    body = await _json_body(request)
    strategy = str(body.get("strategy") or "").strip()
    if strategy and strategy not in RETRY_STRATEGIES:
        raise HTTPException(400, f"strategy is one of {', '.join(RETRY_STRATEGIES)}")
    args = ["retry", _build_id(build), *([strategy] if strategy else []), "--by", (brett_click(request) or "console")[:80]]
    why = str(body.get("why") or "")[:300]
    if why.strip():
        args += ["--why", why]
    return _pipeline(*args)


@router.get("/launch-state/{build}")
def build_launch_state(build: str) -> dict[str, Any]:
    """launch-retry + land-clash bounce: runs, crashes, the launch-retry record (lastLaunchError, retries, retryAt,
    gaveUp) and the last bounce (bounceReason, the merge-main step) of one build (pipeline.mjs launch-state)."""
    return _pipeline("launch-state", _build_id(build))


@router.post("/pipeline/requeue-launch")
async def pipeline_requeue_launch(request: Request) -> dict[str, Any]:
    """{id}: put a build that crashed at launch back in the Queue now, launch retries reset (pipeline.mjs requeue-launch)."""
    body = await _json_body(request)
    return _pipeline("requeue-launch", _build_id(body.get("id")), "--by", (brett_click(request) or "console")[:80])


@router.post("/pipeline/clash-bounce")
async def pipeline_clash_bounce(request: Request) -> dict[str, Any]:
    """{id, files?: [path…], head?}: a build with every step done that clashes with main gets one merge-main step and goes
    back to the Queue. Without files the server works the clash out with git merge-tree (pipeline.mjs clash-bounce)."""
    body = await _json_body(request)
    args = ["clash-bounce", _build_id(body.get("id")), "--by", (brett_click(request) or "console")[:80]]
    files = body.get("files")
    if isinstance(files, list) and files:
        args += ["--files", ",".join(str(f)[:200] for f in files[:20] if str(f).strip())]
    head = str(body.get("head") or "").strip()
    if head:
        if not re.fullmatch(r"[0-9a-f]{7,40}", head):
            raise HTTPException(400, "head is a commit sha")
        args += ["--head", head]
    return _pipeline(*args)


@router.post("/pipeline/dedupe-steps")
async def pipeline_dedupe_steps(request: Request) -> dict[str, Any]:
    """{apply?: bool, ids?: [id…]}: collapse repeated steps (a done copy wins), one journal revision per build; a dry run
    without apply (pipeline.mjs dedupe-steps = builds-store.mjs dedupe-steps)."""
    body = await _json_body(request)
    raw = body.get("ids")
    ids = [_build_id(x) for x in raw[:200]] if isinstance(raw, list) else []
    return _pipeline("dedupe-steps", *ids, *(["--apply"] if body.get("apply") is True else []), "--by", (brett_click(request) or "console")[:80])


@router.post("/pipeline/split")
async def pipeline_split(request: Request) -> dict[str, Any]:
    """{id}: ask the orchestrator to (re)split a build into ≤ 30-min steps on its next tick (the console container has no
    Claude; the dispatcher on the host does it within a minute)."""
    body = await _json_body(request)
    return _pipeline("split", _build_id(body.get("id")), "--request", "--by", (brett_click(request) or "console")[:80])


@router.post("/pipeline/account")
async def pipeline_account(request: Request) -> dict[str, Any]:
    """{name, fable?: on|off|auto, parallel?: n}: the pipeline's own record of a Claude account (never a credential).
    `parallel` is the account's Sessions per account: saved as its one key, claude-workers perAccount.<name>.building.
    An account is switched on or off in Claude accounts, its one owner: `use` is refused here."""
    body = await _json_body(request)
    name = str(body.get("name") or "").strip()
    if not re.match(r"^[a-z0-9][a-z0-9-]{0,31}$", name):
        raise HTTPException(400, "bad account name")
    args = ["account", name]
    if body.get("fable") in ("on", "off", "auto"):
        args += ["--fable", str(body["fable"])]
    if isinstance(body.get("parallel"), int) and 1 <= body["parallel"] <= 20:
        args += ["--parallel", str(body["parallel"])]
    if "use" in body:
        raise HTTPException(400, "an account is switched on or off in Claude accounts (its one owner), not through the orchestrator")
    if len(args) == 2:
        raise HTTPException(400, "nothing to change")
    return _pipeline(*args)


@router.get("/pipeline/settings")
def pipeline_settings() -> dict[str, Any]:
    return _pipeline("settings")


# Fill every slot (BUILD-PARALLEL): the three Claude settings the fill round follows, by their pipeline names
FILL_KEYS = {"fillSlots": "builds.fillSlots", "maxParallelPerBuild": "builds.maxParallelPerBuild", "autoQueuePending": "builds.autoQueuePending"}
STEP_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")


def fill_settings_set(request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """The fill settings part of POST /pipeline/settings: written as Claude settings through axf.claude-settings@1,
    which derives the owner approval from the request itself. autoQueuePending is refused here unless the request is
    Brett's own click (owner-only); fillSlots on and a higher maxParallelPerBuild need him too (claude-settings says so)."""
    values = {FILL_KEYS[k]: v for k, v in body.items() if k in FILL_KEYS}
    if not values:
        return {}
    if "autoQueuePending" in body and not brett_click(request):
        raise HTTPException(403, "Auto-queue pending builds is owner-only: only Brett's own click in the console changes it")
    if "maxParallelPerBuild" in body and not (isinstance(body["maxParallelPerBuild"], int) and 1 <= body["maxParallelPerBuild"] <= 12):
        raise HTTPException(400, "maxParallelPerBuild is a whole number from 1 to 12")
    if "fillSlots" in body and not isinstance(body["fillSlots"], bool):
        raise HTTPException(400, "fillSlots is true or false")
    svc = plugin_services.get("axf.claude-settings@1")
    if svc is None:
        raise HTTPException(503, "the Claude settings plugin is not installed: fill settings can't be changed")
    r = svc.set_for(request, values) if hasattr(svc, "set_for") else svc.set(values, brett_click(request) or "console")
    if not r.get("ok"):
        raise HTTPException(403 if r.get("code") == "denied" else 400, str(r.get("message") or "refused")[:400])
    return {"changed": r.get("changed", [])}


FILL_LISTS = ("ready", "builds", "sessions")  # the lists that grow with the builds; slots.rows is one row per slot


@router.get("/pipeline/fill")
def pipeline_fill(build: str = "", status: str = "", project: str = "", limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    """Fill every slot, read-only: the slots (one row per slot: which build and step, or free), the ready steps, what the
    next round would launch (planFill dry run, with why the rest waits), the settings; ?build=<id> adds that build's
    steps with their dependency state (done / running in slot N / ready / waiting on …). The ready steps, the running
    builds and the step sessions are one page each (?limit= / ?offset=, ?project= filter); `total` = the ready steps,
    `totals` the count per list. ?status= keeps the slots in that state (running, free …)."""
    lim, off = paging.window(limit, offset)
    res = _pipeline("fill", "status", *([_build_id(build)] if build else []))
    flt = paging.Filter(None, project)
    out, totals = dict(res), {}
    for key in FILL_LISTS:
        if isinstance(res.get(key), list):
            out[key], totals[key] = paging.cut(res[key], lim, off, flt)
    want = set(paging.statuses(status))
    slots = res.get("slots")
    if want and isinstance(slots, dict) and isinstance(slots.get("rows"), list):
        out["slots"] = {**slots, "rows": [r for r in slots["rows"] if isinstance(r, dict) and str(r.get("state") or "") in want]}
    return {**out, "limit": lim, "offset": off, "total": totals.get("ready", 0), "totals": totals}


@router.post("/pipeline/fill/run")
async def pipeline_fill_run(request: Request) -> dict[str, Any]:
    """One dispatcher round now (on the VPS host it runs at once; from the console's container it is filed for the host's
    next minute)."""
    return _pipeline("fill", "run", "--by", (brett_click(request) or "console")[:80], who=(brett_click(request) or "console")[:80])


@router.post("/pipeline/fill/settings")
async def pipeline_fill_settings(request: Request) -> dict[str, Any]:
    """{fillSlots?, maxParallelPerBuild?, autoQueuePending?}: the fill settings alone (the MCP command
    pipeline-fill-settings, `pipeline.mjs fill set`, the voice action). Same rules as POST /pipeline/settings."""
    body = await _json_body(request)
    if not any(k in FILL_KEYS for k in body):
        raise HTTPException(400, "send fillSlots, maxParallelPerBuild and/or autoQueuePending")
    fill = fill_settings_set(request, body)
    return {"ok": True, **fill, "settings": _pipeline("fill", "status").get("settings")}


@router.post("/builds/{build_id}/steps/{step}/deps")
async def step_deps(build_id: str, step: str, request: Request) -> dict[str, Any]:
    """{dependsOn: [stepId…]} sets the step's dependencies ([] = independent: it may run in parallel as soon as the build
    runs); {dependsOn: null} or {sequential: true} = no list (it waits for the step before it). Unknown ids, the step
    itself and cycles are refused."""
    body = await _json_body(request)
    if not STEP_RE.match(step):
        raise HTTPException(400, "bad step id")
    deps = body.get("dependsOn", None)
    if body.get("sequential") is True or deps is None:
        arg = "sequential"
    elif isinstance(deps, list) and all(isinstance(x, str) and STEP_RE.match(x) for x in deps):
        arg = json.dumps(deps)
    else:
        raise HTTPException(400, "dependsOn is a list of step ids, or null")
    who = (brett_click(request) or "console")[:80]
    return _pipeline("fill", "deps", _build_id(build_id), step, arg, "--by", who, who=who)


@router.post("/pipeline/settings")
async def pipeline_settings_set(request: Request) -> dict[str, Any]:
    """{key: value…} for pipeline-settings@1 (parallelPerAccount, stepsInParallel, fablePlans, useConsoleAccount, maxRuns, idleAfterMin,
    probeDays, splitProvider, apiOverflow, apiAccounts) and the fill settings (fillSlots, maxParallelPerBuild, autoQueuePending: Claude
    settings, see fill_settings_set). parallelPerAccount is Sessions per account: saved as its one key, claude-workers
    limits.building (settings-sources@1); autoQueue and briefMaxBytes are Claude settings and are refused here. Turning the
    API overflow rule on spends money per token: only Brett's own click does that (a session, MCP or voice may turn it off);
    so is Auto-queue pending builds, either way."""
    body = await _json_body(request)
    allowed = {"parallelPerAccount", "stepsInParallel", "fablePlans", "useConsoleAccount", "maxRuns", "idleAfterMin", "probeDays", "splitProvider", "apiOverflow", "apiAccounts"}
    if body.get("apiOverflow") is True and not brett_click(request):
        raise HTTPException(403, "turning the API overflow rule on is Brett's own click in the console (it bills per token)")
    fill = fill_settings_set(request, body)
    if fill and not any(k in allowed for k in body):
        return {"ok": True, **fill, "fill": _pipeline("fill", "status").get("settings")}

    def val(v: Any) -> str:
        if isinstance(v, bool):
            return "true" if v else "false"
        return ",".join(map(str, v)) if isinstance(v, list) else str(v)

    pairs = [f"{k}={val(v)}" for k, v in body.items() if k in allowed]
    if not pairs:
        raise HTTPException(400, "nothing to change")
    res = _pipeline("set", *pairs)
    return {**res, **fill} if fill else res


@router.get("/pipeline/limits")
def pipeline_limits() -> dict[str, Any]:
    """Settings → Plugins → Build orchestrator → API limits & routing rules, as data: the overflow rule and the API accounts
    the dispatcher may use (pipeline-settings@1), plus each API account's caps, alert level, on/off and spend and the routing
    rules in order (Job routing, through capability axf.claude-accounts@1; null when that plugin is off)."""
    s = _pipeline("settings")
    settings = s.get("settings") or {}
    out: dict[str, Any] = {"ok": True, "apiOverflow": bool(settings.get("apiOverflow")), "apiAccounts": settings.get("apiAccounts") or [],
                           "routing": None, "why": "", "change": {
                               "overflow": "POST /pipeline/settings {apiOverflow, apiAccounts}",
                               "apiAccount": "claude-accounts POST /routing/api {op: add|remove|enable|disable|caps, name, label?, dailyCapUsd?, weeklyCapUsd?, alertAt?}",
                               "rule": "claude-accounts POST /routing/rule {op: add|update|remove|move|enable|disable, id?, rule?, to?}"}}
    svc = plugin_services.get("axf.claude-accounts@1")
    if svc is None or not hasattr(svc, "routing"):
        out["why"] = "Job routing (API accounts and rules) comes from the Claude accounts plugin, which is off or not loaded."
        return out
    try:
        out["routing"] = svc.routing()
    except HTTPException as e:
        out["why"] = str(e.detail)[:200]
    return out


@router.post("/pipeline/route")
async def pipeline_route(request: Request) -> dict[str, Any]:
    """{id, route: api|subscription|auto}: the per-build override. api = only API-key accounts (billed per token, under
    their caps; Brett's own click), subscription = never an API account, auto = subscriptions, API only by overflow."""
    body = await _json_body(request)
    route = str(body.get("route") or "")
    if route not in ("api", "subscription", "auto"):
        raise HTTPException(400, "route is api, subscription or auto")
    who = brett_click(request)
    if route == "api" and not who:
        raise HTTPException(403, "sending a build to an API account is Brett's own click in the console (it bills per token)")
    return _pipeline("route", _build_id(body.get("id")), route, "--by", (who or "console")[:80])


# ---- custom groups and custom tabs (groups.mjs, build-groups@1; Brett, Nov 13 2026)
GROUPS_CLI = CLI.parent / "groups.mjs"
GROUP_OPS = ("create", "update", "move", "delete", "assign")
GROUP_ACTIONS = ("queue", "land", "archive", "priority")


def _behind() -> dict[str, int]:
    """Commits behind main per build, as far as the merge queue knows (axf.merge-queue@1; empty when it is off)."""
    svc = plugin_services.get("axf.merge-queue@1")
    if svc is None:
        return {}
    out: dict[str, int] = {}
    try:
        q = svc.queue() or {}
        rows = [*(q.get("items") or []), *(q.get("waiting") or []), *(q.get("kicked") or [])]
    except Exception:  # noqa: BLE001 - no merge queue data means no "behind" numbers, never an error
        return {}
    for r in rows:
        if isinstance(r, dict) and isinstance(r.get("build"), str) and isinstance(r.get("behind"), int):
            out[r["build"]] = r["behind"]
    return out


def _groups(*args: str, body: dict[str, Any] | None = None, who: str = "") -> dict[str, Any]:
    env = {k: v for k, v in os.environ.items() if k not in APPROVER_KEYS}
    if who:
        env["AXF_ACTOR"] = who
    payload = {"behind": _behind(), **(body or {})}
    proc = subprocess.run(["node", str(GROUPS_CLI), *args, "--sources", "--json"], cwd=ROOT, capture_output=True, text=True,
                          timeout=120, env=env, input=json.dumps(payload))
    out = proc.stdout.strip().splitlines()
    try:
        res = json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        res = {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-600:]}
    if not res.get("ok"):
        err = str(res.get("error") or "groups failed")
        raise HTTPException(404 if err.startswith("no group") else 400 if proc.returncode == 2 else 500, err[:400])
    return res


@router.get("/groups")
def groups_list() -> dict[str, Any]:
    """Every custom group of the active project: name, colour, tab, sort, filter, rule, the builds in it sorted by state
    (partial, pending, queued, running, failed, done, landed) and the count per state."""
    return _groups("list")


@router.get("/groups/tabs")
def groups_tabs() -> dict[str, Any]:
    """The groups pinned as tabs next to Pending, Queue, Active … and the builds each tab shows."""
    return _groups("tabs")


@router.get("/groups/{group}")
def groups_get(group: str) -> dict[str, Any]:
    """One group by id or name, its builds sorted the group's way."""
    return _groups("show", group[:80])


@router.post("/groups")
async def groups_change(request: Request) -> dict[str, Any]:
    """{op: create|update|move|delete|assign, …}: create {name, color?, tab?, sort?, filter?, rule?, builds?}; update
    {group, name?, color?, tab?, sort?, filter?, rule?}; move {group, to: index|up|down|first|last}; delete {group};
    assign {groups: [group…], builds: [id…], mode: add|remove|set}. Saved per project."""
    body = await _json_body(request)
    if body.get("op") not in GROUP_OPS:
        raise HTTPException(400, f"op is one of {', '.join(GROUP_OPS)}")
    return _groups("apply", body={"op": body}, who=(brett_click(request) or "console")[:80])


@router.post("/groups/{group}/action")
async def groups_action(group: str, request: Request) -> dict[str, Any]:
    """{action: queue|land|archive|priority, priority?, why?}: one action on every build of the group it fits (queue =
    its Pending builds, land = its Done builds go first in the merge queue, archive = all without a live session,
    priority = all). {done, refused, skipped}."""
    body = await _json_body(request)
    action = str(body.get("action") or "")
    if action not in GROUP_ACTIONS:
        raise HTTPException(400, f"action is one of {', '.join(GROUP_ACTIONS)}")
    args = ["act", group[:80], action]
    if body.get("priority"):
        args += ["--priority", str(body["priority"])[:10]]
    if str(body.get("why") or "").strip():
        args += ["--why", str(body["why"])[:300]]
    who = (brett_click(request) or "console")[:80]
    return _groups(*args, "--by", who, who=who)


def request_build(title: str, detail: str = "", *, by: str = "console", source: str = "", said: str = "", priority: str = "",
                  queue: bool = True) -> dict[str, Any]:
    """File a build with the orchestrator (it assigns the id) and, by default, put it in the Queue: the dispatcher starts
    it. The one way in for every other plugin (Build manager, Fix with Claude, feature assist): nothing else launches."""
    import tempfile
    with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as f:
        f.write(str(detail or "")[:8000])
        detail_file = f.name
    try:
        args = ["request", "--title", str(title or "").strip()[:300] or "Build", "--detail-file", detail_file, "--by", (by or "console")[:80]]
        if source:
            args += ["--source", source[:60]]
        if said:
            args += ["--said", said[:6000]]
        if priority in ("P0", "P1", "P2", "P3"):
            args += ["--priority", priority]
        if queue:
            args.append("--queue")
        return _pipeline(*args, who=by)
    finally:
        try:
            os.unlink(detail_file)
        except OSError:
            pass


@router.post("/pipeline/request")
async def pipeline_request(request: Request) -> dict[str, Any]:
    """{title, detail?, said?, priority?, queue? (default true)}: file a build with the orchestrator and queue it. This is
    the only way to ask for a build to start; the dispatcher picks the account and model and launches it."""
    body = await _json_body(request)
    title = str(body.get("title") or "").strip()
    if not title:
        raise HTTPException(400, "a build needs a title")
    return request_build(title, str(body.get("detail") or ""), by=(brett_click(request) or "console"), source="console",
                         said=str(body.get("said") or ""), priority=str(body.get("priority") or ""), queue=body.get("queue") is not False)


P2_CLI = CLI.parent / "pipeline2.mjs"
P2_ACTIONS = ("queue", "hold", "stop", "release", "retry", "rebuild", "run-ci", "land", "cancel", "archive")
CONFIRM_ACTIONS = ("stop", "archive")  # the Pipeline screen's destructive presses: the caller says confirm: true
CLASH_ANSWERS = ("run-all", "defer")  # build-clash@1: a clash answered by hand (the pipeline answers run-all itself)


def build_act(build_id: str, action: str, *, by: str = "console", why: str = "", step: str = "") -> dict[str, Any]:
    """One tap on a Pipeline 2.0 build or one of its steps (pipeline2.mjs actBuild decides everything): queue, hold,
    stop, release, retry, rebuild, run-ci, land, cancel (archive is the same), or a clash answered by hand (run-all,
    defer). A tap that does not fit where the build is → 400 with the reason."""
    if action not in P2_ACTIONS + CLASH_ANSWERS:
        raise HTTPException(400, f"action is one of {', '.join(P2_ACTIONS + CLASH_ANSWERS)}")
    args = ["node", str(P2_CLI), "act", _build_id(build_id), action, "--by", (by or "console")[:80], "--json"]
    if step:
        if not ID_RE.match(step):
            raise HTTPException(400, "bad step id")
        args += ["--step", step]
    if why.strip():
        args += ["--why", why[:300]]
    env = {k: v for k, v in os.environ.items() if k not in APPROVER_KEYS}
    env["AXF_ACTOR"] = (by or "console")[:80]
    try:
        proc = subprocess.run(args, cwd=ROOT, capture_output=True, text=True, timeout=660, env=env)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise HTTPException(500, f"the orchestrator could not run: {str(e)[:200]}") from None
    out = proc.stdout.strip().splitlines()
    try:
        res = json.loads(out[-1]) if out else {"ok": False, "error": proc.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        res = {"ok": False, "error": (proc.stderr or proc.stdout).strip()[-600:]}
    if not res.get("ok"):
        err = str(res.get("error") or "the orchestrator refused")
        raise HTTPException(404 if "no build" in err else 400 if proc.returncode == 2 else 500, err[:400])
    return res


@router.post("/pipeline/act")
async def pipeline_act(request: Request) -> dict[str, Any]:
    """{id, action, step?, why?}: one tap on a Pipeline 2.0 build or one of its steps. queue = move it on (split it, give
    it the active place when it is next); hold / release = a waiting build keeps its place and is skipped; stop = a
    started build is held where it is until released or archived; retry = failed
    parts leave failed forward; rebuild = a failed step is built again, a build that failed while landing is recompiled;
    run-ci = back to Running CI; land = the lander takes it now; cancel / archive = archived. The VPS decides; a tap
    that does not fit is refused with the reason. stop and archive need `confirm: true`."""
    body = await _json_body(request)
    if str(body.get("action") or "") in CONFIRM_ACTIONS and body.get("confirm") is not True:
        raise HTTPException(400, f"{body.get('action')} needs confirm: true (it takes a build out of the line)")
    return build_act(str(body.get("id") or ""), str(body.get("action") or ""), by=(brett_click(request) or "console"),
                     why=str(body.get("why") or ""), step=str(body.get("step") or ""))


@router.post("/pipeline/clash-answer")
async def pipeline_clash_answer(request: Request) -> dict[str, Any]:
    """{id, answer: run-all | defer, why?}: answer a build's clash by hand (build-clash@1). A clash never blocks: the
    pipeline answers run-all itself and a conflict with main is fixed by a session. run-all = every step runs (also
    undoes a defer); defer = each clashing step that has not started waits for the build it clashes with and starts by
    itself when that build lands. Refused with the reason when the build has no clash or a person already answered."""
    body = await _json_body(request)
    answer = str(body.get("answer") or body.get("action") or "")
    if answer not in CLASH_ANSWERS:
        raise HTTPException(400, f"answer is one of {', '.join(CLASH_ANSWERS)}")
    return build_act(str(body.get("id") or ""), answer, by=(brett_click(request) or "console"), why=str(body.get("why") or ""))


@router.get("/pipeline/clashes")
def pipeline_clashes() -> dict[str, Any]:
    """Every Pipeline 2.0 build that carries a clash: what it clashes with, the answer (the pipeline's own or a
    person's), whether Run all / Defer may still be chosen, and the steps whose session resolves a conflict with main."""
    try:
        proc = subprocess.run(["node", str(P2_CLI), "clashes", "--json"], cwd=ROOT, capture_output=True, text=True, timeout=60)
        out = proc.stdout.strip().splitlines()
        return json.loads(out[-1]) if out else {"ok": False, "clashes": [], "error": proc.stderr.strip()[-400:] or "no output"}
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as e:
        raise HTTPException(500, f"the orchestrator could not run: {str(e)[:200]}") from None


class DispatchService:
    """axf.build-dispatch@1: the one way for other plugins to start a build. request(title, detail, by=…, source=…,
    priority=…, queue=True) → {ok, id, status}; queue(id, by) puts an existing build in the Queue; build(id) reads one;
    act(id, action, by=…, why=…, step=…) is one tap on a Pipeline 2.0 build or step (queue, hold, release, retry,
    rebuild, run-ci, land, cancel)."""

    def act(self, build_id: str, action: str, by: str = "console", why: str = "", step: str = "") -> dict[str, Any]:
        return build_act(build_id, action, by=by, why=why, step=step)

    def request(self, title: str, detail: str = "", **kw: Any) -> dict[str, Any]:
        return request_build(title, detail, **kw)

    def queue(self, build_id: str, by: str = "console") -> dict[str, Any]:
        return _pipeline("queue", _build_id(build_id), "--by", by[:80])

    def build(self, build_id: str) -> dict[str, Any]:
        """{id, status, steps, pipeline…} of one build (so a caller can follow what it asked for)."""
        return _pipeline("show", _build_id(build_id)).get("build") or {}


plugin_services.provide("axf.build-dispatch@1", DispatchService(), Path(__file__).resolve().parents[1].name)


# ── build store profiles (build-store-profiles@1, the one table) ─────────────────────────────────────────────────────
# One store is active; every builds and plans read takes its rows only (framework/cli/build-items.mjs). The same calls
# as `node framework/cli/profiles.mjs store …`, the MCP commands store-profile-list / store-profile-switch and the
# console action build-orchestrator.store-profile-switch (voice: "switch build store to <name>").
PROFILES_CLI = ROOT / "framework" / "cli" / "profiles.mjs"
STORE_PROFILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.'-]{0,59}$")


def _store_profiles(*args: str) -> dict[str, Any]:
    res = _node_json(["node", str(PROFILES_CLI), "store", *args, "--json"], 120)
    if not res.get("ok"):
        err = str(res.get("error") or "the build store profiles could not be read")
        raise HTTPException(504 if res.get("timeout") else 404 if err.startswith("no build store profile") else 409 if "exists already" in err else 502, err)
    res.pop("text", None)
    return res


def _store_profile_name(v: Any) -> str:
    name = str(v or "").strip()
    if not STORE_PROFILE_NAME.match(name):
        raise HTTPException(400, "a build store profile needs a name: letters, digits, spaces and dashes")
    return name


@router.get("/store-profiles")
def store_profiles_list() -> dict[str, Any]:
    """Every build store profile: id, name, its plans, builds and rows per status, and which one is active."""
    return _store_profiles("list")


@router.post("/store-profiles")
async def store_profiles_create(request: Request) -> dict[str, Any]:
    """{name, id?, description?, select?}: a new, empty build store (made active only with select: true)."""
    body = await _json_body(request)
    args = ["create", _store_profile_name(body.get("name") or body.get("id"))]
    if body.get("id"):
        args += ["--id", _store_profile_name(body.get("id"))]
    if isinstance(body.get("description"), str) and body["description"].strip():
        args += ["--description", body["description"].strip()[:300]]
    if body.get("select") is True:
        args.append("--select")
    res = _store_profiles(*args, "--by", brett_click(request) or "console")
    _store_profile_changed()
    return res


@router.get("/store-profiles/active")
def store_profiles_active() -> dict[str, Any]:
    """The active build store profile with its counts."""
    return _store_profiles("active")


@router.post("/store-profiles/active")
async def store_profiles_switch(request: Request) -> dict[str, Any]:
    """{profile}: make that build store (id or name) the active one. Every builds and plans read follows at once."""
    body = await _json_body(request)
    res = _store_profiles("switch", _store_profile_name(body.get("profile") or body.get("id") or body.get("name")), "--by", brett_click(request) or "console")
    _store_profile_changed()
    return res


def table_probe(listing: dict[str, Any] | None = None) -> dict[str, Any]:
    """The one table's mode (build-item@1): green once it is the store, amber while the older stores still are."""
    res = listing if listing is not None else _node_json(["node", str(PROFILES_CLI), "store", "list", "--json"], 60)
    if not res.get("ok"):
        return {"status": "unknown", "summary": f"Couldn't read the build store profiles: {str(res.get('error') or '')[:160]}", "unreachable": True}
    mode = str(res.get("mode") or "local")
    active = next((p for p in res.get("profiles") or [] if p.get("active")), {})
    held = f"{active.get('plans', 0)} plan(s) and {active.get('builds', 0)} build(s) in the build store \"{res.get('active', '')}\""
    if mode == "cutover":
        return {"status": "ok", "summary": f"Plans and builds are one table: {held}.", "details": []}
    if mode == "shadow":
        return {"status": "warn", "summary": f"The one table holds a copy ({held}) but is not the store yet: it is waiting for the cutover.", "details": TABLE_CUT_STEPS}
    if mode == "rollback":
        return {"status": "warn", "summary": "The one table is rolling back to the older builds store: builds and plans cannot be changed until it finishes.", "details": TABLE_CUT_STEPS[-1:]}
    return {"status": "ok", "summary": "Builds and plans are in the older stores; the one table is not in use.", "details": []}


def _store_profile_changed() -> None:
    """Another store is active (or exists): every cached read of the builds is of the old one."""
    for key in (STATE_KEY, PRIORITY_KEY):
        readcache.invalidate(key)


class ConsoleFocus:
    """console-focus@1 (console-commands-reliable, Nov 11 2026): Console commands asks which screen lists an item a
    Claude session names. `build:<id>` (explicit) or a bare build id → the orchestrator, focused on that build (the
    console runs build-orchestrator.focus: its tab opens, the row scrolls into view, expands and stays highlighted)."""

    SCREEN = "build-orchestrator"
    ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,120}$")

    REMOTE_TTL_S = 30.0
    KNOWN_MAX = 500

    def __init__(self) -> None:
        self._known: dict[str, tuple[float, bool]] = {}  # id → (when asked, is a build)

    def has(self, build_id: str) -> bool:
        """Is this id a build? One row asked of the builds store (paging.store_build: never the whole set, never a
        status file), remembered for REMOTE_TTL_S seconds. A store that can't be read answers no."""
        hit = self._known.get(build_id)
        if hit and time.monotonic() - hit[0] < self.REMOTE_TTL_S:
            return hit[1]
        try:
            found = paging.store_build(build_id) is not None
        except Exception:  # noqa: BLE001 - no store, no build: the command falls through to the other screens
            return False
        if len(self._known) >= self.KNOWN_MAX:
            self._known.clear()
        self._known[build_id] = (time.monotonic(), found)
        return found

    def resolve(self, path: str) -> dict[str, Any] | None:
        p = str(path or "").strip()
        low = p.lower()
        for prefix in ("build:", "builds:"):
            if low.startswith(prefix) and p[len(prefix):].strip():
                return {"screen": self.SCREEN, "focus": p[len(prefix):].strip(), "explicit": True}
        if self.ID_RE.match(low) and self.has(low):
            return {"screen": self.SCREEN, "focus": low, "explicit": False}
        return None


plugin_services.provide("console-focus@1", ConsoleFocus(), Path(__file__).resolve().parents[1].name)
