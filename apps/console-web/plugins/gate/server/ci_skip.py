"""The CI skip gate in the console (ci-skip@1, main-hold@1; framework/spec/CI-SKIP.md, MAIN-HOLD.md). Brett, Nov 28 2026:
"a gate/rule that decides when a build may merge without CI", "after a CI skip, nothing new builds or lands until main
is green again", "if main goes red after a skip, fix forward with a Fable session".

Routes, mounted by routes.py under /api/plugins/gate (each path is written in full here: the command scanner reads
the decorators, so plugin-commands@1 plans the same URL the server answers):

  GET  ci-skip/skips [?state=waiting&build&limit]   the skip records (ci-skip-record@1), newest first, each with `decision`
                                            ('approved' | 'declined' | ''), `needsDecision` and `superseded`
  GET  ci-skip/hold                                 the hold on main (main-hold@1) with `holding`, `needsHand` and one line
  POST ci-skip/decide {id, decision: approve|deny}  personOnly: Brett's own signed-in click. The console token, sessions,
                                            agents, MCP, the CLI and voice are refused (403, personOnly: true)
  GET  ci-skip/rules                                the `ciSkip` section of the gate rule set (gate-rule-set@1)

The lander writes the records and reads the answer (deploy/lander/ci-skip.mjs `decisionOf`: the record's `decision`);
the hold's driver writes the hold (framework/cli/main-hold.mjs). This file reads both through server/data_store.py
(keys `ci-skip/skips/<id>.json` and `ci-skip/main-hold.json`) and writes one thing only: a person's answer on a record.

Systems check (axf.health@1, `ensure`):
  gate-ci-skip-main      red while main is red after a CI skip: what broke, since when; Fix opens the fix-forward
                         session (starts it when none is on it). Amber when CI on main has not answered for WATCH_MIN.
  gate-ci-skip-waiting   amber while a skip waits for Brett's decision: the build, the rule and its reasons.
Alerts (notify.json): `gate:ci-skip-main-red` and `gate:ci-skip-ask:<id>`; both resolve by themselves. The checks are
registered with push off, so each is one push, never two.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

router = APIRouter()
ROOT = Path(__file__).resolve().parents[5]
HOLD_CLI = ROOT / "framework" / "cli" / "main-hold.mjs"
CAPABILITY = "axf.health@1"
OWNER = "gate"
SOURCE = "gate"
MAIN_CHECK_ID = "gate-ci-skip-main"
WAITING_CHECK_ID = "gate-ci-skip-waiting"
MAIN_RED_KEY = "gate:ci-skip-main-red"
ASK_PREFIX = "gate:ci-skip-ask:"
LINK = "view:gate/tab:gate.tabs=ci-skip"
HOLDING = ("watching", "red", "fixing")
STATES = ("clear", *HOLDING, "patched")
MAX_FIX_ATTEMPTS = 3  # framework/cli/main-hold.mjs MAX_FIX_ATTEMPTS
WATCH_MIN = 120  # CI on main normally answers well inside this
HISTORY_SHOWN = 30
DECISIONS = {"approve": "approved", "deny": "declined"}
YES = ("approved", "approve", "yes", "skip")  # deploy/lander/ci-skip.mjs decisionOf
NO = ("declined", "denied", "rejected", "refused", "no")
CLOSED = ("landed", "built", "complete", "completed", "archived", "deleted")
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$")
MAX_BODY = 16 * 1024
# The `ciSkip` section's defaults (framework/core/gate-rules.mjs CI_SKIP_DEFAULTS): both starting rules, decided case by case.
RULE_IDS = ("docs-only", "last-step-only-failure")
RULE_TITLES = {"docs-only": "Docs-only change", "last-step-only-failure": "Only the last step's CI failed"}
MODELS = ("Fable", "Opus")


def _str(v: Any, n: int = 300) -> str:
    return v[:n] if isinstance(v, str) else "" if v is None else str(v)[:n]


def _obj(v: Any) -> dict[str, Any]:
    return v if isinstance(v, dict) else {}


def _ds() -> Any:
    import data_store  # the console server's data layer (server/data_store.py)
    return data_store


# ---------------------------------------------------------------------- where the two documents live

def _projects(env: Any = None) -> Path:
    env = os.environ if env is None else env
    return Path(env.get("AXHUB_PROJECTS_DIR") or "/projects")


def skips_dir(env: Any = None) -> Path:
    """The skip records' folder (deploy/lander/ci-skip.mjs skipsDir): data-store-paths.json maps it to `ci-skip/skips`."""
    env = os.environ if env is None else env
    return Path(env["AXF_CI_SKIP_DIR"]) if env.get("AXF_CI_SKIP_DIR") else _projects(env) / "amberx-axf" / "_data" / "ci-skip" / "skips"


