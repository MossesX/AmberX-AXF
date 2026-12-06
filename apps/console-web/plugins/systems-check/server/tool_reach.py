"""Tools never fall off silently (axf.health@1 check `tool-reach`, "axHub lists every console tool").

Dec 5 2026: the console's MCP served more tools than axHub listed for `axf-console` (the hub's list stopped at 500), so
the typed tools at the end of the list (plan_studio_2_build, plan_studio_2_add, gate_auto_lander_settings_set) answered
"The service axf-console has no tool ...". The only route left was the general door (plugin_run), which asked Brett to
approve every send-to-build. Nothing said so anywhere.

The check counts the tools the console's own MCP server serves, reads what axHub lists for the service (describe_service:
`listed` when the hub reports it, else `total`, else the number of tools in the answer; `reported` is kept when present)
and compares names:

  ok      axHub lists every tool the console serves, and every sample tool the console serves is one of them
  error   the console serves tools axHub doesn't list (how many, which, since when), or a sample tool is not callable
  unknown axHub or the console's MCP server can't be read right now (the axHub connection check owns "hub is down")

A sample tool counts only while the console itself serves it: a tool the console no longer has is not axHub's to list.
The sample tools are never called (they write); "callable" means the hub knows the tool under the service.

Red is one banner item and one phone alert: the monitor's own push (`system:tool-reach`, once per red episode, closed
when it is green again), declared as type `systems-check.tool-reach` in the plugin's notify.json.

Auto fix asks axHub to read the service's tool list again (describe_service with `refresh: true`; a hub that doesn't know
the flag still re-reads a list older than its cache time) and measures again. It reads only, so it needs no approval.

The last measurement and since when tools have been missing are kept in `tool-reach.json` in the plugin's dataDir.
"""
from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import axf_framework  # noqa: F401 — framework/python on sys.path
from axf_server import github_hub, storage

import console_context as cx

from . import store

CHECK_ID = "tool-reach"
SERVICE = "axf-console"
# Tools that fell off the hub's list on Dec 5 2026: checked by name on every run, so a cut is seen even when the counts agree.
SAMPLE_TOOLS = ("plan_studio_2_build", "plan_studio_2_add", "gate_auto_lander_settings_set")
BREAKS = ("A tool axHub doesn't list can't be called directly: it only runs through the general door (plugin_run), "
          "which can ask you to approve each call instead of a veto countdown.")
DESCRIBE_CHUNK = 30    # describe_service takes at most 30 exact tool names per call
MAX_LOOKUPS = 40       # by-name lookups per run when the hub's answer doesn't carry every name (1200 tools)
MAX_NAMES = 12         # tool names shown on the banner item (the route returns them all)
CACHE_S = 60           # the route answers from the last measurement for this long
STATE_FILE = "tool-reach.json"

Describe = Callable[[dict[str, Any]], dict[str, Any]]

_lock = threading.Lock()
_link: github_hub.HubLink | None = None


