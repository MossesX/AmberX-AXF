"""AXF MCP server — the Dev Console's API as Model Context Protocol tools, so Claude (Claude Code, Claude Desktop,
claude.ai connectors) can read and drive the framework's plan, build queue, libraries and projects.

Two ways to run it:

  remote   mounted by the console API at  https://console.amberxai.com/mcp  (streamable HTTP, Bearer AXF_TOKEN)
           claude mcp add --transport http axf https://console.amberxai.com/mcp --header "Authorization: Bearer $AXF_TOKEN"
  local    stdio against a local clone (no server needed); the repo's .mcp.json registers it for Claude Code
           python3 apps/console-web/server/mcp_server.py

Both call the same build engine (framework/cli/engine-rpc.mjs) the console uses, so a change made through MCP shows
up in the console (and in its output terminal) and the other way round.

Deliberately not exposed: shell or command execution, file reads/writes outside the engine's own operations, server
start/stop, secrets. Every write goes through an engine op that validates its input and stays inside the repo.
"""
from __future__ import annotations

import json
import base64
import re
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable, Literal

import anyio
import contextvars
import time
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.shared.exceptions import MCPError
from mcp.types import INVALID_PARAMS, CallToolResult, ImageContent, ListToolsResult, TextContent, ToolAnnotations

Call = Callable[..., dict[str, Any]]

STATUSES = ("built", "partial", "in-progress", "placeholder", "planned", "blocked", "dropped")
MODELS = {"fable": "Fable 5.1 (claude-fable-5-1)", "opus": "Opus 5.5 (claude-opus-5-5)", "sonnet": "Sonnet 5.5 (claude-sonnet-5-5)"}
EDITABLE = {"title", "summary", "area", "group", "priority", "wave", "effort", "dependsOn", "capabilities", "acceptance", "warnings",
            "recommendations", "notes", "tags", "links", "modules", "files", "model", "modelReason", "status"}
READ = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)

INSTRUCTIONS = """AmberX AXF framework — plan, build queue, libraries and projects.
Every Claude session calls `claude_session_start` first (when the Claude sessions plugin is on) and works as the crew agent
it answers; `claude_session_agent` says when Brett picks another, `claude_session_book` books the work on that agent's card.
At session start and before acting, read Claude settings (`claude_settings_get`) and follow them.
Start with `overview`, then `build_next` to see what to build next and which model should build it.
Before starting any build, check `pending_list`: builds parked until their model (usually Fable) is available.
Builds over 30 minutes are split into steps of 30 minutes or less: `pending_steps` / `build_queue` list them, and you tick
one off with `pending_change(action="step", …)` or `build_steps(index=…, done=True)` as you finish it.
Model policy (framework/core/model-policy.mjs): Opus or Fable only, never Sonnet or Haiku. Fable 5.1 for foundation
work (kernel internals, porting, cross-port contracts, schemas, heavy refactors); Opus 5.5 for everything else.
Model switches: a downgrade (Fable → Opus) is fine. An UPGRADE (Opus → Fable) waits for Brett only while his Claude
setting "Fable upgrades need my approval" is on (`node framework/cli/upgrade-policy.mjs`; off by default since Nov 4
2026: a step that needs Fable is set to Fable and runs). While it is on: stop at it and ask (orchestrator.mjs
request-upgrade); never approve one yourself.
When you finish building a step, call `build_step` with action "complete": the epic and its linked features are
marked built in the feature tracker, and steps that depended on it are re-checked for rework.
After reordering with `build_reorder`, call `build_reprocess` (apply=false to preview, then apply=true).
Chat and voice sessions (claude.ai, Amber): whenever you act, post one short line of what you are saying or doing with
`console_session_note` (same `session` name every time, your claude.ai link as `url` when you know it). Brett watches it
live in the Terminal's sessions nav and jumps in from there.

Follow Amber: check `console_follow`; while it is on, call `console_show` every time you mention something in Brett's
console (a screen, settings tab, dialog, build, plugin, UI Review item), and his approvals pop up in the console."""


def _compact(f: dict[str, Any]) -> dict[str, Any]:
    keys = ("id", "title", "kind", "status", "area", "priority", "wave", "effort", "model", "epic", "parent")
    return {k: f[k] for k in keys if f.get(k) not in (None, "")}


def _minutes(text: Any) -> int:
    """Minutes in an estimate string ("45 min", "2 h", "1.5 d"); 0 when it isn't one (mirrors pending-core estimateMinutes)."""
    m = re.match(r"^\s*~?\s*(\d+(?:[.,]\d+)?)\s*(min|mins|minute|minutes|m|h|hr|hrs|hour|hours|d|day|days)\b", str(text or ""), re.I)
    if not m:
        return 0
    n = float(m.group(1).replace(",", "."))
    u = m.group(2).lower()
    return round(n * (480 if u.startswith("d") else 60 if u.startswith("h") else 1))


_PRICING_FILE = Path(os.environ.get("AXF_ROOT", Path(__file__).resolve().parent.parent.parent.parent)) / "framework" / "schemas" / "model-pricing.json"


def _minute_usd(model: Any) -> float | None:
    """USD of one working minute on a model: the per-minute heuristic in model-pricing.json priced with the model's
    token prices (mirrors pending-core minuteCostUsd). Estimates are shown in dollars, never tokens (Oct 23 2026)."""
    try:
        doc = json.loads(_PRICING_FILE.read_text())
    except (OSError, ValueError):
        return None
    key = next((k for k in ("fable", "opus", "sonnet", "haiku") if k in str(model or "").lower()), "")
    p = (doc.get("models") or {}).get(key)
    if not p or p.get("input") is None or p.get("output") is None:
        return None
    t = (doc.get("heuristic") or {}).get("tokensPerMinute") or {"input": 5000, "output": 3000, "cacheRead": 300000, "cacheWrite": 0}
    return (t.get("input", 0) * p["input"] + t.get("output", 0) * p["output"]
            + t.get("cacheRead", 0) * p.get("cacheRead", p["input"]) + t.get("cacheWrite", 0) * p.get("cacheWrite", p["input"])) / 1e6


def _usd(model: Any, minutes: Any) -> float | None:
    m = _minute_usd(model)
    return None if m is None or not isinstance(minutes, (int, float)) or minutes < 0 else round(m * minutes, 2)


def _step(s: dict[str, Any], features: bool = True, steps: bool = True) -> dict[str, Any]:
    out = {k: s.get(k) for k in ("position", "id", "title", "state", "status", "model", "modelLabel", "modelReason", "ready", "progress", "violations", "rework", "completedAt",
                                 "estimate", "stepsDone", "minutesLeft", "needsSplit")}
    out["costLeftUsd"] = _usd(s.get("model"), s.get("minutesLeft"))
    out["deps"] = [f"{d['id']} ({d['status']})" for d in s.get("deps", [])]
    if features:
        out["features"] = [f"{f['id']} [{f['status']}, {f.get('model', 'opus')}] {f['title']}" for f in s.get("features", [])]
    small = s.get("steps") or []
    if steps and small:
        # the small steps (≤ 30 min each) a big step is worked on in — tick them off with build_steps(index=…, done=True)
        out["steps"] = [{"index": i, "text": x.get("text"), "estimate": x.get("estimate"), "done": bool(x.get("done")), "doneAt": x.get("doneAt")} for i, x in enumerate(small)]
    elif steps:
        out["steps"] = len(small)
    if s.get("needsSplit") and s.get("splitReasons"):
        out["splitReasons"] = s["splitReasons"]
    return out


# ---------------------------------------------------------------------- pipeline status (small summary, builds store only)
#
# Build status has one home: the builds store (builds@1, rows on Postgres after the cut), read through data_store.py.
# Nothing here opens, writes or refreshes a status file, and no answer carries build bodies: every row is cut down to a
# few fields, the row count is capped and so is the size of the whole answer.

PIPELINE_STATUS_SCHEMA = "pipeline-status-summary@1"
PIPELINE_STATUS_PATH = "/api/pipeline-status"
PIPELINE_ROWS_DEFAULT = 20
PIPELINE_ROWS_MAX = 50          # hard cap on rows per answer, whatever `limit` asks for
PIPELINE_QUEUE_HEAD = 5         # builds shown from the head of the queue
PIPELINE_ACTIVE_MAX = 10        # other active builds listed beside the first
PIPELINE_BYTES_MAX = 32_000     # hard cap on the answer as JSON; rows are dropped from the end to fit
# pipeline-2@1 (framework/core/pipeline-status.mjs): ACTIVE is pulling-main … merging-main, WAITING is split; the
# statuses of builds from before pipeline 2.0 that mean the same are listed with them.
PIPELINE_ACTIVE = ("pulling-main", "assigning-models", "ready", "sending", "building", "build-complete", "merging-pr", "pr-pulling-main",
                   "running-ci", "merging-main", "running", "landing", "fixing")
PIPELINE_QUEUED = ("split", "queued")


def _text(v: Any, n: int) -> str:
    s = v if isinstance(v, str) else "" if v is None else str(v)
    return s if len(s) <= n else s[: n - 1] + "…"


def _in_project(b: dict[str, Any], project: str) -> bool:
    profiles = b.get("profiles")
    return b.get("project") == project or b.get("profile") == project or (isinstance(profiles, list) and project in profiles)


def _status_set(status: Any) -> list[str]:
    vals = status.split(",") if isinstance(status, str) else list(status or [])
    return sorted({str(v).strip() for v in vals if str(v).strip()})


def _builds_page(status: Any = None, project: str = "", limit: int = 0, offset: int = 0) -> dict[str, Any]:
    """One page of the builds store, newest status change first: { ok, rev, total, counts, items }. `counts` is builds
    per status for the project filter alone. data_store.builds_page (builds-page@1) answers when the data layer has
    it; otherwise the same page is cut from the store as data_store reads it (builds_store: the axf-data tables after
    the cut). Raises data_store.DataStoreError when axf-data can't be reached."""
    here = str(Path(__file__).resolve().parent)
    if here not in sys.path:
        sys.path.insert(0, here)
    import data_store
    want = _status_set(status)
    if callable(getattr(data_store, "builds_page", None)):
        return data_store.builds_page(status=want or None, project=project or None, limit=limit, offset=offset)
    import builds_store
    doc = builds_store.read()
    rows = [b for b in ((doc or {}).get("builds") or []) if isinstance(b, dict) and not b.get("deleted")]
    if project:
        rows = [b for b in rows if _in_project(b, project)]
    counts: dict[str, int] = {}
    for b in rows:
        st = str(b.get("status") or "")
        counts[st] = counts.get(st, 0) + 1
    if want:
        rows = [b for b in rows if str(b.get("status") or "") in want]
    rows.sort(key=lambda b: str(b.get("statusAt") or b.get("updatedAt") or b.get("createdAt") or ""), reverse=True)
    return {"ok": doc is not None, "rev": int(doc.get("rev") or 0) if doc is not None else -1, "total": len(rows),
            "counts": dict(sorted(counts.items())), "items": rows[offset:offset + limit]}


def _build_line(b: dict[str, Any]) -> dict[str, Any]:
    """A build as one small row: who it is, where it stands, how far its steps are. Never its detail, notes or logs."""
    steps = [x for x in (b.get("steps") or []) if isinstance(x, dict)]
    done = sum(1 for x in steps if x.get("done") is True or x.get("status") in ("completed", "in-pr"))
    cur = next((x for x in steps if x.get("status") in ("sending", "building", "failed")), None) \
        or next((x for x in steps if not (x.get("done") is True or x.get("status") in ("completed", "in-pr"))), None)
    profiles = b.get("profiles") if isinstance(b.get("profiles"), list) else []
    row: dict[str, Any] = {"id": _text(b.get("id"), 80), "title": _text(b.get("title"), 120), "status": _text(b.get("status"), 40),
                           "statusAt": _text(b.get("statusAt") or b.get("updatedAt"), 30), "steps": {"total": len(steps), "done": done}}
    for key, val in (("number", b.get("number")), ("project", b.get("project") or b.get("profile") or (profiles[0] if profiles else "")),
                     ("pr", b.get("pr")), ("branch", b.get("branch")), ("attempt", b.get("attempt") if b.get("attempt") not in (None, 1) else None)):
        if val not in (None, ""):
            row[key] = val if isinstance(val, (int, float)) and not isinstance(val, bool) else _text(val, 120)
    if b.get("emergency"):
        row["emergency"] = True
    if cur is not None:
        row["step"] = {k: _text(v, 60) for k, v in (("id", cur.get("id")), ("status", cur.get("status")), ("model", cur.get("model")),
                                                     ("account", cur.get("account"))) if v not in (None, "")}
    return row


def _queue_place(b: dict[str, Any], project: str) -> tuple[int, float, str]:
    """Queue order: emergency builds first, then the build's place in its project's order, then the oldest wait."""
    order = b.get("order") if isinstance(b.get("order"), dict) else {}
    place = order.get(project) if project else order.get("all", next(iter(order.values()), None))
    place = place if isinstance(place, (int, float)) and not isinstance(place, bool) else float("inf")
    return (0 if b.get("emergency") else 1, place, str(b.get("statusAt") or b.get("createdAt") or ""))


def pipeline_status_summary(status: str = "", project: str = "", limit: int = PIPELINE_ROWS_DEFAULT, offset: int = 0) -> dict[str, Any]:
    """pipeline-status-summary@1: the pipeline in one small answer, read from the builds store (Postgres after the cut).

    counts per status, the active build (and how many are active), the head of the queue, and, when `status` (one
    status or a comma list) or `project` is given, one page of matching builds as small rows: at most `limit` (capped
    at PIPELINE_ROWS_MAX) from `offset`, with `next` the offset of the page after. The whole answer stays under
    PIPELINE_BYTES_MAX: rows are dropped from the end (`truncated`) and `next` points at the first one left out.
    Raises data_store.DataStoreError when the store can't be reached."""
    project = _text(str(project or "").strip(), 80)
    want = _status_set(status)[:20]
    try:
        limit = max(0, min(int(limit), PIPELINE_ROWS_MAX))
        offset = max(0, int(offset))
    except (TypeError, ValueError):
        limit, offset = PIPELINE_ROWS_DEFAULT, 0
    act = _builds_page(PIPELINE_ACTIVE, project, PIPELINE_ACTIVE_MAX + 1)
    que = _builds_page(PIPELINE_QUEUED, project, 200)
    counts = {_text(k, 40): v for k, v in (act.get("counts") or {}).items()}
    active = [_build_line(b) for b in act.get("items") or []]
    queued = sorted(que.get("items") or [], key=lambda b: _queue_place(b, project))
    out: dict[str, Any] = {
        "$axf": PIPELINE_STATUS_SCHEMA, "ok": bool(act.get("ok", True)), "rev": act.get("rev", -1), "project": project or None,
        "total": sum(counts.values()), "counts": counts,
        "active": active[0] if active else None, "activeCount": int(act.get("total") or 0), "alsoActive": active[1:PIPELINE_ACTIVE_MAX],
        "queue": {"total": int(que.get("total") or 0), "head": [_build_line(b) for b in queued[:PIPELINE_QUEUE_HEAD]]},
    }
    if want or project:
        page = _builds_page(want, project, limit, offset)
        rows = [_build_line(b) for b in page.get("items") or []]
        total = int(page.get("total") or 0)
        out |= {"status": want or None, "limit": limit, "offset": offset, "matched": total, "rows": rows,
                "next": offset + len(rows) if rows and offset + len(rows) < total else None}
    # the hard size cap: rows first, then the other active builds, then the queue head
    size = lambda: len(json.dumps(out, ensure_ascii=False).encode("utf-8"))  # noqa: E731
    for key, holder in (("rows", out), ("alsoActive", out), ("head", out["queue"])):
        while holder.get(key) and size() > PIPELINE_BYTES_MAX:
            holder[key].pop()
            out["truncated"] = True
            if key == "rows":
                out["next"] = offset + len(holder[key])
    return out