def hold_file(env: Any = None) -> Path:
    """The hold's state document (framework/cli/main-hold.mjs holdFile): the key `ci-skip/main-hold.json`."""
    env = os.environ if env is None else env
    if env.get("AXF_MAIN_HOLD_FILE"):
        return Path(env["AXF_MAIN_HOLD_FILE"])
    data = env.get("AXF_DATA_DIR")
    if data and data != "off":
        return Path(data) / "ci-skip" / "main-hold.json"
    if data is not None and not env.get("AXHUB_PROJECTS_DIR"):
        return ROOT / ".axf-console" / "ci-skip" / "main-hold.json"
    return _projects(env) / "amberx-axf" / "_data" / "ci-skip" / "main-hold.json"


# ---------------------------------------------------------------------- pure: the records

def decision_of(rec: dict[str, Any]) -> str:
    """What a person decided on a record: 'approved' | 'declined' | '' (the lander's decisionOf, for the record's own head)."""
    d = rec.get("decision")
    word = _str(d if isinstance(d, str) else _obj(d).get("decision") or _obj(d).get("verdict") or _obj(d).get("state"), 40).strip().lower()
    if word in YES:
        return "approved"
    if word in NO:
        return "declined"
    by = _str(rec.get("decidedBy"), 80).strip()
    if by and by not in ("rule", "lander"):
        return "approved" if rec.get("verdict") == "skip" else "declined" if rec.get("verdict") == "no" else ""
    return ""


def view(records: list[dict[str, Any]], closed: Callable[[str], bool] | None = None) -> list[dict[str, Any]]:
    """The records as the console shows them, newest first. A record holds for one head: an open question about an
    older head of the same build is `superseded`, and so is one whose build is closed. Neither waits for anyone."""
    rows = sorted((r for r in records if isinstance(r, dict) and r.get("id")), key=lambda r: _str(r.get("at"), 40), reverse=True)
    seen: set[str] = set()
    out = []
    for r in rows:
        build = _str(r.get("build"), 200)
        decision = decision_of(r)
        landed = r.get("state") == "landed"
        is_open = r.get("verdict") == "ask" and not decision and not landed
        superseded = is_open and (build in seen or bool(closed and build and closed(build)))
        seen.add(build)
        out.append({**r, "decision": decision, "landed": landed, "superseded": superseded, "needsDecision": is_open and not superseded})
    return out


def decided(rec: dict[str, Any], decision: str, by: str, at: str) -> dict[str, Any]:
    """The record with a person's answer on it. Everything the lander wrote stays. An approval keeps the verdict `ask`
    (the lander closes it as `skip` once the PR is merged); a refusal is the verdict `no`."""
    word = DECISIONS[decision]
    return {**rec, "decision": {"decision": word, "by": by, "at": at}, "decidedBy": by, "decidedAt": at,
            "verdict": "ask" if word == "approved" else "no", "state": "ci-skip-approved" if word == "approved" else "ci-skip-declined"}


# ---------------------------------------------------------------------- pure: the hold

def norm_hold(doc: Any) -> dict[str, Any]:
    """A stored hold document, safe to read. No document is a clear main: a hold only starts when a skip merges."""
    d = _obj(doc)
    fix = _obj(d.get("fix"))
    repull = _obj(d.get("repull"))
    state = d.get("state") if d.get("state") in STATES else "clear"
    attempts = fix.get("attempts")
    return {"$axf": "main-hold@1", "state": state, "since": _str(d.get("since"), 40), "skip": d.get("skip") if isinstance(d.get("skip"), dict) else None,
            "redSha": _str(d.get("redSha"), 64), "patchedSha": _str(d.get("patchedSha"), 64),
            "fix": {"session": _str(fix.get("session"), 200), "build": _str(fix.get("build"), 200), "startedAt": _str(fix.get("startedAt"), 40), "attempts": attempts if isinstance(attempts, int) and not isinstance(attempts, bool) and attempts > 0 else 0},
            "repull": {"requiredSince": _str(repull.get("requiredSince"), 40), "done": [_str(x, 200) for x in repull.get("done") or [] if x][:500]},
            "ci": d.get("ci") if isinstance(d.get("ci"), dict) else None,
            "history": [h for h in d.get("history") or [] if isinstance(h, dict)][-HISTORY_SHOWN:]}