class ReachError(Exception):
    """axHub or the console's MCP server couldn't be read: the check answers unknown, never red."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _when(iso: Any) -> str:
    s = str(iso or "")
    try:
        return datetime.strptime(s[:19], "%Y-%m-%dT%H:%M:%S").strftime("%b %-d %H:%M UTC")
    except ValueError:
        return s[:40]


def _int(v: Any) -> int | None:
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


# ---------------------------------------------------------------- the two sides

def served_tools() -> list[str] | None:
    """Every tool name the console's MCP server serves right now, or None when it isn't up (tests, early start)."""
    mcp = getattr(cx, "mcp_server", None)
    if mcp is None:
        return None
    try:
        return sorted({str(t.name) for t in mcp._tool_manager.list_tools()})  # noqa: SLF001 — the same list tools/list answers from
    except Exception:  # noqa: BLE001 — an MCP server that can't be read is "unknown", not a crash of the monitor
        return None


def hub_link() -> github_hub.HubLink:
    global _link
    if _link is None:
        _link = github_hub.HubLink.from_env(client_name="axf-console-tool-reach")
    return _link


def configured() -> bool:
    return hub_link().configured()


def hub_describe(arguments: dict[str, Any], timeout: float = 30) -> dict[str, Any]:
    """axHub's describe_service meta-tool with the console's hub token: the answer as a dict, or ReachError."""
    link = hub_link()
    res: dict[str, Any] = {}
    try:
        for attempt in (0, 1):
            sid = link._session(timeout)  # noqa: SLF001 — HubLink.call only reaches the hub's `call` tool
            try:
                res, _ = link._rpc(sid, "tools/call", {"name": "describe_service", "arguments": arguments}, timeout)  # noqa: SLF001
                break
            except github_hub._SessionGone:  # noqa: SLF001 — the hub restarted: one new session, then give up
                with link._lock:  # noqa: SLF001
                    link._sid = None  # noqa: SLF001
                if attempt:
                    raise ReachError("axHub keeps dropping the session") from None
    except github_hub.HubError as e:
        raise ReachError(str(e)[:200]) from None
    text = "\n".join(c.get("text", "") for c in res.get("content", []) if isinstance(c, dict))
    try:
        doc = json.loads(text or "{}")
    except ValueError:
        raise ReachError("axHub's describe_service answer isn't JSON") from None
    if res.get("isError") or not isinstance(doc, dict):
        err = doc.get("error") if isinstance(doc, dict) else None
        raise ReachError(str((err or {}).get("message") if isinstance(err, dict) else text or "axHub error")[:200])
    return doc


def _names(doc: dict[str, Any]) -> set[str]:
    return {str(t["name"]) for t in doc.get("tools") or [] if isinstance(t, dict) and t.get("name")}


# ---------------------------------------------------------------- measure (pure: the tests pass a fake describe)

def measure(served: list[str], describe: Describe, *, service: str = SERVICE, samples: tuple[str, ...] = SAMPLE_TOOLS,
            now: Callable[[], str] = _now_iso) -> dict[str, Any]:
    """Compare what the console serves with what axHub lists for `service`.

    → {served, listed, reported, missing: [names], missingCount, samples: {name: listed | missing | not-served},
       checkedAt, ok}. Raises ReachError when the hub can't be read."""
    doc = describe({"service": service})
    known = _names(doc)
    listed = _int(doc.get("listed"))
    if listed is None:
        listed = _int(doc.get("total"))
    if listed is None:
        listed = len(known)
    served_set = set(served)
    if len(known) < listed:
        # The answer is a page of a longer list: look the rest up by name (any paging scheme), 30 names per call.
        todo = sorted(served_set - known)
        for i in range(0, min(len(todo), DESCRIBE_CHUNK * MAX_LOOKUPS), DESCRIBE_CHUNK):
            known |= _names(describe({"service": service, "tools": todo[i:i + DESCRIBE_CHUNK]}))
        if len(todo) > DESCRIBE_CHUNK * MAX_LOOKUPS:
            known |= set(todo[DESCRIBE_CHUNK * MAX_LOOKUPS:])  # not looked up: never reported missing on a guess
    missing = sorted(served_set - known)
    state = {s: ("not-served" if s not in served_set else "listed" if s in known else "missing") for s in samples}
    count = max(len(missing), len(served) - listed)
    out: dict[str, Any] = {"served": len(served), "listed": listed, "missing": missing, "missingCount": max(0, count),
                           "samples": state, "checkedAt": now(), "ok": count <= 0}
    reported = _int(doc.get("reported"))
    if reported is not None:
        out["reported"] = reported
    if doc.get("toolsStale"):
        out["stale"] = True  # the hub couldn't reach the console and answered from its cache
    return out


def judge(m: dict[str, Any] | None, why: str = "") -> dict[str, Any]:
    """Pure: the probe answer from a measurement (None = couldn't measure; `why` says what failed)."""
    if m is None:
        return {"status": "unknown", "summary": f"Couldn't compare the console's tools with axHub's list: {why or 'no answer'}."}
    n, served, listed = int(m["missingCount"]), int(m["served"]), int(m["listed"])
    if n <= 0:
        extra = f" (axHub lists {listed})" if listed != served else ""
        return {"status": "ok", "summary": f"axHub lists all {served} tools the console serves{extra}."}
    since = f" since {_when(m['since'])}" if m.get("since") else ""
    summary = (f"{n} console tool{'s are' if n != 1 else ' is'} missing from axHub{since}: the console serves {served}, "
               f"axHub lists {listed}. The missing ones can't be called directly.")
    down = [s for s, st in (m.get("samples") or {}).items() if st == "missing"]
    names = list(m.get("missing") or [])
    details = []
    if down:
        details.append("Not callable through axHub: " + ", ".join(down))
    if names:
        shown = ", ".join(names[:MAX_NAMES])
        details.append(f"Missing: {shown}" + (f" … and {len(names) - MAX_NAMES} more" if len(names) > MAX_NAMES else ""))
    else:
        details.append("axHub's count is lower than the console's, but it didn't say which tools it left out.")
    if m.get("reported") is not None:
        details.append(f"The console reported {m['reported']} tools to axHub; axHub kept {listed}.")
    if m.get("stale"):
        details.append("axHub answered from its saved list: it couldn't reach the console's MCP when it last looked.")
    return {"status": "error", "summary": summary, "details": details, "missing": n}