def pipeline_status_route(token: Callable[[], str] | None = None) -> Any:
    """The REST twin of the pipeline_status tool: GET /api/pipeline-status?status=&project=&limit=&offset= → the same
    small summary. `token()` is the console token (empty = open); a request without it as Bearer is answered 401."""
    from starlette.responses import JSONResponse
    from starlette.routing import Route

    async def endpoint(request: Any) -> Any:
        tok = token() if token else ""
        if tok and request.headers.get("authorization", "") != f"Bearer {tok}":
            return JSONResponse({"error": "unauthorized"}, status_code=401, headers={"www-authenticate": "Bearer"})
        q = request.query_params
        try:
            limit, offset = int(q.get("limit") or PIPELINE_ROWS_DEFAULT), int(q.get("offset") or 0)
        except ValueError:
            return JSONResponse({"error": "limit and offset are whole numbers"}, status_code=400)
        try:
            return JSONResponse(await anyio.to_thread.run_sync(lambda: pipeline_status_summary(q.get("status") or "", q.get("project") or "", limit, offset)))
        except Exception as e:  # noqa: BLE001 — the store can't be read: say so, never fall back to a file
            return JSONResponse({"error": f"the builds store can't be read ({_text(str(e), 200)})"}, status_code=503)

    return Route(PIPELINE_STATUS_PATH, endpoint=endpoint, methods=["GET"], name="pipeline_status")


# Who is calling /mcp right now (the console's endpoint sets it from the request's X-Axhub-Session / client headers), so
# each tool call lands in that session's mirror feed in the Terminal's sessions nav.
CALLER: contextvars.ContextVar[str] = contextvars.ContextVar("axf_mcp_caller", default="")


# ---------------------------------------------------------------------- tools/list pages, old tool names

TOOLS_PAGE = 500  # tools per tools/list page (AXF_MCP_TOOLS_PAGE); the rest follow under nextCursor


def tools_page_size() -> int:
    try:
        return max(1, min(int(os.environ.get("AXF_MCP_TOOLS_PAGE") or TOOLS_PAGE), 5000))
    except ValueError:
        return TOOLS_PAGE


def _cursor(offset: int, after: str) -> str:
    return base64.urlsafe_b64encode(json.dumps({"o": offset, "n": after}, separators=(",", ":")).encode()).decode().rstrip("=")


def page_tools(tools: list[Any], cursor: str | None, size: int | None = None) -> tuple[list[Any], str | None]:
    """One tools/list page: (the tools, the cursor of the next page or None on the last).

    The cursor names the last tool the caller has and how many came before it. The next page starts after that tool
    where it is now, so tools added or removed between two calls (plugins come and go) neither repeat nor skip the
    ones that stayed; when that tool is gone the count is used. A cursor this server did not make is invalid params."""
    size = size or tools_page_size()
    start = 0
    if cursor:
        try:
            c = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
            offset, after = int(c["o"]), str(c["n"])
        except (ValueError, KeyError, TypeError):
            raise MCPError(code=INVALID_PARAMS, message="tools/list: the cursor is not one this server gave") from None
        at = next((i for i, t in enumerate(tools) if t.name == after), None)
        start = at + 1 if at is not None else max(0, min(offset, len(tools)))
    page = tools[start:start + size]
    more = start + size < len(tools)
    return page, (_cursor(start + len(page), page[-1].name) if more and page else None)


def tool_alias(name: str) -> str | None:
    """The plugin_read path of a tool name that is no longer listed (<plugin>_info, _data, _data_file), or None. The
    names come from the plugin-commands@1 provider; with none (stdio against a clone, the plugin off) there are none."""
    try:
        import plugin_services  # the console's registry (absent in stdio mode)
    except ImportError:
        return None
    lookup = getattr(plugin_services.get("plugin-commands@1"), "tool_alias", None)
    try:
        return (lookup(name) or None) if callable(lookup) else None
    except Exception:  # noqa: BLE001 — a failing lookup is an unknown tool, never a crash
        return None


class ConsoleMCPServer(MCPServer):
    """The console's MCP server: tools/list in cursor pages, and the plugin reads that left the list still callable."""

    async def _handle_list_tools(self, ctx: Any, params: Any) -> ListToolsResult:
        page, nxt = page_tools(await self.list_tools(), getattr(params, "cursor", None))
        return ListToolsResult(tools=page, next_cursor=nxt)

    async def call_tool(self, name: str, arguments: dict[str, Any], context: Any = None) -> Any:
        if self._tool_manager.get_tool(name) is None:
            path = tool_alias(name)
            if path:  # one alias path: the old name runs plugin_read on what it always read
                name, arguments = "plugin_read", {"path": path, "input": (arguments or {}).get("input") or {}}
        return await super().call_tool(name, arguments, context)