def _when(iso: str) -> str:
    return str(iso or "").replace("T", " ")[:16] + " UTC" if iso else "an unknown time"


def _ms(iso: str) -> float:
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp() * 1000
    except ValueError:
        return 0.0


def _skip_words(skip: dict[str, Any] | None) -> str:
    s = _obj(skip)
    if not s.get("build") and not s.get("pr"):
        return ""
    return f"{s.get('build') or 'a build'}{' (#' + str(s['pr']) + ')' if s.get('pr') else ''}"


def needs_hand(hold: dict[str, Any]) -> bool:
    return hold["state"] == "red" and hold["fix"]["attempts"] >= MAX_FIX_ATTEMPTS


def hold_line(hold: dict[str, Any]) -> str:
    """The hold in one line."""
    st, skip = hold["state"], _skip_words(hold["skip"])
    after = f" after {skip} landed without CI" if skip else ""
    if st == "watching":
        return f"Main is held{after}: waiting for CI on main. Nothing new builds or lands until it is green."
    if st == "red":
        tail = f"{hold['fix']['attempts']} fix-forward session(s) did not fix it: it needs a hand." if needs_hand(hold) else "A fix-forward session starts on the next tick."
        return f"Main is red{after}. Nothing new builds or lands. {tail}"
    if st == "fixing":
        return f"Main is red{after}: fix-forward session {hold['fix']['session'] or 'unnamed'} is on it (attempt {hold['fix']['attempts']} of {MAX_FIX_ATTEMPTS}). Nothing new builds or lands."
    if st == "patched":
        return "Main is green again after a fix. Every open build and branch merges main before it continues or lands."
    return "Main is green: nothing is held."


def hold_view(doc: Any) -> dict[str, Any]:
    h = norm_hold(doc)
    return {"hold": h, "state": h["state"], "holding": h["state"] in HOLDING, "needsHand": needs_hand(h), "line": hold_line(h)}


# ---------------------------------------------------------------------- pure: the rules

def rules_section(rule_set: Any) -> dict[str, Any]:
    """The `ciSkip` section of a rule set, with every default filled in (gate-rules.mjs normCiSkip): a bad value falls
    back to the safe side (ask, hold main, Fable, re-pull) and nothing the section carries is dropped."""
    x = _obj(_obj(rule_set).get("ciSkip"))
    given = _obj(x.get("rules"))
    rules = {}
    for rid in [*RULE_IDS, *[k for k in given if k not in RULE_IDS and ID_RE.match(str(k))]]:
        e = _obj(given.get(rid))
        rules[rid] = {**e, "decide": "auto" if e.get("decide") == "auto" else "ask"}
    return {**x, "enabled": x.get("enabled") is not False, "rules": rules, "holdMainUntilGreen": x.get("holdMainUntilGreen") is not False,
            "fixForwardModel": x.get("fixForwardModel") if x.get("fixForwardModel") in MODELS else "Fable", "repullAfterPatch": x.get("repullAfterPatch") is not False}


def rules_view(rule_set: Any) -> dict[str, Any]:
    sec = rules_section(rule_set)
    rows = [{"id": rid, "title": _str(e.get("title"), 120) or RULE_TITLES.get(rid, rid), "on": sec["enabled"] and e.get("on") is not False and e.get("enabled") is not False, "decide": e["decide"]}
            for rid, e in sec["rules"].items()]
    return {"ciSkip": sec, "rules": rows, "rev": _obj(rule_set).get("rev"), "source": "rule-set" if "ciSkip" in _obj(rule_set) else "defaults"}


# ---------------------------------------------------------------------- pure: the systems check and the alerts