# ---------------------------------------------------------------- state: the last measurement, missing since when

def _state_path() -> Path:
    return store.data_dir() / STATE_FILE


def load() -> dict[str, Any] | None:
    raw = storage.read_json(_state_path(), None)
    return raw if isinstance(raw, dict) and isinstance(raw.get("missing"), list) else None


def _remember(m: dict[str, Any]) -> dict[str, Any]:
    """Stamp `since` (the first measurement of this episode that had tools missing) and save the measurement."""
    with _lock:
        prev = load() or {}
        if not m["ok"]:
            m["since"] = prev.get("since") if prev.get("since") and not prev.get("ok", True) else m["checkedAt"]
        try:
            storage.write_json(_state_path(), {"$axf": "systems-check-tool-reach@1", **m}, indent=1)
        except OSError:
            pass
    return m


def check(served: Callable[[], list[str] | None] = served_tools, describe: Describe = hub_describe) -> dict[str, Any]:
    """Measure now and remember it. Raises ReachError when either side can't be read."""
    names = served()
    if names is None:
        raise ReachError("the console's MCP server isn't up")
    return _remember(measure(names, describe))


def run(served: Callable[[], list[str] | None] = served_tools, describe: Describe = hub_describe) -> dict[str, Any]:
    """The health@1 probe."""
    try:
        return judge(check(served, describe))
    except ReachError as e:
        return judge(None, str(e))


def refresh(served: Callable[[], list[str] | None] = served_tools, describe: Describe = hub_describe) -> dict[str, Any]:
    """The auto fix: ask axHub to read the service's tool list again, then measure again."""
    try:
        try:
            describe({"service": SERVICE, "refresh": True})
        except ReachError:
            describe({"service": SERVICE})  # a hub that refuses the flag still re-reads a list past its cache time
        m = check(served, describe)
    except ReachError as e:
        return {"state": "failed", "message": f"Couldn't ask axHub to read the console's tool list again: {e}"}
    if m["ok"]:
        return {"state": "done", "message": f"axHub read the list again and now lists all {m['served']} console tools."}
    n = m["missingCount"]
    return {"state": "failed", "message": f"axHub read the list again and still leaves out {n} tool{'s' if n != 1 else ''} "
                                          f"(console {m['served']}, axHub {m['listed']}). The hub itself cuts the list: it needs the paging fix."}


def report(force: bool = False, served: Callable[[], list[str] | None] = served_tools, describe: Describe = hub_describe,
           clock: Callable[[], float] = time.time) -> dict[str, Any]:
    """GET tool-reach: {served, listed, missing, checkedAt, …}. Answers from the last measurement while it is under a
    minute old; when a side can't be read it answers what is known (served count, the last saved list) with `error`."""
    last = load()
    if last and not force:
        try:
            age = clock() - datetime.strptime(str(last.get("checkedAt"))[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp()
        except ValueError:
            age = CACHE_S
        if 0 <= age < CACHE_S:
            return _public(last)
    if not configured() and describe is hub_describe:
        return _unknown(last, served(), "axHub isn't connected here (no AXHUB_TOKEN)")
    try:
        return _public(check(served, describe))
    except ReachError as e:
        return _unknown(last, served(), str(e))


def _public(m: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in m.items() if k != "$axf"}


def _unknown(last: dict[str, Any] | None, names: list[str] | None, why: str) -> dict[str, Any]:
    out = _public(last) if last else {"listed": None, "missing": [], "missingCount": 0, "samples": {}, "checkedAt": None}
    out.update(served=len(names) if names is not None else out.get("served"), ok=None, error=why[:200])
    return out


def register(reg: Any, owner: str, probe: Callable[[], dict[str, Any]] = run, fix: Callable[[], dict[str, Any]] = refresh,
             when: Callable[[], bool] | None = None) -> str:
    return reg.register({"id": CHECK_ID, "label": "axHub lists every console tool", "service": "axhub", "order": 63,
                         "when": when or (lambda: configured() and getattr(cx, "mcp_server", None) is not None),
                         "run": probe, "breaks": BREAKS,
                         "autoFix": {"label": "Ask axHub to read the console's tool list again", "run": fix},
                         "links": [{"label": "axHub services", "url": "https://axhub.amberxai.com/#/services"}],
                         "instructions": ["Auto fix asks axHub to read the console's tool list again and compares the two lists again.",
                                          "Still red afterwards? The hub cuts the list itself: update axHub to a version that pages a service's tool list, then Check again.",
                                          "Until it is green, the missing tools only run through plugin_run (the general door)."]}, owner)