def build_server(call: Call, *, terminal: Callable[[int], list[dict[str, Any]]] | None = None, control: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
                 console: Callable[[dict[str, Any]], dict[str, Any]] | None = None, notes: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
                 on_call: Callable[[str, str, dict[str, Any], bool, str, int], None] | None = None,
                 console_control: Callable[[dict[str, Any]], dict[str, Any]] | None = None) -> MCPServer:
    """Create the MCP server. `call(op, **args)` runs one engine op and returns its result dict; `control(command)` runs
    one control@1 command (framework/spec/CONTROL.md) and returns its answer (None = no control tools); `console(command)`
    runs one command of the console domain in the caller's open console (None = no console_* tools); `notes(line)` posts
    a line into a session's mirror feed (None = no console_session_note); `on_call(caller, tool, args, ok, error, ms)`
    is told about every tool call (the sessions nav's feed; never fails a call)."""
    mcp = ConsoleMCPServer(name="amberx-axf", title="GizmoX AI Studio", version="0.2.0", instructions=INSTRUCTIONS,
                    website_url="https://console.amberxai.com")
    if on_call is not None:
        _watch_calls(mcp, on_call)

    async def run(op: str, **args: Any) -> dict[str, Any]:
        r = await anyio.to_thread.run_sync(lambda: call(op, **args))
        if not r.get("ok", True):
            raise ToolError(r.get("error") or f"{op} failed")
        r.pop("ok", None)
        return r

    async def features() -> list[dict[str, Any]]:
        return (await run("plan")).get("features", [])

    async def feature(fid: str) -> dict[str, Any]:
        f = next((x for x in await features() if x["id"] == fid), None)
        if not f:
            raise ToolError(f'No feature "{fid}" in the plan. Use plan_search to find ids.')
        return f

    # ------------------------------------------------------------------ overview + plan (feature tracker)

    @mcp.tool(annotations=READ)
    async def overview() -> dict[str, Any]:
        """Framework status at a glance: plan counts by status, build queue progress, next step, rework, models, and every
        build in the builds store (all profiles: counts by status and profile, the running ones)."""
        fs = await features()
        qr = await run("build-queue")
        q = qr["view"]
        b = qr.get("builds") or {}
        by = lambda key, items: {k: sum(1 for x in items if x.get(key) == k) for k in sorted({str(x.get(key)) for x in items})}  # noqa: E731
        nxt = next((s for s in q["steps"] if s["id"] == q["next"]), None)
        return {
            "plan": {"features": len(fs), "byStatus": by("status", fs), "byModel": by("model", fs), "epics": by("status", [f for f in fs if f["kind"] == "epic"])},
            "buildQueue": {"steps": len(q["steps"]), "byState": q["counts"], "remainingByModel": q["byModel"], "violations": q["violations"], "rework": q["rework"], "needsReprocess": q["dirty"] or q["violations"] > 0},
            "next": _step(nxt) if nxt else None,
            "models": MODELS,
            "builds": {"profile": b.get("profile"), "total": b.get("total", 0), "byStatus": b.get("byStatus", {}), "activeInProfile": b.get("activeCount", 0),
                       "byProfile": b.get("byProfile", {}), "running": b.get("running", [])},
        }

    @mcp.tool(annotations=READ)
    async def pipeline_status(status: str = "", project: str = "", limit: int = PIPELINE_ROWS_DEFAULT, offset: int = 0) -> dict[str, Any]:
        """The build pipeline in one small answer, read from the builds store: builds per status, the active build (and how
        many are active), the head of the queue. Give `status` (one status or a comma list, e.g. "failed" or
        "split,pending") and / or `project` to also get matching builds as small rows, `limit` at a time (50 at most)
        from `offset`; `next` is the offset of the page after. Never a build's full record: the answer is capped in rows
        and in size (`truncated` when rows were dropped to fit)."""
        try:
            return await anyio.to_thread.run_sync(lambda: pipeline_status_summary(status, project, limit, offset))
        except Exception as e:  # noqa: BLE001 — the store can't be read: say so, never fall back to a file
            raise ToolError(f"The builds store can't be read ({_text(str(e), 200)})") from e

    # the same summary over REST, on the MCP HTTP app (the console API mounts pipeline_status_route beside /mcp)
    _rest = pipeline_status_route(lambda: os.environ.get("AXF_TOKEN", ""))
    mcp.custom_route(PIPELINE_STATUS_PATH, methods=["GET"], name="pipeline_status")(_rest.endpoint)

    @mcp.tool(annotations=READ)
    async def plan_search(query: str = "", status: str = "", area: str = "", kind: Literal["", "epic", "feature", "task"] = "",
                          model: Literal["", "fable", "opus", "sonnet"] = "", limit: int = 50) -> dict[str, Any]:
        """Search the feature tracker (448+ features). Filters combine; query matches id, title and summary."""
        q = query.lower().strip()
        hits = [f for f in await features()
                if (not q or q in f["id"].lower() or q in f["title"].lower() or q in (f.get("summary") or "").lower())
                and (not status or f["status"] == status) and (not area or area.lower() in (f.get("area") or "").lower())
                and (not kind or f["kind"] == kind) and (not model or f.get("model") == model)]
        return {"total": len(hits), "features": [_compact(f) for f in hits[: max(1, min(limit, 300))]]}

    @mcp.tool(annotations=READ)
    async def plan_feature(id: str) -> dict[str, Any]:
        """Everything about one feature: summary, ports, capabilities, dependencies, acceptance, warnings, model, history."""
        f = await feature(id)
        fs = await features()
        f = {k: v for k, v in f.items() if k not in ("screenshots",)} | {"screenshots": len(f.get("screenshots", []))}
        f["neededBy"] = [x["id"] for x in fs if id in x.get("dependsOn", [])]
        f["children"] = [x["id"] for x in fs if x.get("epic") == id or x.get("parent") == id]
        f["history"] = f.get("history", [])[-10:]
        return f

    @mcp.tool(annotations=WRITE)
    async def plan_set_status(id: str, status: Literal["built", "partial", "in-progress", "placeholder", "planned", "blocked", "dropped"], note: str = "") -> dict[str, Any]:
        """Set a feature's status in the feature tracker. The build queue syncs automatically
        (all features of a step built → step complete)."""
        f = await feature(id)
        r = await run("plan-upsert", feature={**f, "status": status}, note=note or f"Status → {status} (MCP)")
        return {"feature": _compact(r["feature"]), "log": r.get("log", [])}

    @mcp.tool(annotations=WRITE)
    async def plan_update(id: str, changes: dict[str, Any], note: str = "") -> dict[str, Any]:
        """Edit fields of a feature. Allowed keys: title, summary, area, group, priority (P0–P3), wave (1–3), effort (S/M/L/XL),
        dependsOn (ids), capabilities, acceptance ([{text, done}]), warnings ([{level, text}]), recommendations, notes, tags,
        links ([{label, url}]), modules, files, model (fable|opus|sonnet), modelReason, status."""
        bad = sorted(set(changes) - EDITABLE)
        if bad:
            raise ToolError(f"Not editable here: {', '.join(bad)}. Allowed: {', '.join(sorted(EDITABLE))}")
        if "status" in changes and changes["status"] not in STATUSES:
            raise ToolError(f"status must be one of {', '.join(STATUSES)}")
        if "model" in changes and changes["model"] not in MODELS:
            raise ToolError("model must be fable, opus or sonnet (only the top three models are used)")
        f = await feature(id)
        r = await run("plan-upsert", feature={**f, **changes}, note=note or f"Edited via MCP ({', '.join(changes)})")
        return {"feature": _compact(r["feature"]), "log": r.get("log", [])}

    @mcp.tool(annotations=WRITE)
    async def plan_add(id: str, title: str, area: str, summary: str = "", kind: Literal["epic", "feature", "task"] = "feature",
                       priority: Literal["P0", "P1", "P2", "P3"] = "P2", wave: int = 2, effort: str = "", depends_on: list[str] | None = None,
                       epic: str = "", model: Literal["", "fable", "opus", "sonnet"] = "") -> dict[str, Any]:
        """Add a new feature (or epic) to the plan. Leave model empty to get the suggested one. A new epic joins the build
        queue after its dependencies; call build_reprocess afterwards."""
        if any(f["id"] == id for f in await features()):
            raise ToolError(f'"{id}" already exists; use plan_update')
        f: dict[str, Any] = {"id": id, "title": title, "area": area, "kind": kind, "status": "planned", "priority": priority, "wave": wave, "effort": effort,
                             "summary": summary, "ports": {}, "capabilities": [], "dependsOn": depends_on or [], "catalog": [], "modules": [], "files": [],
                             "acceptance": [], "warnings": [], "recommendations": [], "previews": [], "screenshots": [], "links": [], "tags": [], "notes": "",
                             "source": "user", "history": []}
        if epic:
            f["epic"] = epic
        if model:
            f |= {"model": model, "modelReason": "Picked when added via MCP"}
        r = await run("plan-upsert", feature=f, note="Added via MCP")
        return {"feature": _compact(r["feature"])}

    # ------------------------------------------------------------------ build queue (build manager)

    @mcp.tool(annotations=READ)
    async def build_queue(include_done: bool = False) -> dict[str, Any]:
        """The build queue in build order: each step's state, suggested model (and why), dependencies, linked features,
        violations (runs before an unfinished dependency) and rework flags."""
        qr = await run("build-queue")
        v, b = qr["view"], qr.get("builds") or {}
        steps = [s for s in v["steps"] if include_done or s["state"] not in ("done",)]
        return {"next": v["next"], "counts": v["counts"], "remainingByModel": v["byModel"], "minutesLeftByModel": v.get("minutesLeftByModel", {}),
                "costLeftByModelUsd": {m: _usd(m, n) for m, n in v.get("minutesLeftByModel", {}).items()},
                "unsplit": v.get("unsplit", []), "needsReprocess": v["dirty"] or v["violations"] > 0,
                "steps": [_step(s, features=False, steps=False) | {"features": len(s["features"]), "steps": len(s.get("steps") or [])} for s in steps],
                # the active profile's orchestrator builds with work left (a profile without plan epics has no queue steps)
                "builds": {"profile": b.get("profile"), "total": b.get("total", 0), "active": b.get("active", []), "running": b.get("running", [])}}

    @mcp.tool(annotations=READ)
    async def build_next() -> dict[str, Any]:
        """The next step to build: the first queued step whose dependencies are all built, with the model to use,
        its linked features, acceptance criteria and dependencies. Also lists steps flagged for rework."""
        v = (await run("build-queue"))["view"]
        s = next((x for x in v["steps"] if x["id"] == v["next"]), None)
        fs = {f["id"]: f for f in await features()}
        out: dict[str, Any] = {"next": None}
        if s:
            e = fs.get(s["id"], {})
            out["next"] = _step(s) | {"summary": e.get("summary"), "acceptance": e.get("acceptance", []), "files": e.get("files", []), "modules": e.get("modules", []),
                                      "recommendations": e.get("recommendations", []), "warnings": e.get("warnings", []), "useModel": MODELS.get(s["model"], s["model"])}
        out["rework"] = [_step(x, features=False) for x in v["steps"] if x.get("rework")]
        if v["dirty"] or v["violations"]:
            out["warning"] = "The queue order changed or breaks a dependency — run build_reprocess before building."
        return out

    @mcp.tool(annotations=WRITE)
    async def build_reorder(order: list[str]) -> dict[str, Any]:
        """Set the order of the remaining steps (ids from build_queue). Built steps keep their place. Marks the queue for
        reprocessing; steps placed before an unfinished dependency are reported as violations."""
        v = (await run("build-reorder", order=order, by="mcp"))["view"]
        return {"violations": [{"id": s["id"], "violations": s["violations"]} for s in v["steps"] if s["violations"]], "needsReprocess": True}

    @mcp.tool(annotations=WRITE)
    async def build_move(id: str, position: int) -> dict[str, Any]:
        """Move one step to a 1-based position in the queue (like drag and drop in the console)."""
        order = (await run("build-queue"))["view"]["order"]
        if id not in order:
            raise ToolError(f'No build step "{id}"')
        order.remove(id)
        order.insert(max(0, min(position - 1, len(order))), id)
        return await build_reorder(order)

    @mcp.tool(annotations=WRITE)
    async def build_reprocess(apply: bool = False) -> dict[str, Any]:
        """Re-sort the remaining steps so every step comes after its dependencies (your order wins where it can) and flag
        built steps that need rework. apply=false previews the moves; apply=true saves them."""
        r = await run("build-reprocess", apply=apply, by="mcp")
        p = r["proposal"]
        return {"applied": apply, "moves": p["moves"], "rework": p["rework"], "cycles": p["cycles"], "changed": p["changed"]}

    @mcp.tool(annotations=WRITE)
    async def build_step(id: str, action: Literal["start", "complete", "resolve-rework", "reopen", "status"],
                         status: Literal["", "built", "partial", "in-progress", "placeholder", "planned", "blocked", "dropped"] = "", note: str = "") -> dict[str, Any]:
        """Act on a build step. start → in-progress. complete → the epic and all its linked features are marked built in the
        feature tracker, and built steps that depend on it are flagged for rework. resolve-rework → clears the flag after
        refactoring (dependents get re-checked). reopen → back to planned (dependents flagged). status → set any status."""
        v = (await run("build-step", id=id, action=action, status=status or None, note=note or None, by="mcp"))["view"]
        s = next((x for x in v["steps"] if x["id"] == id), None)
        return {"step": _step(s) if s else None, "next": v["next"], "rework": [x["id"] for x in v["steps"] if x.get("rework")]}

    @mcp.tool(annotations=WRITE)
    async def build_steps(id: str, estimate: str | None = None, steps: list[dict[str, Any]] | None = None, add_text: str = "", add_estimate: str = "",
                          index: int | None = None, done: bool | None = None, text: str = "", step_estimate: str | None = None,
                          remove_index: int | None = None) -> dict[str, Any]:
        """Build-time estimate and small steps of one build-queue step (rule: a build over 30 minutes is split into steps of
        30 minutes or less, each with its own estimate). estimate sets the step's build time ("45 min", "2 h", "1.5 d"; "" clears).
        steps replaces the small-step list ([{text, estimate?, done?}]); add_text (+ add_estimate) appends one; index with
        done=true/false ticks one off (text / step_estimate reword or re-estimate it); remove_index drops one. Indexes are 0-based."""
        edit: dict[str, Any] = {"id": id, "by": "mcp"}
        if estimate is not None:
            edit["estimate"] = estimate
        if steps is not None:
            edit["steps"] = steps
        if add_text:
            edit["add"] = {"text": add_text, "estimate": add_estimate}
        if index is not None:
            edit["index"] = index
            if done is not None:
                edit["done"] = done
            if text:
                edit["text"] = text
            if step_estimate is not None:
                edit["stepEstimate"] = step_estimate
        if remove_index is not None:
            edit["removeIndex"] = remove_index
        v = (await run("build-steps", **edit))["view"]
        s = next((x for x in v["steps"] if x["id"] == id), None)
        return {"step": _step(s) if s else None, "unsplit": v.get("unsplit", [])}

    @mcp.tool(annotations=WRITE)
    async def build_sync() -> dict[str, Any]:
        """Sync the feature tracker and the build queue both ways (the console does this when it starts)."""
        r = await run("build-sync", by="mcp")
        return {"log": r.get("log", []), "counts": r["view"]["counts"], "next": r["view"]["next"]}

    # ------------------------------------------------------------------ build-id@1: one build ID, made on the VPS

    @mcp.tool(annotations=WRITE)
    async def build_id_create(title: str, body: str = "", by: str = "") -> dict[str, Any]:
        """Make a new plan in Plan Studio and its build ID (build-id@1). This is the ONLY way to get a build ID: it is
        made on the VPS by the one maker, and the plan and its build share it. Never invent an id or derive one from a
        title yourself: a build whose id was not made here is rejected at intake. `body` = what to build, in plain words."""
        import build_id as _build_id  # server/build_id.py: runs framework/cli/build-id.mjs
        try:
            r = await anyio.to_thread.run_sync(lambda: _build_id.create({"title": title, "body": body, "via": "mcp", "by": by or "claude"}))
        except (ValueError, RuntimeError) as e:
            raise ToolError(str(e)) from e
        return {"id": r["id"], "record": r.get("record"), **({"item": r["item"]} if r.get("item") else {})}

    @mcp.tool(annotations=READ)
    async def build_id_get(id: str) -> dict[str, Any]:
        """A build ID's state: whether Plan Studio made it (provenance: who, when, which surface), its build's status,
        whether it already landed, and what the intake gate says (ok, or rejected: missing-id, bad-format,
        not-from-plan-studio, repeat)."""
        import build_id as _build_id
        try:
            return await anyio.to_thread.run_sync(lambda: _build_id.state(id))
        except RuntimeError as e:
            raise ToolError(str(e)) from e

    # ------------------------------------------------------------------ catalog, libraries, templates, projects

    @mcp.tool(annotations=READ)
    async def pending_list(sort: Literal["status", "added", "built"] = "status", status: str = "") -> dict[str, Any]:
        """The pending build list: builds parked until their model (usually Fable) is available. Check it before
        starting any build. Each item shows when it was added and, once complete, when it was built."""
        r = await run("pending")
        order = {"pending": 0, "unsafe": 1, "broken": 2, "failed": 3, "complete": 4}
        items = [i for i in r.get("items", []) if not status or i.get("status") == status]
        items.sort(key=lambda i: i.get("createdAt", ""), reverse=True)  # newest first breaks every tie (stable sorts)
        if sort == "status":
            items.sort(key=lambda i: order.get(i.get("status"), 9))
        elif sort == "built":
            items.sort(key=lambda i: i.get("builtAt", ""), reverse=True)  # ISO dates sort as text; unbuilt ("") land last
        for i in items:  # time left and its estimated cost in dollars (steps added up when every step has an estimate)
            steps = i.get("subPrompts") or []
            mins = [_minutes(x.get("estimate")) for x in steps]
            total = sum(mins) if steps and all(mins) else _minutes(i.get("estimate"))
            left = sum(n for n, x in zip(mins, steps) if not x.get("done")) if steps and all(mins) else (0 if i.get("status") == "complete" else total)
            i["minutesTotal"], i["minutesLeft"] = total, left
            i["costUsd"], i["costLeftUsd"] = _usd(i.get("model"), total), _usd(i.get("model"), left)
        return {"artifact": r.get("artifact"), "count": len(items), "items": items}

    @mcp.tool(annotations=WRITE)
    async def pending_change(action: Literal["add", "update", "status", "note", "sub", "step", "remove"], id: str = "", title: str = "",
                             detail: str | None = None, model: Literal["", "Fable", "Opus", "Sonnet"] = "",
                             status: Literal["", "pending", "unsafe", "complete", "failed", "broken"] = "", text: str = "", plan_id: str = "",
                             estimate: str | None = None, sub_estimates: list[str] | None = None, index: int | None = None, done: bool | None = None,
                             said: str = "") -> dict[str, Any]:
        """Change the pending build list. add needs title (model defaults to Fable); status marks unsafe/complete/failed/broken (unsafe = parked, needs design or review before anyone builds it)
        (complete stamps the built date); note and sub (sub prompt) need text; remove deletes the item. estimate = build time ("45 min", "2 h", "1.5 d") on the item
        (add/update) or on a sub prompt (sub); sub_estimates (update) sets one per existing sub prompt in order ("" clears).
        Sub prompts are the item's steps (rule: a build over 30 minutes is split into steps of 30 minutes or less, each with its own estimate):
        step with index (0-based) ticks one off (done=true/false) and may reword it (text) or re-estimate it (estimate, "" clears).
        said (add): Brett's exact words that asked for this build, verbatim and unedited (build-origin@1); a paraphrase goes in detail, never here."""
        change: dict[str, Any] = {"action": action, "source": "mcp"}
        if sub_estimates is not None:
            change["subEstimates"] = [str(x) for x in sub_estimates]
        for k, v in (("id", id), ("title", title), ("model", model), ("status", status), ("text", text), ("planId", plan_id)):
            if v:
                change[k] = v
        if estimate is not None and (estimate or action == "step"):
            change["estimate"] = estimate
        if detail is not None:
            change["detail"] = detail
        if said.strip() and action == "add":
            change["said"] = said
        if index is not None:
            change["index"] = index
        if done is not None:
            change["done"] = done
        r = await run("pending-act", change=change)
        return {"item": r.get("item"), "log": r.get("log", [])}

    @mcp.tool(annotations=READ)
    async def pending_steps(id: str) -> dict[str, Any]:
        """One pending build with its steps (sub prompts) numbered for pending_change(action="step", index=…): each step's text,
        estimate and whether it's done, plus the time left. Use it to pick the next small step of a parked build."""
        r = await run("pending")
        it = next((i for i in r.get("items", []) if i.get("id") == id), None)
        if not it:
            raise ToolError(f'No pending build "{id}". Use pending_list to find ids.')
        steps = it.get("subPrompts") or []
        total = sum(_minutes(s.get("estimate")) for s in steps)
        left = sum(_minutes(s.get("estimate")) for s in steps if not s.get("done"))
        return {"id": it["id"], "title": it["title"], "model": it.get("model"), "status": it.get("status"), "estimate": it.get("estimate"),
                "stepsDone": sum(1 for s in steps if s.get("done")), "minutesTotal": total, "minutesLeft": left,
                "costUsd": _usd(it.get("model"), total), "costLeftUsd": _usd(it.get("model"), left),
                "next": next((i for i, s in enumerate(steps) if not s.get("done")), None),
                "steps": [{"index": i, "text": s.get("text"), "estimate": s.get("estimate"), "done": bool(s.get("done")), "doneAt": s.get("doneAt")} for i, s in enumerate(steps)]}

    # ------------------------------------------------------------------ Standards: project manifests

    @mcp.tool(annotations=WRITE)
    async def orchestrator_upgrade_approve(build: str, phase: int, request: str = "") -> dict[str, Any]:
        """Brett approves a model UPGRADE (e.g. Opus → Fable) on one phase of a Build orchestrator build. axHub runs this
        only after Brett approves it there (policy confirm, never veto); a session asks with
        `orchestrator.mjs request-upgrade <build> <phase>`, sends this call once through axHub with its reason, and stops.
        Never call it directly: a Claude session, headless build or agent calling it is refused and changes nothing.
        Downgrades need no approval."""
        if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,79}", build or "") or not (0 <= int(phase) < 200):
            raise ToolError("build is an orchestrator build id and phase its 0-based index")
        r = await anyio.to_thread.run_sync(lambda: upgrade_via_axhub(build, int(phase), request))
        if not r.get("ok"):
            raise ToolError(r.get("error") or "upgrade approval failed")
        return {"build": build, "phase": phase, "log": r.get("log", [])}

    @mcp.tool(annotations=READ)
    async def project_list() -> dict[str, Any]:
        """Every project in the repo with a manifest (project.manifest.json, project-manifest@1): its name (= its folder
        in the hub's /projects), repo, and whether it passes the Standards rules. No project is loaded or compiled
        without a valid manifest."""
        r = await run("projects")
        items = [{"dir": i["dir"], "name": (i.get("manifest") or {}).get("name"), "displayName": (i.get("manifest") or {}).get("displayName"),
                  "kind": (i.get("manifest") or {}).get("kind"), "repo": (i.get("manifest") or {}).get("repo"),
                  "ok": i["validation"]["ok"], "errors": i["validation"]["errors"], "warnings": i["validation"]["warnings"]} for i in r.get("items", [])]
        return {"rulesFile": r.get("rulesFile"), "count": len(items), "items": items}

    @mcp.tool(annotations=READ)
    async def project_rules() -> dict[str, Any]:
        """The project-manifest rules in force (managed in the Dev Console under Standards): id, title, severity,
        whether it is locked (always an error), and the check it runs. Read-only here."""
        r = await run("project-rules")
        rules = r.get("rules", {})
        return {"file": r.get("file"), "vocab": rules.get("vocab"), "knownKeys": rules.get("knownKeys"), "rules": rules.get("rules", [])}

    @mcp.tool(annotations=READ)
    async def project_validate(dir: str = ".", manifest: dict[str, Any] | None = None) -> dict[str, Any]:
        """Validate one project's manifest: `dir` = a folder in the repo, or pass `manifest` (an object) to check a
        draft before writing it."""
        r = await run("project-validate", **({"manifest": manifest} if manifest is not None else {"dir": dir}))
        return {"dir": r.get("dir"), "validation": r.get("validation")}

    @mcp.tool(annotations=READ)
    async def tracker_summary() -> dict[str, Any]:
        """The catalog tracker (tracker.json) summary: built / partial / placeholder / planned per catalog tab."""
        t = await run("tracker")
        return {"generatedAt": t.get("generatedAt"), "summary": t.get("summary")}

    @mcp.tool(annotations=WRITE)
    async def catalog_set_status(id: str, status: Literal["built", "partial", "placeholder", "planned"], module: str = "", notes: str = "") -> dict[str, Any]:
        """Set a catalog feature's status (catalog/status.json); regenerates tracker.json and the plan, then syncs the build queue."""
        args: dict[str, Any] = {"id": id, "status": status}
        if module:
            args["module"] = module
        if notes:
            args["notes"] = notes
        return await run("status", **args)

    @mcp.tool(annotations=READ)
    async def libraries() -> dict[str, Any]:
        """Installable libraries (Android, web and Python ports) with their wizard parameters."""
        items = (await run("libraries")).get("items", [])
        return {"libraries": [{k: x.get(k) for k in ("id", "label", "port", "status", "description", "params")} for x in items]}

    @mcp.tool(annotations=READ)
    async def library_templates() -> dict[str, Any]:
        """Templates for new libraries (feature-screens, service-provider, data-feature, device-capability, integration,
        ui-kit, background-worker, blank) with their parameters and ports."""
        items = (await run("library-templates")).get("items", [])
        return {"templates": [{k: x.get(k) for k in ("id", "name", "category", "description", "params", "ports", "produces")} for x in items]}

    @mcp.tool(annotations=WRITE)
    async def library_new(name: str, template: str, ports: list[Literal["android", "web", "python"]], label: str = "", description: str = "",
                          params: dict[str, Any] | None = None, features: list[str] | None = None) -> dict[str, Any]:
        """Generate a new library from a template for the chosen ports (android → lib-<slug>, web → framework/libs/<slug>,
        python → framework/python/axf_libs/<slug>)."""
        return await run("new-library", name=name, template=template, ports=ports, label=label or None, description=description or None, params=params or {}, features=features or [])

    @mcp.tool(annotations=WRITE)
    async def library_compile(slug: str, ports: list[Literal["android", "web", "python"]] | None = None) -> dict[str, Any]:
        """Compile a generated library: tsc for web, compileall + import smoke test for Python; Android compiles in CI."""
        return await run("compile-library", slug=slug, ports=ports)

    @mcp.tool(annotations=WRITE)
    async def library_port(slug: str, to: Literal["android", "web", "python"]) -> dict[str, Any]:
        """Add another port to an existing generated library."""
        return await run("port-library", slug=slug, to=to)

    @mcp.tool(annotations=WRITE)
    async def library_install(dir: str, library: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """Install a library into an AXF app (dir is relative to the repo) with its wizard parameters."""
        return await run("install", dir=dir, library=library, params=params or {})

    @mcp.tool(annotations=WRITE)
    async def app_init(name: str, template: Literal["react-ts", "next-ts", "android-compose"] = "react-ts", dir: str = "", libraries: list[str] | None = None,
                       boilerplate: str = "", wrap_groups: bool = False, options: dict[str, Any] | None = None) -> dict[str, Any]:
        """Create a new AXF app from a template (optionally from a boilerplate, with libraries installed).
        Build options are the same --switches as the CLI (see build_options): wrap_groups=True is --wrap-groups
        (every section / group collapsible with a top-right toggle); `options` takes any option by flag name,
        e.g. {"wrap-groups": true}. Every option not given starts at its default (off)."""
        args: dict[str, Any] = {"name": name, "template": template, "libraries": libraries or []}
        if dir:
            args["dir"] = dir
        if boilerplate:
            args["boilerplate"] = boilerplate
        opts = dict(options or {})
        if wrap_groups:
            opts.setdefault("wrap-groups", True)
        if opts:
            args["options"] = opts
        return await run("init", **args)

    @mcp.tool(annotations=READ)
    async def build_options() -> dict[str, Any]:
        """The build option registry: every --switch a UI build accepts (flag, default, which asset token it sets)."""
        return await run("build-options")

    @mcp.tool(annotations=WRITE)
    async def app_options(dir: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        """Show (no options) or change build options on an existing AXF app, e.g. {"wrap-groups": "on"}; writes the asset tokens."""
        return await run("options", dir=dir, options=options or {})

    @mcp.tool(annotations=READ)
    async def app_validate(dir: str) -> dict[str, Any]:
        """Validate an AXF app's manifest, lock and assets."""
        return await run("validate", dir=dir)

    if terminal:
        @mcp.tool(annotations=READ)
        async def terminal_tail(since: int = 0, limit: int = 100) -> dict[str, Any]:
            """The console's output terminal (install, import, compile and build logs). `since` is a millisecond timestamp."""
            lines = [l for l in terminal(since)][-max(1, min(limit, 500)):]
            return {"lines": [f"[{l['channel']}] {l['level']}: {l['text']}" for l in lines], "last": lines[-1]["at"] if lines else since}

    # ------------------------------------------------------------------ control@1 (Token control plugin): tokens, AmberX, planner

    if control is not None:
        _register_control_tools(mcp, control)

    # ------------------------------------------------------------------ console commands (Console commands plugin): load screens in the open console

    if console is not None:
        _register_console_tools(mcp, console)
        _register_console_control_tools(mcp, console_control or console_control_runner())

    # ------------------------------------------------------------------ Claude settings (Claude plugin, claude-settings@1)

    _register_claude_settings_tools(mcp)
    _register_expenses_tools(mcp)

    # ------------------------------------------------------------------ session mirror (Terminal → sessions nav)

    if notes is not None:
        _register_session_tools(mcp, notes)

    # ------------------------------------------------------------------ resources + prompt

    @mcp.resource("axf://build-queue", name="build-queue", title="Build queue", mime_type="application/json",
                  description="The build queue (build order, states, models, rework).")
    async def build_queue_resource() -> str:
        return json.dumps((await run("build-queue"))["view"], indent=1)

    @mcp.resource("axf://plan", name="plan", title="Feature plan", mime_type="application/json", description="Every feature in the plan (compact).")
    async def plan_resource() -> str:
        return json.dumps([_compact(f) for f in await features()], indent=1)

    @mcp.prompt(name="build-next-step", title="Build the next step", description="Brief for building the next step in the queue with the right model.")
    async def build_next_prompt() -> str:
        n = (await build_next())["next"]
        if not n:
            return "The build queue has no ready step. Call build_queue to see what is blocked."
        return (f"Build step {n['position']}: {n['title']} ({n['id']}).\nSuggested model: {n['useModel']} — {n['modelReason']}.\n"
                f"If you are not running on that model, say so and ask the user to pick one of the top three models before starting.\n\n"
                f"Summary: {n.get('summary')}\nDependencies: {', '.join(n['deps']) or 'none'}\nFeatures in this step:\n"
                + "\n".join(f"- {x}" for x in n["features"])
                + "\nAcceptance:\n" + "\n".join(f"- [{'x' if a.get('done') else ' '}] {a.get('text')}" for a in n.get("acceptance", []))
                + f"\n\nWhen done: build_step(id='{n['id']}', action='start') before you begin and build_step(id='{n['id']}', action='complete') when it passes.")

    return mcp


# ---------------------------------------------------------------------- model upgrades (Nov 3 2026)

ORCH_CLI = Path(__file__).resolve().parents[1] / "plugins" / "build-orchestrator" / "orchestrator.mjs"


def upgrade_via_axhub(build: str, phase: int, request: str = "") -> dict[str, Any]:
    """Record Brett's axHub approval of an upgrade in the orchestrator (framework/core/model-switch.mjs). The CLI still
    refuses when this process runs inside a Claude session, headless build or agent (the local stdio server under Claude
    Code), so only the console server, called by axHub after Brett's approval, records it."""
    env = {k: v for k, v in os.environ.items() if k not in ("AXF_APPROVER", "AXF_APPROVER_VIA")}
    env.update(AXF_APPROVER=f"brett (axHub approval{' ' + request[:60] if request else ''})", AXF_APPROVER_VIA="axhub", AXF_ACTOR="axhub-approval")
    change = {"action": "approve", "id": build, "phase": phase}
    p = subprocess.run(["node", str(ORCH_CLI), "act", json.dumps(change), "--json"], cwd=ORCH_CLI.parents[4], capture_output=True, text=True, timeout=60, env=env)
    lines = p.stdout.strip().splitlines()
    try:
        return json.loads(lines[-1]) if lines else {"ok": False, "error": p.stderr.strip()[-600:] or "no output"}
    except json.JSONDecodeError:
        return {"ok": False, "error": (p.stderr or p.stdout).strip()[-600:]}


# ---------------------------------------------------------------------- Claude settings (claude-settings@1)

CLAUDE_SETTINGS_CLI = Path(__file__).resolve().parents[1] / "plugins" / "claude-settings" / "claude-settings.mjs"


def _claude_settings(*args: str) -> dict[str, Any]:
    """One claude-settings.mjs command (the same core the console and the CLI use). Never an owner: no MCP call can
    change an owner-only setting, whoever makes it."""
    if not CLAUDE_SETTINGS_CLI.exists():
        return {"ok": False, "code": "unavailable", "message": "the Claude plugin (claude-settings) is not installed"}
    try:
        p = subprocess.run(["node", str(CLAUDE_SETTINGS_CLI), *args, "--json"], cwd=CLAUDE_SETTINGS_CLI.parents[4], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "code": "unavailable", "message": str(e)[:200]}
    lines = p.stdout.strip().splitlines()
    try:
        return json.loads(lines[-1]) if lines else {"ok": False, "code": "unexpected", "message": p.stderr.strip()[-400:] or "no output"}
    except json.JSONDecodeError:
        return {"ok": False, "code": "unexpected", "message": (p.stderr or p.stdout).strip()[-400:]}


def _register_claude_settings_tools(mcp: MCPServer) -> None:
    async def go(*args: str) -> dict[str, Any]:
        r = await anyio.to_thread.run_sync(lambda: _claude_settings(*args))
        if not r.get("ok"):
            raise ToolError(f"{r.get('code', 'unexpected')}: {r.get('message', 'failed')}")
        r.pop("ok", None)
        return r

    @mcp.tool(annotations=READ)
    async def claude_settings_get(key: str = "") -> dict[str, Any]:
        """Claude settings (kept on axHub, shared by every Claude session): read them at session start and before
        acting, and follow them. Every setting comes with its value, default, who may change it and a plain
        description: No wait (held calls run at once), Follow Amber, builds (default model, launch without asking,
        brief size, budget caps), verification, talking (persona, tone, swearing, length, costs), notifications,
        memory. `key` = one setting only."""
        return await go("get", key) if key else await go("get")

    @mcp.tool(annotations=IDEMPOTENT)
    async def claude_settings_set(values: dict[str, Any], by: str = "") -> dict[str, Any]:
        """Change Claude settings that are not owner-only ({key: value}). Owner-only settings (No wait, Include
        irreversible, launch without asking, default model, UI Review gate, raising a budget cap) are
        refused here: only Brett changes them, with his own click in the console (Settings → Plugins → Claude)."""
        pairs = [f"{k}={v if isinstance(v, str) else json.dumps(v)}" for k, v in (values or {}).items()]
        if not pairs:
            raise ToolError("invalid: send values as {key: value}")
        return await go("set", *pairs, "--by", by or "mcp")

    @mcp.tool(annotations=READ)
    async def claude_view_get(device: str = "") -> dict[str, Any]:
        """How the Claude settings page looks on one device: mode (classic | tabbed), tab position (top, bottom, left,
        right), labels (both, words, icons). Saved per device. Empty `device` lists every device."""
        return await go("view", "get", "--device", device) if device else await go("view", "devices")

    @mcp.tool(annotations=IDEMPOTENT)
    async def claude_view_set(device: str, values: dict[str, Any], by: str = "") -> dict[str, Any]:
        """Change the Claude settings view on one device. `values`: mode (classic | tabbed), position (top, bottom,
        left, right), labels (both, words, icons), tab. `claude_view_get` lists the devices."""
        pairs = [f"{k}={v}" for k, v in (values or {}).items()]
        if not pairs:
            raise ToolError("invalid: send values as {mode, position, labels, tab}")
        return await go("view", "set", *pairs, "--device", device, "--by", by or "mcp")

    @mcp.tool(annotations=READ)
    async def claude_policy_get() -> dict[str, Any]:
        """axHub's live tool policy: per service and tool, allow / veto / confirm / deny and the hold length. Read only:
        no session, token or tool can change it. Only Brett does, from his own hub session (Settings, Plugins, Claude,
        Approvals & veto)."""
        return await go("policy", "get")

    @mcp.tool(annotations=READ)
    async def claude_policy_plan_get() -> dict[str, Any]:
        """What Brett's default (hold only VPS writes and account switches, reads run at once) would change in axHub's
        live policy. Read only: only his click in the console applies it."""
        return await go("policy", "plan")


# ---------------------------------------------------------------------- Expenses (apps/expenses, /api/expenses/v1)

EXPENSES_URL = os.environ.get("EXPENSES_URL", "https://expenses.amberxai.com").rstrip("/") + "/api/expenses/v1"


def _expenses_token() -> str:
    """EXPENSES_API_TOKEN, else the file apps/expenses/deploy/install.sh writes next to the console's env
    (<AXF_ROOT>/.axf-console/expenses-api-token). Never logged or returned."""
    if os.environ.get("EXPENSES_API_TOKEN"):
        return os.environ["EXPENSES_API_TOKEN"].strip()
    root = Path(os.environ.get("AXF_ROOT") or Path(__file__).resolve().parents[3])
    f = root / ".axf-console" / "expenses-api-token"
    try:
        return f.read_text().strip()
    except OSError:
        return ""


def _expenses(method: str, path: str, query: dict[str, Any] | None = None, body: dict[str, Any] | None = None) -> Any:
    import urllib.error
    import urllib.parse
    import urllib.request
    token = _expenses_token()
    if not token:
        raise ToolError("unavailable: no Expenses API token (apps/expenses/deploy/install.sh writes it)")
    q = {k: str(v) for k, v in (query or {}).items() if v not in (None, "", 0)}
    url = EXPENSES_URL + path + ("?" + urllib.parse.urlencode(q) if q else "")
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"authorization": f"Bearer {token}", "content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            text = r.read().decode()
            return json.loads(text) if "json" in (r.headers.get("content-type") or "") else {"text": text}
    except urllib.error.HTTPError as e:
        raise ToolError(f"expenses {e.code}: {e.read().decode()[:300]}") from None
    except (urllib.error.URLError, TimeoutError) as e:
        raise ToolError(f"unavailable: {str(e)[:200]}") from None


def _register_expenses_tools(mcp: MCPServer) -> None:
    async def go(method: str, path: str, query: dict[str, Any] | None = None, body: dict[str, Any] | None = None) -> Any:
        return await anyio.to_thread.run_sync(lambda: _expenses(method, path, query, body))

    def entry(**kw: Any) -> dict[str, Any]:
        return {k: v for k, v in kw.items() if v is not None}

    @mcp.tool(annotations=READ)
    async def expenses_list(date_from: str = "", date_to: str = "", category: str = "", account: str = "", kind: str = "", q: str = "", limit: int = 50) -> dict[str, Any]:
        """Expense Tracker entries (expenses.amberxai.com, Brett's ledger), newest first. Filters: dates YYYY-MM-DD,
        category, account (payment method, e.g. Discover), kind (expense|income), q (text in merchant / note / lines).
        Amounts are integer cents (totalCents) plus dollars (total)."""
        return await go("GET", "/entries", {"from": date_from, "to": date_to, "category": category, "account": account, "kind": kind, "q": q, "limit": limit})

    @mcp.tool(annotations=READ)
    async def expenses_get(entry_id: str) -> dict[str, Any]:
        """One Expense Tracker entry by id."""
        return await go("GET", f"/entries/{entry_id}")

    @mcp.tool(annotations=READ)
    async def expenses_accounts_list(date_from: str = "", date_to: str = "") -> dict[str, Any]:
        """Expense Tracker accounts (payment methods) with entry counts, spent and income in cents, and the last date."""
        return await go("GET", "/accounts", {"from": date_from, "to": date_to})

    @mcp.tool(annotations=READ)
    async def expenses_totals_get(date_from: str = "", date_to: str = "", category: str = "", account: str = "", by: str = "") -> dict[str, Any]:
        """Expense Tracker totals in cents: count, spent, income, net; by = category|account|month|merchant breaks it down."""
        return await go("GET", "/totals", {"from": date_from, "to": date_to, "category": category, "account": account, "by": by})

    @mcp.tool(annotations=READ)
    async def expenses_export_get(fmt: Literal["csv", "json"] = "csv", date_from: str = "", date_to: str = "") -> dict[str, Any]:
        """Export Expense Tracker entries as CSV text ({text}) or JSON ({entries})."""
        return await go("GET", "/export", {"format": fmt, "from": date_from, "to": date_to})

    @mcp.tool(annotations=WRITE)
    async def expenses_add(merchant: str, amount: float, date: str = "", category: str = "", account: str = "", note: str = "", income: bool = False) -> dict[str, Any]:
        """Add an Expense Tracker entry: merchant and amount in dollars; date YYYY-MM-DD (today when empty), category,
        account (payment method), note; income=true for money in. The ledger is backed up once a day before API writes."""
        return await go("POST", "/entries", body=entry(merchant=merchant, amount=amount, date=date or None, category=category or None,
                                                         account=account or None, note=note or None, kind="income" if income else None))

    @mcp.tool(annotations=WRITE)
    async def expenses_edit(entry_id: str, amount: float | None = None, merchant: str | None = None, date: str | None = None, category: str | None = None,
                            account: str | None = None, note: str | None = None, disputed: bool | None = None) -> dict[str, Any]:
        """Change fields of an Expense Tracker entry (only the ones given). amount in dollars. The API never deletes;
        deleting stays in the app."""
        return await go("PATCH", f"/entries/{entry_id}", body=entry(amount=amount, merchant=merchant, date=date, category=category, account=account,
                                                                      note=note, disputed=disputed))


# ---------------------------------------------------------------------- control@1 tools (framework/spec/CONTROL.md)

CONTROL_TARGETS = ("tokens.theme", "tokens.style", "tokens.layout", "tokens.typography", "tokens.density", "tokens.sizing", "tokens.look",
                   "tokens.custom", "tokens.slots", "amberx.items", "amberx.lists", "planner.plans", "planner.builds",
                   "console.screens", "console.dialogs", "console.settings", "console.actions", "console.nav", "console.clients", "pass.scopes",
                   "plugins.commands", "plugins.reads", "tokens.nav")
ControlTarget = Literal["tokens.theme", "tokens.style", "tokens.layout", "tokens.typography", "tokens.density", "tokens.sizing", "tokens.look",
                        "tokens.custom", "tokens.slots", "amberx.items", "amberx.lists", "planner.plans", "planner.builds",
                        "console.screens", "console.dialogs", "console.settings", "console.actions", "console.nav", "console.clients", "pass.scopes",
                        "plugins.commands", "plugins.reads", "tokens.nav"]
PassScope = Literal["all", "theme", "style", "layout", "tokens"]
# all = everything (the default since build pass-all); tokens = theme, style and layout together
PASS_SCOPE_IDS = {"all": "all", "theme": "tokens.theme", "style": "tokens.style", "layout": "tokens.layout", "tokens": "tokens.*"}
DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=True, openWorldHint=False)
IDEMPOTENT = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)