def main_check(hold_doc: Any, now_ms: float) -> dict[str, Any]:
    """`Main is red after a CI skip`: what broke, since when, and what Fix does."""
    h = norm_hold(hold_doc)
    st, ci, skip = h["state"], _obj(h["ci"]), _skip_words(h["skip"])
    after = f" after {skip} landed without CI" if skip else ""
    if st in ("red", "fixing"):
        failing = [str(x)[:100] for x in ci.get("failing") or [] if x][:8]
        sha = (h["redSha"] or _str(ci.get("sha"), 64))[:9]
        broke = f"{', '.join(failing)} failed" if failing else "CI failed"
        if st == "fixing":
            does = f"Fix-forward session {h['fix']['session'] or 'unnamed'} is on it (attempt {h['fix']['attempts']} of {MAX_FIX_ATTEMPTS}). Press Fix to open it."
        elif needs_hand(h):
            does = f"{h['fix']['attempts']} fix-forward sessions did not fix it: it needs a hand."
        else:
            does = "Press Fix to open the fix-forward session."
        details = [f"Red since {_when(h['since'])}{' on ' + sha if sha else ''}.", "Nothing new builds or lands until main is green again."]
        if failing:
            details.append(f"Failing jobs: {'; '.join(failing)}.")
        if skip:
            details.append(f"The skip: {skip}{', merge ' + str(_obj(h['skip']).get('mergeSha'))[:9] if _obj(h['skip']).get('mergeSha') else ''}.")
        if h["fix"]["attempts"]:
            details.append(f"Fix-forward: attempt {h['fix']['attempts']} of {MAX_FIX_ATTEMPTS}{', session ' + h['fix']['session'] if h['fix']['session'] else ''}{', started ' + _when(h['fix']['startedAt']) if h['fix']['startedAt'] else ''}.")
        if needs_hand(h):
            details += ["By hand: cut a branch from main, fix the failing check (do not revert the skipped PR), open a PR and let it land. A green main releases the hold.",
                        "Status: node framework/cli/main-hold.mjs status"]
        r: dict[str, Any] = {"status": "error", "summary": f"Main is red{after}: {broke} since {_when(h['since'])}. {does}", "details": details}
        if str(ci.get("url") or "").startswith("https://"):
            r["link"] = str(ci["url"])
        return r
    if st == "watching":
        since = _ms(h["since"])
        if since and now_ms - since > WATCH_MIN * 60000:
            return {"status": "warn", "summary": f"Main has been held since {_when(h['since'])}{after} and CI on main has not answered. Nothing new builds or lands.",
                    "details": ["Read CI on main now: node framework/cli/main-hold.mjs tick", "Status: node framework/cli/main-hold.mjs status"]}
        return {"status": "ok", "summary": f"Main is held{after}: waiting for CI on main (since {_when(h['since'])})."}
    if st == "patched":
        return {"status": "ok", "summary": "Main is green again after a fix; open builds merge main before they continue or land."}
    return {"status": "ok", "summary": "Main is green: no hold after a CI skip."}


def _ask_words(r: dict[str, Any]) -> str:
    return f"{r.get('build') or r.get('id')}{' (#' + str(r['pr']) + ')' if r.get('pr') else ''}"


def waiting_check(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """A skip that needs Brett's decision is a waiting item: amber, never red."""
    waiting = [r for r in rows if r.get("needsDecision")]
    if not waiting:
        return {"status": "ok", "summary": "No CI skip is waiting for a decision."}
    first = waiting[-1]  # the oldest: it has waited longest
    more = f" and {len(waiting) - 1} more" if len(waiting) > 1 else ""
    details = [f"{_ask_words(r)}: {RULE_TITLES.get(str(r.get('rule')), r.get('rule') or 'a rule')}, asked {_when(_str(r.get('at'), 40))}. {' '.join(str(x) for x in (r.get('reasons') or [])[:3])}".strip()[:300]
               for r in reversed(waiting[-8:])]
    return {"status": "warn", "summary": f"Waiting for Brett: {_ask_words(first)}{more} qualifies to land without CI "
                                         f"({RULE_TITLES.get(str(first.get('rule')), first.get('rule') or 'a rule')}). Approve or deny it; it does not land until you answer.",
            "details": details}


def main_red_alert(hold_doc: Any) -> dict[str, Any] | None:
    h = norm_hold(hold_doc)
    if h["state"] not in ("red", "fixing"):
        return None
    c = main_check(h, 0)
    return {"source": SOURCE, "key": MAIN_RED_KEY, "severity": "critical" if needs_hand(h) else "error", "title": "Main is red after a CI skip",
            "body": f"{c['summary']} Nothing new builds or lands until main is green."[:600], "link": LINK}


def ask_alerts(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"source": SOURCE, "key": f"{ASK_PREFIX}{r['id']}", "severity": "warning", "title": f"{_ask_words(r)} can land without CI: your decision"[:160],
             "body": f"{RULE_TITLES.get(str(r.get('rule')), r.get('rule') or 'A rule')}. {' '.join(str(x) for x in (r.get('reasons') or [])[:2])} It waits until you approve or deny it."[:400],
             "link": LINK} for r in rows if r.get("needsDecision")]


# ---------------------------------------------------------------------- reads and the one write

def read_hold() -> dict[str, Any]:
    return _obj(_ds().read_json(hold_file(), None))


def _build_closed(build: str) -> bool:
    try:
        row = _ds().build_row(build)
    except Exception:  # noqa: BLE001 — no builds store here: the record alone decides
        return False
    return bool(row) and row.get("status") in CLOSED


def read_skips() -> list[dict[str, Any]]:
    ds, d = _ds(), skips_dir()
    out = []
    for rel in ds.list_files(d):
        if "/" in rel or not rel.endswith(".json"):
            continue
        r = ds.read_json(d / rel, None)
        if isinstance(r, dict):
            out.append({**r, "id": _str(r.get("id"), 160) or rel[:-5]})
    return view(out, _build_closed)


def _tick() -> dict[str, Any]:
    """One tick of the hold's driver: it reads CI on main and starts the fix-forward session when one is wanted."""
    if not HOLD_CLI.exists():
        return {"ok": False, "message": "framework/cli/main-hold.mjs is not in this checkout"}
    try:
        p = subprocess.run(["node", str(HOLD_CLI), "tick", "--json"], cwd=ROOT, capture_output=True, text=True, timeout=300)
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "message": str(e)[:200]}
    text = p.stdout.strip()
    for candidate in (text, text.splitlines()[-1] if text else ""):
        try:
            r = json.loads(candidate)
            if isinstance(r, dict):
                return r
        except ValueError:
            continue
    return {"ok": False, "message": (p.stderr or p.stdout).strip()[-300:] or f"exit {p.returncode}"}


_deps: dict[str, Callable[..., Any]] = {"rules": lambda: {}, "tick": _tick, "cx": lambda: None}


def configure(**deps: Callable[..., Any]) -> None:
    """routes.py hands over what this file does not own: `rules` (the gate's rule set), `cx` (the console context)."""
    _deps.update({k: v for k, v in deps.items() if callable(v)})


def open_fix_forward(hold_doc: Any = None, tick: Callable[[], dict[str, Any]] | None = None) -> dict[str, Any]:
    """Fix on the systems check: open the fix-forward session. One that runs is named; with none on it and attempts
    left, one tick of the driver starts it. Answers the auto-fix shape {state, message}."""
    h = norm_hold(read_hold() if hold_doc is None else hold_doc)
    if h["state"] == "fixing" and h["fix"]["session"]:
        return {"state": "started", "waitS": 600,
                "message": f"Fix-forward session {h['fix']['session']} is on it (attempt {h['fix']['attempts']} of {MAX_FIX_ATTEMPTS}). Open it in the console's Terminal, or: tmux attach -t {h['fix']['session']}"}
    if h["state"] not in ("red", "fixing"):
        return {"state": "done", "message": "Main is not red: nothing to fix."}
    if needs_hand(h):
        return {"state": "failed", "message": f"{h['fix']['attempts']} fix-forward sessions did not fix main. It needs a hand: fix the failing check on a branch from main and land it."}
    r = (tick or _deps["tick"])() or {}
    started = _obj(r.get("started"))
    session = _str(started.get("session") or (r.get("started") if isinstance(r.get("started"), str) else ""), 200)
    if session:
        return {"state": "started", "waitS": 600, "message": f"Fix-forward session {session} started on Fable{' (queued for a slot)' if started.get('queued') else ''}. Open it in the console's Terminal, or: tmux attach -t {session}"}
    if r.get("state") == "clear" or r.get("state") == "patched":
        return {"state": "done", "message": "Main is green again."}
    why = _str(r.get("message") or r.get("error") or "; ".join(str(x) for x in r.get("notes") or []) or "the driver started no session", 300)
    return {"state": "failed", "message": f"The fix-forward session did not start: {why}"}