def _register_control_tools(mcp: MCPServer, control: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
    """The seven control_* tools (one per op, as controlTools() in control-rules.mjs projects them) plus amberx_* and
    plan_park shortcuts. A failure raises a ToolError with its wire code, except confirmation_required: that answer is
    returned as data so the caller sees the confirm token to send back."""

    async def go(command: dict[str, Any]) -> dict[str, Any]:
        command = {k: v for k, v in command.items() if v not in (None, "")}
        command.setdefault("by", "mcp")
        r = await anyio.to_thread.run_sync(lambda: control(command))
        if not r.get("ok") and r.get("code") != "confirmation_required":
            raise ToolError(f"{r.get('code', 'unexpected')}: {r.get('message', 'failed')}")
        return r

    @mcp.tool(annotations=READ)
    async def control_list(target: ControlTarget, select: dict[str, Any] | None = None) -> dict[str, Any]:
        """List the tokens of a token set (tokens.*: every id with its value now, the theme's own value and whether it is
        overridden) or the records of an AmberX / planner target. `select` filters: amberx.items kind, list, deep,
        status (open|doing|done|not-done), tag, q, pinned, starred, due (overdue|today|upcoming|later|none), limit;
        amberx.lists parent, q; planner.plans status, priority, category, tag, project, q, limit; planner.builds profile,
        status, category, q, includeHidden, limit; plugins.commands / plugins.reads plugin, app, effect, q, limit, cursor
        (a page holds at most 500: while the answer has `nextCursor`, call again with select.cursor = it)."""
        return await go({"op": "list", "target": target, "select": select or None})

    @mcp.tool(annotations=READ)
    async def control_get(target: ControlTarget, path: str) -> dict[str, Any]:
        """One token (its value, the theme's value, unit, range) or one record by id."""
        return await go({"op": "get", "target": target, "path": path})

    @mcp.tool(annotations=IDEMPOTENT)
    async def control_set(target: ControlTarget, path: str, value: Any, by: str = "", reason: str = "") -> dict[str, Any]:
        """Set a token (an override in the axHub look: every app follows; tokens.slots = swap the active asset of a slot)
        or change a record's fields (value = an object of fields)."""
        return await go({"op": "set", "target": target, "path": path, "value": value, "by": by, "reason": reason})

    @mcp.tool(annotations=IDEMPOTENT)
    async def control_reset(target: ControlTarget, path: str = "", by: str = "", reason: str = "") -> dict[str, Any]:
        """Drop a token override (every override of the set when path is left out; tokens.slots needs a slot)."""
        return await go({"op": "reset", "target": target, "path": path, "by": by, "reason": reason})

    @mcp.tool(annotations=WRITE)
    async def control_add(target: ControlTarget, value: dict[str, Any], by: str = "", reason: str = "") -> dict[str, Any]:
        """Add a record: an AmberX note / to-do / task (value.kind, text, title, list, due, tags, priority, checklist,
        parent), a list (name, parent), a plan (title, summary, category…; parked unless status is given) or an
        orchestrator build (title, detail, category, steps [{text, model Fable|Opus, estimate}])."""
        return await go({"op": "add", "target": target, "value": value, "by": by, "reason": reason})

    @mcp.tool(annotations=DESTRUCTIVE)
    async def control_remove(target: ControlTarget, path: str, confirm: str = "", by: str = "", reason: str = "") -> dict[str, Any]:
        """Delete a record. Needs a confirm token: the first call answers confirmation_required with `confirm`; tell the
        user what will be deleted and call again with the same target and path plus that token within 10 minutes."""
        return await go({"op": "remove", "target": target, "path": path, "confirm": confirm, "by": by, "reason": reason})

    @mcp.tool(annotations=WRITE)
    async def control_act(target: ControlTarget, path: str, action: str, input: dict[str, Any] | None = None, by: str = "", reason: str = "") -> dict[str, Any]:
        """Run a verb on a record. amberx.items: done, undone, move {list}, merge {ids}, pin {on}, star {on},
        check {item, done}. amberx.lists: move {parent}, reorder {ids}, rename {name}. planner.plans: park,
        build {profile, buildId}, restore {version}, export {format json|md}, step {step, done}, comment {text}.
        planner.builds: step {step, done}, approve {phase}, status {status}, note {text}, rename {title},
        rename-step {step, title}, add-step {text, model, estimate, after}, edit-step {step, patch},
        skip-step {step, why}, remove-step {step, why}, move-step {step, to}, archive, hide, unhide
        (input.profile picks the build profile). pass.scopes (path all|tokens.theme|style|layout|*): grant {minutes,
        reason, include_irreversible} (a request Brett approves), revoke, undo; approve / deny only work from Brett's
        own session."""
        return await go({"op": "act", "target": target, "path": path, "action": action, "input": input or {}, "by": by, "reason": reason})

    # AmberX shortcuts (the same commands, named for what people ask)

    @mcp.tool(annotations=READ)
    async def amberx_find(q: str = "", kind: Literal["", "note", "todo", "task"] = "", list: str = "", status: Literal["", "open", "doing", "done", "not-done"] = "",
                          due: Literal["", "overdue", "today", "upcoming", "later", "none"] = "", limit: int = 50) -> dict[str, Any]:
        """Find AmberX notes, to-dos and tasks (every device's) by words, kind, list id, status or due bucket."""
        select = {k: v for k, v in {"q": q, "kind": kind, "list": list, "status": status, "due": due}.items() if v}
        select["limit"] = max(1, min(limit, 500))
        return await go({"op": "list", "target": "amberx.items", "select": select})

    @mcp.tool(annotations=WRITE)
    async def amberx_add(text: str, kind: Literal["note", "todo", "task"] = "note", title: str = "", list: str = "", due: str = "",
                         tags: list[str] | None = None, priority: Literal[0, 1, 2, 3] = 0) -> dict[str, Any]:
        """Add an AmberX note, to-do or task (it shows on every device). `list` = a list id (amberx.lists; Inbox when
        left out), `due` = YYYY-MM-DD, priority 0 none … 3 high."""
        value: dict[str, Any] = {"kind": kind, "text": text, "priority": priority}
        for k, v in (("title", title), ("list", list), ("due", due)):
            if v:
                value[k] = v
        if tags:
            value["tags"] = tags
        return await go({"op": "add", "target": "amberx.items", "value": value})

    @mcp.tool(annotations=IDEMPOTENT)
    async def amberx_update(id: str, fields: dict[str, Any]) -> dict[str, Any]:
        """Change an AmberX item's fields (title, text, summary, tags, pinned, starred, status, priority, due, checklist,
        list, parent, url)."""
        return await go({"op": "set", "target": "amberx.items", "path": id, "value": fields})

    @mcp.tool(annotations=IDEMPOTENT)
    async def amberx_done(id: str, done: bool = True) -> dict[str, Any]:
        """Tick an AmberX to-do or task done (or back to open with done=false)."""
        return await go({"op": "act", "target": "amberx.items", "path": id, "action": "done" if done else "undone", "input": {}})

    @mcp.tool(annotations=WRITE)
    async def amberx_move(id: str, list: str) -> dict[str, Any]:
        """Move an AmberX item (and its subtasks) to another list (id, or a list name: "groceries")."""
        return await go({"op": "act", "target": "amberx.items", "path": id, "action": "move", "input": {"list": list}})

    @mcp.tool(annotations=DESTRUCTIVE)
    async def amberx_remove(id: str, confirm: str = "") -> dict[str, Any]:
        """Delete an AmberX item (and its subtasks). First call answers confirmation_required with a token; confirm with
        the user, then call again with it."""
        return await go({"op": "remove", "target": "amberx.items", "path": id, "confirm": confirm})

    # Veto passes (control-pass@1, CONTROL.md → Veto passes): "allow everything for the next 30 minutes". pass_* are the
    # names; token_pass_* (build theme-veto-pass) stay as the same tools under their old names.

    async def pass_grant(scope: PassScope = "all", minutes: int = 30, reason: str = "", include_irreversible: bool = False, by: str = "") -> dict[str, Any]:
        """Ask for a timed veto pass. scope all (the default) = every command through the API, MCP or CLI on every
        plugin and every call axHub holds runs without the veto countdown, ordinary deletes without the confirm token;
        theme / style / layout / tokens = only token set / reset there. Irreversible deletes (AmberX hard deletes, tools
        axHub marks irreversible) still confirm unless include_irreversible (all only). This only files a request:
        Brett approves it once (console banner → Pass, or axHub's approval), never this tool. Minutes 1-240 (default
        30). Asking again for a scope with an active pass replaces it from the approval on. Tell Brett in one line that
        it is waiting."""
        inp: dict[str, Any] = {"minutes": minutes, **({"reason": reason} if reason else {}), **({"include_irreversible": True} if include_irreversible else {})}
        return await go({"op": "act", "target": "pass.scopes", "path": PASS_SCOPE_IDS[scope], "action": "grant", "input": inp, "by": by, "reason": reason})

    async def pass_status(scope: Literal["", "all", "theme", "style", "layout", "tokens"] = "") -> dict[str, Any]:
        """Which veto passes are on, until when, and any request waiting for Brett, in plain words ("Every command runs
        without veto until 10:42 AM"). No scope = every scope."""
        if scope:
            return await go({"op": "get", "target": "pass.scopes", "path": PASS_SCOPE_IDS[scope]})
        return await go({"op": "list", "target": "pass.scopes"})

    async def pass_revoke(scope: PassScope = "all", by: str = "", reason: str = "") -> dict[str, Any]:
        """End a veto pass now (and withdraw a waiting request for it): commands in the scope need the veto again."""
        return await go({"op": "act", "target": "pass.scopes", "path": PASS_SCOPE_IDS[scope], "action": "revoke", "input": {}, "by": by, "reason": reason})

    async def pass_undo(scope: PassScope = "all", by: str = "", reason: str = "") -> dict[str, Any]:
        """Roll back what the scope's latest pass changed that can be rolled back (every token goes back to what it was
        before the pass first touched it) and list what can't (`notUndoable`: AmberX, planner and other commands, each
        named). The pass itself stays as it is."""
        return await go({"op": "act", "target": "pass.scopes", "path": PASS_SCOPE_IDS[scope], "action": "undo", "input": {}, "by": by, "reason": reason})

    for fn, ann in ((pass_grant, WRITE), (pass_status, READ), (pass_revoke, IDEMPOTENT), (pass_undo, WRITE)):
        mcp.tool(annotations=ann)(fn)
        mcp.tool(name=f"token_{fn.__name__}", annotations=ann, description=f"Same as {fn.__name__} (old name). {fn.__doc__}")(fn)

    @mcp.tool(annotations=WRITE)
    async def plan_park(title: str, summary: str = "", category: str = "", body: str = "") -> dict[str, Any]:
        """"Put it in a plan for later": a parked Plan Studio 2.0 plan (never a build; it becomes one only when Brett says). `category` = the item it goes inside (id or title; empty = top level)."""
        return await go({"op": "add", "target": "planner.plans", "value": {k: v for k, v in {"title": title, "summary": summary, "category": category, "body": body, "status": "parked"}.items() if v}})


# ---------------------------------------------------------------------- console commands (control@1 console domain)

CONSOLE_TOOLS = ("console_open", "console_dialog", "console_settings", "console_action", "console_back", "console_where", "console_list", "console_clients", "console_refresh",
                 "console_screenshot")
FOLLOW_TOOLS = ("console_show", "console_follow", "console_resolve")  # Follow Amber plugin (follow-amber@1)
# Opening and moving only navigate, so they are annotated read-only: axHub's recommended preset (decision #112) runs
# read-only tools at once, and navigation never waits on a veto countdown (Brett, Nov 3 2026: Follow Amber).
NAVIGATE = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
Delivery = str  # "recent" (the console used last), "all", or a client id from console_clients


_control_run: Callable[[dict[str, Any]], dict[str, Any]] | None = None  # set by _register_console_control_tools


def resolve_name(name: str) -> dict[str, Any]:
    """console_control.resolve_name in this process (the static inventory is in the repo either way)."""
    import console_control as cc  # noqa: PLC0415 — the same module REST uses
    try:
        return cc.resolve_name(name)
    except cc.ControlError as e:
        return e.envelope()


async def _control_focus(address: str, verb: str = "focus", to: str = "recent", reason: str = "") -> dict[str, Any]:
    """console_open / console_show with a console-control@1 address: the same command console_control_focus sends."""
    run = _control_run or console_control_runner()
    body = {k: v for k, v in {"verb": verb, "address": address, "to": to, "reason": reason, "by": "mcp"}.items() if v}
    r = await anyio.to_thread.run_sync(lambda: run(body))
    if not r.get("ok") and r.get("code") != "unavailable":
        raise ToolError(f"{r.get('code', 'unexpected')}: {r.get('message', 'failed')}")
    return {**r, "status": "delivered" if r.get("ok") else "failed"}


def _register_console_tools(mcp: MCPServer, console: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
    """The console_* tools (= CONSOLE_TOOLS in core/engines/console-commands.mjs): what a Claude session calls when Brett
    says "open Plan Studio". Each answer says what the open console did (`delivered`: per console ok + message) and how
    it got there (`delivery.how`: live, after reconnect, woke via AmberX, or queued). No console open: the command stays
    queued on the console server (2 minutes by default) and the phone opens the console on that screen; the call itself
    answers within a few seconds, `queued: true` = still waiting when this returned (it runs when a console opens). A failure raises a
    ToolError with its wire code, except confirmation_required (returned, so the token is seen)."""

    async def go(command: dict[str, Any]) -> dict[str, Any]:
        command = {k: v for k, v in command.items() if v not in (None, "", {})}
        command.setdefault("by", "mcp")
        r = await anyio.to_thread.run_sync(lambda: console(command))
        if not r.get("ok") and r.get("code") != "confirmation_required":
            raise ToolError(f"{r.get('code', 'unexpected')}: {r.get('message', 'failed')}")
        return r

    def inp(to: str, **more: Any) -> dict[str, Any]:
        d = {k: v for k, v in more.items() if v not in (None, "", [])}
        if to and to != "recent":
            d["to"] = to
        return d

    @mcp.tool(annotations=NAVIGATE)
    async def console_open(screen: str, focus: str = "", to: Delivery = "recent") -> dict[str, Any]:
        """Open a screen in Brett's open Dev Console (the live one he used last, then the next live one if it doesn't
        answer; to="all" for every open one, or a client id). `screen` = the view id ("plan-studio-2"), its title ("Plan
        Studio 2.0") or a few words ("plan studio", "orchestrator"); plugins' screens count. Or a console-control@1 address
        ("view:settings/tab:settings.tabs=plugins", "row:<build>/step:s3", "setting:<key>"): opened and focused. A tab or item on the screen:
        "build-orchestrator pending", or `focus` ("pending", a build id). A build: "build:<build id>" (or the bare id)
        opens the Build orchestrator on its tab with that build scrolled into view, expanded and highlighted.
        Read `status`: delivered (a console acked it), pending (no console answered yet; queued and AmberX opens the
        console on Brett's phone) or failed. Not sure of the name? console_list(kind="screens", q="…") first."""
        if ADDRESS_RE.match(screen.strip()):
            return await _control_focus(screen.strip() if not focus else f"{screen.strip()}/{focus}", "focus", to)
        try:
            return await go({"op": "act", "target": "console.screens", "path": screen, "action": "open", "input": inp(to, focus=focus)})
        except ToolError as e:
            if "not_found" not in str(e):
                raise
            res = await anyio.to_thread.run_sync(lambda: resolve_name(screen))  # any plugin or screen by name or alias
            if not res.get("ok"):
                return {**res, "status": "failed"}
            return {**(await _control_focus(res["address"] if not focus else f"{res['address']}/{focus}", "focus", to)), "resolved": res}

    @mcp.tool(annotations=NAVIGATE)
    async def console_dialog(dialog: str = "", arg: str = "", action: Literal["open", "close"] = "open", to: Delivery = "recent") -> dict[str, Any]:
        """Open a dialog in the open console by id, title or words (`arg` = the dialog's optional argument), or close
        one: action="close" shuts the dialog that is open (dialog="" or "current"), or only that dialog when it is the one open.
        Close what you opened once Brett has seen it."""
        if action == "close":
            return await go({"op": "act", "target": "console.dialogs", "path": dialog or "current", "action": "close", "input": inp(to)})
        return await go({"op": "act", "target": "console.dialogs", "path": dialog, "action": "open", "input": inp(to, arg=arg)})

    @mcp.tool(annotations=NAVIGATE)
    async def console_settings(tab: str, anchor: str = "", to: Delivery = "recent") -> dict[str, Any]:
        """Open a Settings tab or sub-tab in the open console: its id ("appearance"), "plugins/<plugin>" for a plugin's
        sub-tab under Settings → Plugins, or its title. `anchor` scrolls to one setting ("setting:<key>") or group."""
        return await go({"op": "act", "target": "console.settings", "path": tab, "action": "open", "input": inp(to, anchor=anchor)})

    @mcp.tool(annotations=WRITE)
    async def console_action(action: str, args: list[str] | None = None, confirm: str = "", to: Delivery = "recent") -> dict[str, Any]:
        """Run a registered action in the open console (menus, toolbar, search all use them): its id ("terminal.open"),
        a spec with arguments ("swap:color-theme:dark") or its label. Actions that only navigate run straight away; one
        that changes data needs the permission the action itself requires; one that deletes or resets answers
        confirmation_required with `confirm`: tell Brett what it will do, then call again with that token."""
        return await go({"op": "act", "target": "console.actions", "path": action, "action": "run", "input": inp(to, args=args or None), "confirm": confirm})

    @mcp.tool(annotations=NAVIGATE)
    async def console_back(move: Literal["back", "home", "close"] = "back", to: Delivery = "recent") -> dict[str, Any]:
        """Move the open console: back (closes an open dialog first, else the screen before), home, or close (the dialog)."""
        return await go({"op": "act", "target": "console.nav", "path": "here", "action": move, "input": inp(to)})

    @mcp.tool(annotations=NAVIGATE)
    async def console_refresh(hard: bool = False, to: Delivery = "recent") -> dict[str, Any]:
        """Reload the open console page, so it picks up a deploy or a stuck screen. hard=true clears its caches first.
        to="all" reloads every open console. Reloading loses nothing saved; an unsaved form on screen is gone."""
        return await go({"op": "act", "target": "console.nav", "path": "here", "action": "refresh", "input": inp(to, **({"hard": True} if hard else {}))})

    @mcp.tool(annotations=READ)
    async def console_screenshot(selector: str = "", address: str = "", to: Delivery = "recent") -> CallToolResult:
        """See what Brett's open Dev Console shows: a PNG of the screen (at most 1600 px wide) plus its state (screen id
        and label, open tab of each tab row, open dialog, selection, scroll). Whole page by default; one panel or dialog
        with `address` (a console-control@1 address: "view:settings/panel:appearance", "grid:queue") or `selector` (CSS).
        Read-only: nothing on screen changes. `status` as console_open: delivered, pending (no console answered yet: it is
        captured when one opens) or failed. to="all" captures every open console."""
        r = await go({"op": "act", "target": "console.nav", "path": "here", "action": "screenshot", "input": inp(to, selector=selector.strip(), address=address.strip())})
        return shot_result(r)

    @mcp.tool(annotations=READ)
    async def console_where() -> dict[str, Any]:
        """Where Brett's open console is now: screen, open dialog, settings tab, the open tab of each tab row and the
        selection (as of its last beat, at most 15 s old), and which console that is. To see it: console_screenshot."""
        return await go({"op": "get", "target": "console.nav", "path": "here"})

    @mcp.tool(annotations=READ)
    async def console_list(kind: Literal["screens", "dialogs", "settings", "actions"] = "screens", q: str = "", limit: int = 50) -> dict[str, Any]:
        """What the open console has, so you can pick the right name: its screens, dialogs, settings tabs or actions,
        best matches for `q` first (all of them when q is empty)."""
        return await go({"op": "list", "target": f"console.{kind}", "select": {k: v for k, v in {"q": q, "limit": max(1, min(limit, 500))}.items() if v}})

    @mcp.tool(annotations=READ)
    async def console_clients() -> dict[str, Any]:
        """The consoles open right now (one per browser tab: id, device, screen, last used). Commands go to the one
        used last unless `to` names another (or "all")."""
        return await go({"op": "list", "target": "console.clients"})

    async def follow(op: str, **args: Any) -> dict[str, Any]:
        r = await anyio.to_thread.run_sync(lambda: follow_call(op, args))
        if not r.get("ok"):
            raise ToolError(f"{r.get('code', 'unexpected')}: {r.get('message', 'failed')}")
        return r

    @mcp.tool(annotations=NAVIGATE)
    async def console_show(target: str, highlight: str = "", say: str = "", focus: str = "", to: Delivery = "recent") -> dict[str, Any]:
        """Follow Amber: call this EVERY time you mention something in Brett's Dev Console (a screen, a settings tab, a
        dialog, a build, a plugin, a UI Review item, anything that needs him). When Follow Amber is on, his console opens
        it right away, focused and highlighted, with `say` as a note; when it's off this does nothing (shown: false).
        `target` = a screen, settings tab, dialog or navigation-only action by id, title or words ("plan studio",
        "plugins/<plugin>"), or kind:name (screen:, settings:, dialog:, action:, approval:<id> pops up a waiting
        axHub approval). A build: "build:<build id>" (or the bare id) opens the Build orchestrator on that build's tab,
        scrolled into view, expanded and highlighted. A tab: "build-orchestrator pending", or `focus` = the tab or item.
        `highlight` = a CSS selector or exact visible text to flash once it's open. Only navigates. `status` says
        whether it is on screen: delivered, pending (no console answered yet; it opens when one does) or failed.
        `target` may be a console-control@1 address ("grid:queue/row:<id>", "plugin:<id>"): focused and highlighted.
        With a paired phone online (and its Follow switch on) the console also comes to the front on the phone at that
        screen: `phone` in the answer says so."""
        if ADDRESS_RE.match(target.strip()):
            st = await follow("state")
            if not st.get("on"):
                return {"ok": True, "shown": False, "message": "Follow Amber is off: nothing was opened"}
            r = {**(await _control_focus(target.strip(), "focus", to, say)), "shown": True}
            if r.get("ok") and r.get("shell"):
                # the console inside the phone's app answered and brought itself to the front: opening the console
                # there again would load the page a second time (Brett, Nov 23 2026: no reload to the home screen)
                return {**r, "phone": {"ok": True, "shown": True, "message": "the console app on the phone opened it (no reload)"}}
            ph = await anyio.to_thread.run_sync(lambda: follow_call("phone", {"address": target.strip()}))
            return {**r, **({"phone": ph["phone"]} if ph.get("phone") else {})}
        r = await follow("show", target=target, highlight=highlight, say=say, to=to, focus=focus)
        if not r.get("ok") and r.get("code") == "not_found":
            res = await anyio.to_thread.run_sync(lambda: resolve_name(target))  # any plugin or screen by name or alias
            if not res.get("ok"):
                return {**r, **res, "status": "failed"}
            return {**(await console_show(res["address"] if not focus else f"{res['address']}/{focus}", highlight, say, "", to)), "resolved": res}
        return r

    @mcp.tool(annotations=READ)
    async def console_resolve(name: str) -> dict[str, Any]:
        """Which screen a name opens: any plugin or screen by its display name or alias ("pipeline autofixer",
        "autofixer", "orchestrator"), the same resolution console_show, console_open, REST /resolve, `axf console open`
        and voice "open <name>" use. Answers {address, label, matchedBy, alternatives}, or ambiguous with `candidates`
        (ask which) or not_found with `nearest`."""
        return await anyio.to_thread.run_sync(lambda: resolve_name(name))

    @mcp.tool(annotations=READ)
    async def console_follow() -> dict[str, Any]:
        """Is Follow Amber on? {on, by, at, clients}. On: call console_show whenever you mention something in the
        console, and Brett's approvals pop up there. Only Brett switches it (in the console)."""
        return await follow("state")


def shot_result(r: dict[str, Any]) -> CallToolResult:
    """A console screenshot answer as MCP content: one image block per console, then the answer as JSON without the
    image data (status, state, delivery). No image (pending, or the console could not capture): the JSON alone."""
    images = [i for i in r.get("images") or [] if isinstance(i, dict) and i.get("data")]
    meta = {**{k: v for k, v in r.items() if k not in ("images", "sent")},
            "images": [{k: v for k, v in i.items() if k != "data"} for i in images]}
    blocks: list[Any] = [ImageContent(type="image", data=str(i["data"]), mime_type=str(i.get("mime") or "image/png")) for i in images]
    blocks.append(TextContent(type="text", text=json.dumps(meta, default=str)))
    return CallToolResult(content=blocks, structured_content=meta)


# ---------------------------------------------------------------------- console control (console-control@1, CONSOLE-CONTROL.md)

CONSOLE_CONTROL_TOOLS = ("console_control_targets", "console_control_state", "console_control_do", "console_control_search", "console_control_focus",
                         "console_control_scroll", "console_control_plugin", "console_control_voice", "console_control_plugin_settings", "console_control_toolbar", "console_control_place",
                         # the UI driver (ui-driver@1): anything on screen by what it says; same argument names as REST /driver/{verb}
                         "console_find", "console_click", "console_type", "console_toggle", "console_pick", "console_scroll", "console_menu", "console_elements",
                         # the reach walker + its CI ratchet (framework/cli/check-console-reach.mjs)
                         "console_reach")
ADDRESS_RE = re.compile(r"^(view|tab|subtab|setting|button|function|plugin|grid|row|step|panel|scroll|toolbar):")


def console_control_runner() -> Callable[[dict[str, Any]], dict[str, Any]]:
    """console-control@1 commands: in the console process through console_control_api (same guards, audit and policy as
    REST); in stdio mode (a local clone) through the console's REST API (AXF_CONSOLE_URL + AXF_TOKEN). A command is the
    /do body; `{"verb": "targets", under, kinds, source}` lists targets."""

    def remote(body: dict[str, Any]) -> dict[str, Any]:
        import urllib.error
        import urllib.parse
        import urllib.request
        base = os.environ.get("AXF_CONSOLE_URL", "https://console.amberxai.com").rstrip("/") + "/api/console-control"
        auth = {"authorization": f"Bearer {os.environ['AXF_TOKEN']}"} if os.environ.get("AXF_TOKEN") else {}
        if body.get("verb") == "driver":
            dv = str(body.get("driverVerb") or "")
            rest = {k: v for k, v in body.items() if k not in ("verb", "driverVerb")}
            if dv == "elements":
                q = urllib.parse.urlencode({k: rest[k] for k in ("in", "role", "to") if rest.get(k)})
                req = urllib.request.Request(f"{base}/driver/elements?{q}", headers=auth)
            else:
                req = urllib.request.Request(f"{base}/driver/{urllib.parse.quote(dv)}", data=json.dumps(rest).encode(), method="POST", headers={"content-type": "application/json", **auth})
        elif body.get("verb") == "voice":
            req = urllib.request.Request(f"{base}/voice", data=json.dumps({"text": body.get("text"), "by": body.get("by"), "to": body.get("to")}).encode(), method="POST",
                                         headers={"content-type": "application/json", **auth})
        elif body.get("verb") == "targets":
            q = urllib.parse.urlencode({k: body[k] for k in ("under", "kinds", "source") if body.get(k)})
            req = urllib.request.Request(f"{base}/targets?{q}", headers=auth)
        else:
            req = urllib.request.Request(f"{base}/do", data=json.dumps(body).encode(), method="POST", headers={"content-type": "application/json", **auth})
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return json.loads(res.read().decode() or "{}")
        except urllib.error.HTTPError as e:
            try:
                return json.loads(e.read().decode() or "{}")
            except ValueError:
                return {"ok": False, "code": "unexpected", "message": f"{e.code} from {base}"}
        except (OSError, ValueError) as e:
            return {"ok": False, "code": "unexpected", "message": f"could not reach {base}: {str(e)[:200]}"}

    def run(body: dict[str, Any]) -> dict[str, Any]:
        try:
            import plugin_services  # noqa: F401 — present only inside the console process
            import console_control_api as api
        except ImportError:
            return remote(body)
        if body.get("verb") == "targets":
            ks = [k for k in str(body.get("kinds") or "").split(",") if k]
            return api.targets(str(body.get("under") or ""), ks or None, str(body.get("source") or "auto"), str(body.get("by") or "mcp"))
        if body.get("verb") == "driver":
            rest = {k: v for k, v in body.items() if k not in ("verb", "driverVerb")}
            return api.driver(str(body.get("driverVerb") or ""), rest, str(body.get("by") or "mcp"))
        if body.get("verb") == "voice":
            return api.voice(str(body.get("text") or ""), str(body.get("by") or "voice"), to=str(body.get("to") or "recent"))
        return api.command(body, str(body.get("by") or "mcp"))

    return run


def _register_console_control_tools(mcp: MCPServer, run: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
    """console_control_* (= CONSOLE_CONTROL_TOOLS): drive every part of the console by address. Reads and navigation are
    read-only (axHub runs them at once); press / set / plugin are writes (veto); a destructive press answers
    confirmation_required until it is sent with confirm=true; a deciding one (approve, deny) is always refused."""
    global _control_run
    _control_run = run

    async def go(body: dict[str, Any]) -> dict[str, Any]:
        body = {k: v for k, v in body.items() if v not in (None, "", {}, [])}
        body.setdefault("by", "mcp")
        r = await anyio.to_thread.run_sync(lambda: run(body))
        if not r.get("ok") and r.get("code") not in ("confirmation_required", "unavailable"):
            raise ToolError(f"{r.get('code', 'unexpected')}: {r.get('message', 'failed')}")
        return r

    @mcp.tool(annotations=READ)
    async def console_control_targets(under: str = "", kinds: str = "", source: Literal["auto", "console", "inventory"] = "auto") -> dict[str, Any]:
        """Every addressable part of the console: screens (view:), tabs, settings, buttons, functions, plugins, grids, rows,
        build steps, panes. `under` = an address to list below ("view:build-orchestrator"); `kinds` = comma list
        ("setting,plugin"). source auto = the open console's live list, else the static inventory (source says which)."""
        return await go({"verb": "targets", "under": under, "kinds": kinds, "source": source})

    @mcp.tool(annotations=READ)
    async def console_control_state(address: str = "") -> dict[str, Any]:
        """Where the open console is (screen, active tabs, scroll, focused row, dialog), or one target's state (a
        setting's value and range, a plugin's on/off and who needs it, a tab row's tab, a grid's selection)."""
        return await go({"verb": "state", "address": address})

    @mcp.tool(annotations=WRITE)
    async def console_control_do(verb: Literal["open", "state", "press", "set", "scroll", "focus", "search", "list", "plugin.enable", "plugin.disable"], address: str = "",
                                 value: Any = None, confirm: bool = False, reason: str = "", scroll_dir: str = "", amount: float = 0, q: str = "", to: str = "recent") -> dict[str, Any]:
        """Any console-control@1 command. address = a full or short address ("setting:axf.display.fontScale",
        "button:save", "view:settings/tab:settings.tabs=plugins"); value = for set / press. A press that deletes answers
        confirmation_required: tell Brett, then send again with confirm=true. Approve / deny are never pressed by a command.
        The answer carries `state` (screen, tabs, scroll, focus) and `policy`. No console open: unavailable + openUrl."""
        body: dict[str, Any] = {"verb": verb, "address": address, "value": value, "reason": reason, "to": to}
        if confirm:
            body["confirm"] = True
        if verb == "scroll":
            body["scroll"] = {"dir": scroll_dir or "down", **({"amount": amount} if amount else {}), **({"to": address} if scroll_dir == "to" else {})}
            if scroll_dir == "to":
                body.pop("address", None)
        if verb == "search":
            body["query"] = {"q": q or str(value or "")}
        return await go(body)

    @mcp.tool(annotations=READ)
    async def console_control_search(q: str, kinds: str = "", limit: int = 20) -> dict[str, Any]:
        """One ranked search over screens, tabs, settings, buttons, plugins, help and everything the open console has
        loaded (grid rows, build steps, UI Review items, chat lines). Each hit has an address: console_control_focus it."""
        return await go({"verb": "search", "query": {"q": q, "kinds": [k for k in kinds.split(",") if k], "limit": limit}})

    @mcp.tool(annotations=NAVIGATE)
    async def console_control_focus(address: str, select: bool = False, expand: bool = False, to: str = "recent") -> dict[str, Any]:
        """Pull a target into focus in the open console: opens its screen and tab, expands its row, scrolls it into
        view and highlights it. A build step: "row:<build id>/step:s3"; a grid row: "grid:<grid>/row:<id>"."""
        return await go({"verb": "focus", "address": address, "options": {k: True for k, v in (("select", select), ("expand", expand)) if v}, "to": to})

    @mcp.tool(annotations=NAVIGATE)
    async def console_control_scroll(dir: Literal["up", "down", "page-up", "page-down", "top", "bottom", "to"] = "down", amount: float = 0, to_address: str = "", address: str = "") -> dict[str, Any]:
        """Scroll the active pane (or the pane of `address`): up / down by `amount` screens (default most of one),
        top / bottom, or to=`to_address`. The answer has the scroll position (fraction, atTop, atBottom)."""
        return await go({"verb": "scroll", "address": address, "scroll": {"dir": dir, **({"amount": amount} if amount else {}), **({"to": to_address} if dir == "to" else {})}})

    @mcp.tool(annotations=WRITE)
    async def console_control_plugin(plugin: str, enabled: bool, force: bool = False, reason: str = "") -> dict[str, Any]:
        """Turn a console plugin on or off (id, folder or name). Core plugins refuse; a plugin another enabled one needs
        refuses unless force. The answer names the effects: who stops working, what it needs that is off."""
        return await go({"verb": "plugin.enable" if enabled else "plugin.disable", "address": plugin, "reason": reason, **({"options": {"force": True}} if force else {})})

    @mcp.tool(annotations=WRITE)
    async def console_control_toolbar(toolbar: str = "", button: str = "", value: Any = None, confirm: bool = False, open: bool = False, view: str = "", reason: str = "", to: str = "recent") -> dict[str, Any]:
        """Page toolbars (page-toolbar@1). No toolbar: list every toolbar the open console shows (view= one page), each with
        its buttons. toolbar=<settings id> (gate.auto-lander): its state (look, buttons with enabled / visible / pressed /
        badge / action / inMore). With button=<id>: press that button (value = its argument); a destructive button answers
        confirmation_required until confirm=true. open=true brings the toolbar onto the screen. Same as
        GET /api/console-control/toolbars[/<id>], POST …/toolbars/<id>/press and `axf console toolbar list|get|press`."""
        import console_control as cc  # noqa: PLC0415 — the same module REST uses
        if not toolbar:
            return await go({"verb": "targets", "under": f"view:{view}" if view else "", "kinds": cc.TOOLBAR_KIND, "source": "console"})
        try:
            address = cc.toolbar_button_address(toolbar, button) if button else cc.toolbar_address(toolbar)
        except cc.ControlError as e:
            raise ToolError(f"{e.code}: {e.message}") from e
        if button:
            return await go({"verb": "press", "address": address, **({"value": value} if value is not None else {}), **({"confirm": True} if confirm else {}), "reason": reason, "to": to})
        if open:
            return await go({"verb": "open", "address": address, "reason": reason, "to": to})
        return await go({"verb": "state", "address": address, "to": to})

    @mcp.tool(annotations=NAVIGATE)
    async def console_control_place(restore: bool = False, source: Literal["", "loaded", "saved"] = "", reason: str = "", to: str = "recent") -> dict[str, Any]:
        """The console's place: the screen, tabs, selection and scroll offsets it keeps so a reload, a pull-down refresh
        or a pushed console refresh comes back where Brett was. With no argument: read it (state.saved = what is kept,
        state.loaded = what this page load found, state.now = what is on screen, state.restoring = a restore still
        running). restore=true puts it back (source: `loaded` = where he was before the last reload, the default when
        there is one; `saved` = the one kept since). Same as GET /api/console-control/place, POST …/place/restore
        and `axf console place get|restore`."""
        import console_control as cc  # noqa: PLC0415 — the same module REST uses
        try:
            cmd = cc.place_command(restore, source)
        except cc.ControlError as e:
            raise ToolError(f"{e.code}: {e.message}") from e
        return await go({**cmd, **({"reason": reason} if restore else {}), "to": to})

    @mcp.tool(annotations=WRITE)
    async def console_control_plugin_settings(plugin: str, open: bool = False, set: dict[str, Any] | None = None, enabled: bool | None = None, reason: str = "", to: str = "recent") -> dict[str, Any]:
        """One console plugin's settings (id, folder or name): with no other argument, its Settings → Plugins sub-tab,
        the gear on its screen, on/off and every setting in the tab. open=true opens that sub-tab in the open console
        (the same as pressing the plugin's settings gear); set={key: value} changes settings in it; enabled turns the
        plugin on or off. Same as GET /api/console-control/plugins/<id>/settings and `axf console plugin-settings`."""
        import console_control as cc  # noqa: PLC0415 — the same module REST uses (reads the static inventory)
        try:
            st = cc.plugin_settings_state(plugin)
        except cc.ControlError as e:
            raise ToolError(f"{e.code}: {e.message}") from e
        done: list[dict[str, Any]] = []
        if enabled is not None:
            done.append(await go({"verb": "plugin.enable" if enabled else "plugin.disable", "address": plugin, "reason": reason}))
        for key, value in (set or {}).items():
            spec = next((x for x in st.get("settings") or [] if x.get("key") == key or x.get("address") == key), None)
            if spec is None:
                raise ToolError(f"not_found: {st.get('label')} has no setting {key}")
            done.append(await go({"verb": "set", "address": spec["address"], "value": value, "reason": reason, "to": to}))
        if open:
            if not st.get("tab"):
                raise ToolError(f"not_found: {st.get('label')} has no settings sub-tab")
            done.append(await go({"verb": "open", "address": st["tab"]["address"], "to": to}))
        return {**st, **({"done": done} if done else {})}

    # ---- the UI driver (ui-driver@1, CONSOLE-CONTROL.md → The UI driver): same argument names as REST /driver/{verb}

    async def drive(verb: str, body: dict[str, Any]) -> dict[str, Any]:
        body = {k: v for k, v in body.items() if v not in (None, "", {}, []) or (k == "value" and v == "")}
        if body.get("nth") == 0:
            body.pop("nth")
        body.setdefault("by", "mcp")
        r = await anyio.to_thread.run_sync(lambda: run({"verb": "driver", "driverVerb": verb, **body}))
        if not r.get("ok") and r.get("code") not in ("confirmation_required", "unavailable", "not_found", "ambiguous", "denied", "validation", "not_implemented"):
            raise ToolError(f"{r.get('code', 'unexpected')}: {r.get('message', 'failed')}")
        return r

    @mcp.tool(annotations=READ)
    async def console_find(query: str = "", role: str = "", within: str = "", nth: int = 0, target: str = "", limit: int = 0, to: str = "recent") -> dict[str, Any]:
        """Find what is on screen in the open console by what it says: buttons, fields, switches, tabs, menu items, rows,
        banner chips, anywhere (page, banners, toolbars, dialogs, menus). query = its text, label or aria-label; role =
        button / field / switch / tab / …; within = a scope or its label ("dialog", "toolbar", "systems check"). Answers
        every match best first, each with `ref` (use it in the next call), `can` (verbs it takes) and `drivable`."""
        return await drive("find", {"query": query, "role": role, "in": within, "nth": nth or None, "target": target, "options": {"limit": limit} if limit else None, "to": to})

    @mcp.tool(annotations=WRITE)
    async def console_click(query: str = "", role: str = "", within: str = "", nth: int = 0, target: str = "", ref: str = "", confirm: str = "", reason: str = "", to: str = "recent") -> dict[str, Any]:
        """Click anything on screen by what it says ("Save", within "dialog"). Acts like a person (pointer, mouse, click).
        Answers `changes` (screen now, dialog opened, value now). A delete / reset answers confirmation_required with a
        `confirm` token: tell Brett, then send again with that token. Approve / deny are never clicked by a command."""
        return await drive("click", {"query": query, "role": role, "in": within, "nth": nth or None, "target": target, "ref": ref, "confirm": confirm, "reason": reason, "to": to})

    @mcp.tool(annotations=WRITE)
    async def console_type(query: str, value: str, within: str = "", role: str = "", nth: int = 0, ref: str = "", clear: bool = True, submit: bool = False, reason: str = "", to: str = "recent") -> dict[str, Any]:
        """Type `value` into a field named by its label, placeholder or aria-label ("Build name", "Search builds").
        clear=false appends; submit=true presses Enter after. Secret fields are never typed into."""
        return await drive("type", {"query": query, "value": value, "in": within, "role": role, "nth": nth or None, "ref": ref, "options": {"clear": clear, "submit": submit}, "reason": reason, "to": to})

    @mcp.tool(annotations=WRITE)
    async def console_toggle(query: str, value: Literal["on", "off", "toggle"] = "toggle", within: str = "", nth: int = 0, ref: str = "", reason: str = "", to: str = "recent") -> dict[str, Any]:
        """Turn a switch or checkbox on or off by its label ("Dark mode"). Already there answers changed=false."""
        return await drive("toggle", {"query": query, "value": value, "in": within, "nth": nth or None, "ref": ref, "reason": reason, "to": to})

    @mcp.tool(annotations=WRITE)
    async def console_pick(query: str, value: str, within: str = "", nth: int = 0, ref: str = "", confirm: str = "", reason: str = "", to: str = "recent") -> dict[str, Any]:
        """Pick an option in a select, dropdown, tab row, radio group or menu by its label ("Model" → "Opus"). A closed
        dropdown is opened first. No single option matching answers validation with the option labels."""
        return await drive("pick", {"query": query, "value": value, "in": within, "nth": nth or None, "ref": ref, "confirm": confirm, "reason": reason, "to": to})

    @mcp.tool(annotations=NAVIGATE)
    async def console_scroll(dir: Literal["up", "down", "page-up", "page-down", "top", "bottom", "to"] = "down", amount: float = 0, query: str = "", within: str = "", ref: str = "", to: str = "recent") -> dict[str, Any]:
        """Scroll the pane an element is in (query names it), or the page; dir=to brings the element into view."""
        return await drive("scroll", {"scroll": {"dir": dir, **({"amount": amount} if amount else {})}, "query": query, "in": within, "ref": ref, "to": to})

    @mcp.tool(annotations=NAVIGATE)
    async def console_menu(query: str, menu: Literal["", "popup", "context"] = "", within: str = "", nth: int = 0, ref: str = "", to: str = "recent") -> dict[str, Any]:
        """Open an element's menu: its own popup (a More / ⋯ button) or its context menu (menu="context", what a
        right-click opens). Answers `menu.items`: then console_click an item with within="menu"."""
        return await drive("menu", {"query": query, "menu": menu, "in": within, "nth": nth or None, "ref": ref, "to": to})

    @mcp.tool(annotations=READ)
    async def console_elements(within: str = "", role: str = "", to: str = "recent") -> dict[str, Any]:
        """What can be pressed on screen now ("what can I press here"): every visible interactive element with its role,
        names, scope, state and `ref`; narrowed by within (a scope or its label) and role."""
        return await drive("elements", {"in": within, "role": role, "to": to})

    @mcp.tool(annotations=READ)
    async def console_reach(walk: bool = False, only: str = "", limit: int = 0) -> dict[str, Any]:
        """Can every part of the console be reached by voice? The reach walker's counts (unreachable, unlabeled,
        outranked, ambiguous, screens that did not open) against the CI baseline, with the top findings. walk=false
        reads the last walk; walk=true walks the built console now (minutes; only = an address prefix, limit = screens).
        Same as `axf console reach` and REST /api/console-control/reach."""
        import console_control_api as api
        r = await anyio.to_thread.run_sync(lambda: api.reach(walk, only, limit))
        if not r.get("ok") and not r.get("counts") and r.get("code") != "unavailable":
            raise ToolError(f"{r.get('code', 'unexpected')}: {r.get('message', 'failed')}")
        return r

    @mcp.tool(annotations=WRITE)
    async def console_control_voice(text: str, to: str = "recent") -> dict[str, Any]:
        """What Brett said to AmberX about the console ("scroll down", "open plugins settings", "find <x>", "show step 3
        of <build>", "disable plugin <y>", "press <button>", "set <setting> to <v>"): mapped to one console-control
        command, run, and answered with `say` (speak it back) plus the command and the console's state."""
        r = await anyio.to_thread.run_sync(lambda: run({"verb": "voice", "text": text, "to": to, "by": "voice"}))
        if not r.get("ok") and r.get("code") not in ("confirmation_required", "unavailable", "not_found", "invalid"):
            raise ToolError(f"{r.get('code', 'unexpected')}: {r.get('message', 'failed')}")
        return r


def follow_call(op: str, args: dict[str, Any]) -> dict[str, Any]:
    """Follow Amber through its capability when the console runs; in stdio mode (a local clone) through the console's
    REST API (AXF_CONSOLE_URL + AXF_TOKEN), since only the console knows Brett's open browser tabs."""
    try:
        import plugin_services  # the console's registry (absent in stdio mode)
    except ImportError:
        plugin_services = None  # type: ignore[assignment]
    if plugin_services is not None:
        if not any(s["name"] == "follow-amber@1" for s in plugin_services.available()):
            return {"ok": False, "code": "not_implemented", "message": "no plugin provides follow-amber@1 (the Follow Amber plugin)"}
        svc = plugin_services.get("follow-amber@1")
        if svc is None:
            return {"ok": False, "code": "not_implemented", "message": "the Follow Amber plugin is turned off (Settings → Plugins)"}
        if op == "state":
            return {"ok": True, **svc.state()}
        if op == "phone":  # the paired phone follows too (console_show with an address); a no-op without one
            return {"ok": True, "phone": svc.phone(str(args.get("address") or ""), "amber (mcp)") if hasattr(svc, "phone") else None}
        return svc.show(str(args.get("target") or ""), "", str(args.get("highlight") or ""), str(args.get("say") or ""), str(args.get("to") or "recent"), "amber (mcp)", focus=str(args.get("focus") or ""))
    import urllib.error
    import urllib.request
    base = os.environ.get("AXF_CONSOLE_URL", "https://console.amberxai.com").rstrip("/") + "/api/plugins/follow-amber/"  # axf-plugin:follow-amber
    auth = {"authorization": f"Bearer {os.environ['AXF_TOKEN']}"} if os.environ.get("AXF_TOKEN") else {}
    if op == "phone":  # stdio mode: the console's own show already covers the phone
        return {"ok": True, "phone": None}
    req = (urllib.request.Request(base + "state", headers=auth) if op == "state" else
           urllib.request.Request(base + "show", data=json.dumps({**args, "by": "amber (mcp)"}).encode(), method="POST", headers={"content-type": "application/json", **auth}))
    try:
        with urllib.request.urlopen(req, timeout=75) as res:
            return json.loads(res.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        return {"ok": False, "code": "unexpected", "message": f"{e.code} from {base}"}
    except (OSError, ValueError) as e:
        return {"ok": False, "code": "unexpected", "message": f"could not reach {base}: {str(e)[:200]}"}


def _watch_calls(mcp: MCPServer, on_call: Callable[[str, str, dict[str, Any], bool, str, int], None]) -> None:
    """Tell `on_call` about every tool call (who, which tool, its arguments, ok or the error, how long). Wraps the tool
    manager, so it sees exactly what MCPServer.call_tool runs; a failing listener never fails the call."""
    tm = mcp._tool_manager  # noqa: SLF001
    inner = tm.call_tool

    async def call_tool(name: str, arguments: dict[str, Any], *a: Any, **kw: Any) -> Any:
        t0, ok, err = time.monotonic(), True, ""
        try:
            return await inner(name, arguments, *a, **kw)
        except Exception as e:
            ok, err = False, str(e)[:200]
            raise
        finally:
            try:
                on_call(CALLER.get(), name, dict(arguments or {}), ok, err, int((time.monotonic() - t0) * 1000))
            except Exception:  # noqa: BLE001
                pass

    tm.call_tool = call_tool  # type: ignore[method-assign]


def _register_session_tools(mcp: MCPServer, notes: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
    """console_session_note: a Claude session (claude.ai chat or voice, Claude Code) posts what it is saying or doing as
    one short line into its own mirror feed, which Brett watches in the Terminal's sessions nav (My sessions)."""

    @mcp.tool(annotations=WRITE)
    async def console_session_note(text: str, session: str, source: Literal["claude-ai-text", "claude-ai-voice", "claude-code", "agent", "other"] = "claude-ai-text",
                                   agent: str = "", url: str = "", title: str = "", model: str = "") -> dict[str, Any]:
        """Post one short line (what you are saying or doing right now) into your own session's live mirror in Brett's
        Dev Console (Terminal → sessions nav → My sessions). `session` = your chat's name, the same every time (e.g. the
        thread name); `url` = this chat's https://claude.ai/chat/… link when you know it (Jump in opens it); `agent` = the
        agent you speak as (agent-pick). Call it when you act: before an axHub call, a build, or a long answer. Free: no
        tokens are spent on the console's side."""
        line = {k: v for k, v in {"text": text, "session": session, "source": source, "agent": agent, "url": url, "title": title, "model": model}.items() if v}
        r = await anyio.to_thread.run_sync(lambda: notes(line))
        if not r.get("ok"):
            raise ToolError(str(r.get("error") or "could not post the note"))
        return r


def session_note_runner() -> Callable[[dict[str, Any]], dict[str, Any]]:
    """console_session_note through capability axf.session-feed@1 (the Terminal plugin) when the console runs. A local
    stdio clone has no session feed: the tool says so (chat sessions reach the console's /mcp through axHub)."""

    def run(line: dict[str, Any]) -> dict[str, Any]:
        try:
            import plugin_services  # the console's registry (absent in stdio mode)
        except ImportError:
            return {"ok": False, "error": "no session feed here: console_session_note works on the console's /mcp (through axHub), not a local stdio clone"}
        svc = plugin_services.get("axf.session-feed@1")
        if svc is None:
            return {"ok": False, "error": "no plugin provides axf.session-feed@1 (the Terminal plugin is off or not installed)"}
        try:
            text, session = line.pop("text"), line.pop("session")
            return svc.note(session, text, **line)
        except (KeyError, ValueError) as e:
            return {"ok": False, "error": str(e)}

    return run


def feed_recorder() -> Callable[[str, str, dict[str, Any], bool, str, int], None]:
    """Every console MCP tool call into its caller's mirror feed (axf.session-feed@1), when the Terminal plugin is on."""

    def rec(caller: str, tool: str, args: dict[str, Any], ok: bool, err: str, ms: int) -> None:
        import plugin_services
        svc = plugin_services.get("axf.session-feed@1")
        if svc is not None:
            svc.record_call(caller, tool, args, ok, err, ms)

    return rec


def console_runner(root: Path) -> Callable[[dict[str, Any]], dict[str, Any]]:
    """Console commands through the capability when the console runs (its open consoles are there); in stdio mode
    (a local clone) they are sent to the console itself: AXF_CONSOLE_URL (default https://console.amberxai.com) with
    AXF_TOKEN, since only the console knows Brett's open browser tabs."""

    def remote(command: dict[str, Any]) -> dict[str, Any]:
        import urllib.error
        import urllib.request
        url = os.environ.get("AXF_CONSOLE_URL", "https://console.amberxai.com").rstrip("/") + "/api/console"
        req = urllib.request.Request(url, data=json.dumps({"$axf": "control@1", **command}).encode(), method="POST",
                                     headers={"content-type": "application/json", **({"authorization": f"Bearer {os.environ['AXF_TOKEN']}"} if os.environ.get("AXF_TOKEN") else {})})
        try:
            with urllib.request.urlopen(req, timeout=90) as res:  # a queued command waits up to a minute for a console
                return json.loads(res.read().decode() or "{}")
        except urllib.error.HTTPError as e:
            try:
                return json.loads(e.read().decode() or "{}")
            except ValueError:
                return {"ok": False, "code": "unexpected", "message": f"{e.code} from {url}"}
        except (OSError, ValueError) as e:
            return {"ok": False, "code": "unexpected", "message": f"could not reach {url}: {str(e)[:200]}"}

    def run(command: dict[str, Any]) -> dict[str, Any]:
        try:
            import plugin_services  # the console's registry (absent in stdio mode)
        except ImportError:
            return remote(command)
        if any(s["name"] == "console-commands@1" for s in plugin_services.available()):
            svc = plugin_services.get("console-commands@1")
            if svc is None:
                return {"ok": False, "code": "not_implemented", "message": "the Console commands plugin is turned off (Settings → Plugins)"}
            return svc.run(command, ["*"], str(command.get("by") or "mcp"))
        return {"ok": False, "code": "not_implemented", "message": "no plugin provides console-commands@1 (the Console commands plugin)"}

    return run


def control_runner(root: Path) -> Callable[[dict[str, Any]], dict[str, Any]]:
    """control@1 through the capability: the console's enabled provider (plugin_services) when the console runs, else
    (stdio against a clone) the runner of the plugin whose plugin.json provides service:control@1."""

    def local(command: dict[str, Any]) -> dict[str, Any]:
        for pj in sorted((root / "apps" / "console-web" / "plugins").glob("*/plugin.json")):
            try:
                m = json.loads(pj.read_text())
            except (OSError, ValueError):
                continue
            runner = pj.parent / "control.mjs"
            if "service:control@1" in (m.get("provides") or []) and runner.exists():
                p = subprocess.run(["node", str(runner), "run"], input=json.dumps({"command": command, "grants": ["*"], "by": command.get("by", "mcp")}),
                                   cwd=root, capture_output=True, text=True, timeout=120)
                lines = p.stdout.strip().splitlines()
                try:
                    return json.loads(lines[-1]) if lines else {"ok": False, "code": "unexpected", "message": p.stderr.strip()[-600:] or "no output"}
                except json.JSONDecodeError:
                    return {"ok": False, "code": "unexpected", "message": (p.stderr or p.stdout).strip()[-600:]}
        return {"ok": False, "code": "not_implemented", "message": "no plugin provides control@1 (the Token control plugin)"}

    def run(command: dict[str, Any]) -> dict[str, Any]:
        try:
            import plugin_services  # the console's registry (absent in stdio mode)
        except ImportError:
            return local(command)
        if any(s["name"] == "control@1" for s in plugin_services.available()):
            svc = plugin_services.get("control@1")
            if svc is None:
                return {"ok": False, "code": "not_implemented", "message": "the Token control plugin is turned off (Settings → Plugins)"}
            return svc.run(command, ["*"], str(command.get("by") or "mcp"))
        return local(command)

    return run


# ---------------------------------------------------------------------- stdio (local clone)

def _local_call(root: Path) -> Call:
    rpc = root / "framework" / "cli" / "engine-rpc.mjs"

    def call(op: str, **args: Any) -> dict[str, Any]:
        p = subprocess.run(["node", str(rpc), op, json.dumps(args)], cwd=root, capture_output=True, text=True, timeout=600)
        lines = p.stdout.strip().splitlines()
        try:
            return json.loads(lines[-1]) if lines else {"ok": False, "error": p.stderr.strip()[-800:] or "no output"}
        except json.JSONDecodeError:
            return {"ok": False, "error": (p.stderr or p.stdout).strip()[-800:]}

    return call


if __name__ == "__main__":
    root = Path(os.environ.get("AXF_ROOT", Path(__file__).resolve().parents[3])).resolve()
    if not (root / "framework" / "cli" / "engine-rpc.mjs").exists():
        sys.exit(f"AXF_ROOT {root} is not an AmberX AXF checkout")
    build_server(_local_call(root), control=control_runner(root), console=console_runner(root), notes=session_note_runner()).run()