_alerted: set[str] = {MAIN_RED_KEY}  # resolved once after a restart when main is not red


def sync_alerts(cx: Any, hold_doc: Any, rows: list[dict[str, Any]]) -> None:
    """Raise what is true now and resolve what stopped being true. Alerts are a convenience: never an error."""
    if cx is None:
        return
    red = main_red_alert(hold_doc)
    want = {a["key"]: a for a in [*([red] if red else []), *ask_alerts(rows)]}
    try:
        for a in want.values():
            cx.raise_alert(a)  # one alert per key: a repeat overwrites it
        gone = [k for k in _alerted if k not in want]
        if gone:
            cx.resolve_alerts(gone)
    except Exception:  # noqa: BLE001
        return
    _alerted.clear()
    _alerted.update(want)


def _run_main() -> dict[str, Any]:
    hold = read_hold()
    try:
        rows = read_skips()
    except Exception:  # noqa: BLE001 — the hold's verdict does not depend on the records
        rows = None
    if rows is not None:
        sync_alerts(_deps["cx"](), hold, rows)
    return main_check(hold, time.time() * 1000)


def _run_waiting() -> dict[str, Any]:
    return waiting_check(read_skips())


def ensure(services: Any) -> bool:
    """Register both checks once the systems check provides axf.health@1 (call again until it lands)."""
    reg = services.get(CAPABILITY) if services is not None else None
    if reg is None:
        return False
    try:
        reg.register({"id": MAIN_CHECK_ID, "label": "Main is red after a CI skip", "service": "github", "order": 30, "interval": 60,
                      "push": False,  # the gate raises gate:ci-skip-main-red itself (notify.json gate.ci-skip-main-red)
                      "run": _run_main,
                      "breaks": "Nothing new builds or lands until main is green again.",
                      "autoFix": {"label": "Open the fix-forward session", "mode": "ask", "run": open_fix_forward},
                      "instructions": ["Press Fix: it opens the fix-forward session (a Fable session that fixes main forward; nothing is reverted).",
                                       "Builds → VPS Configuration → CI skip shows the hold, the skip that started it and the red run.",
                                       "CLI: node framework/cli/main-hold.mjs status · tick"]}, OWNER)
        reg.register({"id": WAITING_CHECK_ID, "label": "A CI skip is waiting for your decision", "service": "github", "order": 33, "interval": 60, "severity": "warn",
                      "push": False,  # one gate:ci-skip-ask:<id> alert per record (notify.json gate.ci-skip-ask)
                      "run": _run_waiting,
                      "breaks": "The build does not land until Brett answers.",
                      "instructions": ["Open Builds → VPS Configuration → CI skip, read why the build qualifies, and press Approve or Deny.",
                                       "Only your own signed-in click decides: sessions, MCP, the CLI and voice can read the question, never answer it.",
                                       "Deny = the build waits for CI like any other."]}, OWNER)
    except Exception:  # noqa: BLE001 — the plugin works without its checks
        return False
    return True


# ---------------------------------------------------------------------- who is asking

def person(request: Request) -> str:
    """Brett's own signed-in click: the wall's signed-in admin browser on the console's own origin → the name, else ''.
    The console token (every session, agent, MCP, the CLI, voice) is never a person, and neither is a call that names
    a session or an agent."""
    u = getattr(request.state, "axf_user", None)
    if u is None or not getattr(u, "admin", False) or getattr(u, "via", "token") != "session" or getattr(u, "name", "") in ("", "console-token"):
        return ""
    if any(request.headers.get(h) for h in ("x-axf-session", "x-axhub-session", "x-axf-agent")):
        return ""
    try:
        import wall  # the console's wall (absent in a bare test import)
        if u is wall.TOKEN_CALLER or not wall.same_origin(request):
            return ""
    except ImportError:
        return ""
    return str(u.name)[:80]


def _fail(code: str, message: str, status: int, **extra: Any) -> JSONResponse:
    return JSONResponse({"ok": False, "code": code, "message": message, **extra}, status_code=status)


def _store_error(e: Exception) -> JSONResponse:
    return _fail("unavailable", f"the CI skip data could not be reached: {str(e)[:200]}", 503)


# ---------------------------------------------------------------------- routes

@router.get("/ci-skip/skips")
async def ci_skip_skips(request: Request, state: str = "", build: str = "", limit: int = 100) -> JSONResponse:
    try:
        rows = await run_in_threadpool(read_skips)
    except Exception as e:  # noqa: BLE001 — axf-data down in cutover
        return _store_error(e)
    waiting = sum(1 for r in rows if r["needsDecision"])
    shown = [r for r in rows if (not build or r.get("build") == build) and (state != "waiting" or r["needsDecision"])]
    return JSONResponse({"ok": True, "skips": shown[: max(1, min(int(limit), 500))], "counts": {"total": len(rows), "waiting": waiting}, "canDecide": bool(person(request))})


@router.get("/ci-skip/hold")
async def ci_skip_hold() -> JSONResponse:
    try:
        doc = await run_in_threadpool(read_hold)
    except Exception as e:  # noqa: BLE001
        return _store_error(e)
    return JSONResponse({"ok": True, **hold_view(doc)})


@router.post("/ci-skip/decide")
async def ci_skip_decide(request: Request) -> JSONResponse:
    """personOnly. Brett's answer on one open skip: {id, decision: approve | deny}."""
    who = person(request)
    if not who:
        return _fail("forbidden", "Only Brett decides a CI skip, with his own signed-in click in the console (Builds → VPS Configuration → CI skip). "
                                  "Sessions, agents, MCP, the CLI and voice can read it, never answer it.", 403, personOnly=True, requires="person")
    raw = await request.body()
    try:
        body = json.loads(raw or b"{}") if len(raw) <= MAX_BODY else {}
    except ValueError:
        body = {}
    body = body if isinstance(body, dict) else {}
    sid, decision = _str(body.get("id"), 200).strip(), _str(body.get("decision"), 20).strip().lower()
    if not ID_RE.match(sid) or sid.endswith(".json"):
        return _fail("invalid", "id is the skip record's id", 400)
    if decision not in DECISIONS:
        return _fail("invalid", "decision is approve or deny", 400)

    def apply() -> dict[str, Any]:
        ds, f = _ds(), skips_dir() / f"{sid}.json"
        rows = read_skips()
        row = next((r for r in rows if r["id"] == sid), None)
        rec = ds.read_json(f, None)
        if row is None or not isinstance(rec, dict):
            return {"ok": False, "code": "not_found", "message": f"no skip record {sid}"}
        if row["landed"] or (rec.get("verdict") == "skip" and not row["decision"]):
            return {"ok": False, "code": "conflict", "message": "This build already landed without CI: there is nothing left to decide."}
        if row["superseded"]:
            return {"ok": False, "code": "conflict", "message": "This question is about an older head of the build, or the build is closed: it no longer waits for an answer."}
        if rec.get("verdict") not in ("ask", "no") or (rec.get("verdict") == "no" and not row["decision"]):
            return {"ok": False, "code": "conflict", "message": "No rule asked for a decision on this record."}
        at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        ds.write_json(f, decided(rec, decision, who, at))
        _alerted.add(f"{ASK_PREFIX}{sid}")  # answered: its alert resolves, also one raised before a restart
        rows = read_skips()
        sync_alerts(_deps["cx"](), read_hold(), rows)
        return {"ok": True, "skip": next((r for r in rows if r["id"] == sid), None), "decision": DECISIONS[decision], "by": who}

    try:
        r = await run_in_threadpool(apply)
    except Exception as e:  # noqa: BLE001
        return _store_error(e)
    return JSONResponse(r, status_code=200 if r.get("ok") else {"not_found": 404, "conflict": 409}.get(str(r.get("code")), 500))


@router.get("/ci-skip/rules")
async def ci_skip_rules() -> JSONResponse:
    rule_set = await run_in_threadpool(_deps["rules"])
    return JSONResponse({"ok": True, **rules_view(rule_set if _obj(rule_set).get("ok") is not False else {})})
