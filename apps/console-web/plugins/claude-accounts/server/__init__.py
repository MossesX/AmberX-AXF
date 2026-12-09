"""Server part of the Claude accounts plugin. Mounted at /api/plugins/claude-accounts/.

A thin, temporary front on the VPS host script `claude-account` (list | save <name> | use <name> | who). The Handoff 2
add-ons switcher replaces it. It only ever handles account names, the active marker and the email + plan the signed-in
Claude reports: the saved logins stay on the host and nothing here reads them.

  GET  accounts   { ready, why, accounts: [{name, active, email, plan}], active, login, loginChanged, pending, note, checked, expiresAt }
  GET  who        { active, email, plan }
  POST use        { name }: asks to switch (one held axHub vps.run, fixed command)
  POST save       { name }: asks to save the current login under that name (same)
  POST role       { name, role: worker | saved }: a worker only runs headless jobs and is never made active
  POST signin     { name }: asks to sign that account in, in its own folder, in a tmux session (held)
  POST remove     { name }: asks to set a saved account aside; it is moved, never deleted (held)
  POST label      { name, label }: a display name (Hulu, Moses X…)

One account (build one-account-picker, Nov 13 2026): Brett picks the single Claude account the console and every VPS
build use. It is claude-workers@1 `buildAccount`; the launcher and the dispatcher read it for every new job, so a change
takes effect for the next build (running ones keep theirs). Every other account, API ones too, is off for builds.
  GET  build-account     { buildAccount, active, consoleMatches, pending, options: [{name, label, email, plan, active, limited}] }
  POST build-account     { name }: '' = off (the normal routing). Saved at once; when the console is on another account
                         the held switch to it is asked too (the console follows once Brett's approval clears it).

Account mode (rule 33, Dec 7 2026): `accounts.mode` is one | multi (default multi). One-account mode: every build and
the console run on the account Brett picked, and nothing switches accounts. Multi mode: the routing below. The mode and
the pick (`accounts.account`) are values of the Claude settings document, where the launcher's router and the watchdog
read them on every call; the pick is mirrored to claude-workers@1 `buildAccount` for the dispatcher. Changing either is
Brett's own signed-in click: the console token (sessions, MCP, voice) reads them and is refused a change.
  GET  mode              { mode, account, effective, pinned, canChange, buildAccount, active, consoleMatches, pending, options }
  POST mode              { mode: one | multi, account? }: one needs a saved subscription login (the given one, else the
                         pick so far, else the console's account); multi clears the pick. Owner only.
GET / POST build-account stay as the older spelling of the same thing (a name = one-account mode on it, off = multi).

Job routing (build workers-api-routing, Nov 8 2026): every subscription login is a worker unless stopped, the console's
account takes jobs after them (setting), 3 build and 5 wait per account, and API-key accounts take only the jobs a rule
sends them, under daily / weekly spend caps. The rules engine is deploy/worker-routing.mjs (run here with node, fixed
argv, JSON on stdin, never a shell), the same code the launcher uses, so the preview is what a launch would do.
  GET  routing           { config, accounts (role, kind, running, queued, limits, spend), alerts, fields }
  PUT  routing           { config }: the whole config
  POST routing/settings  { interactiveTakesJobs?, building?, queue? }
  POST routing/rule      { op: add|update|remove|move|enable|disable, id?, rule?, at?, to? }
  POST routing/api       { op: add|remove|enable|disable|caps, name, label?, dailyCapUsd?, weeklyCapUsd?, alertAt? }
  POST routing/test      { job: { jobType, model, priority, profile, steps, minutes } } → which account it would go to
Raising or removing a spend cap (or adding an API account without both caps) is Brett's own signed-in click: the
console token (sessions, MCP, voice) may lower a cap but never raise one.

Capability axf.claude-accounts@1 gives other plugins the same view and the same held switch (AI keys lists these accounts
beside its own keys); it hands out names, types, emails and plans, never a credential.

Reads go over the Terminal's VPS host connection (capability axf.headless@1). Writes are one held axHub `vps.run` through
Vinny (axf.vinny@1), so nothing changes on the host until Brett's veto window or Approve in the Follow Amber pop-up.
Every command here is a constant plus a name that passed NAME, so no caller can reach a free-form shell.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

import plugin_services

router = APIRouter()
FOLDER = Path(__file__).resolve().parents[1].name
ROOT = Path(__file__).resolve().parents[5]  # the repo root
SCRIPT = "/usr/local/bin/claude-account"
NAME = re.compile(r"[a-z0-9-]{1,32}")
SEP = "---axf-accounts---"
WORKERS_CLI = "/opt/axf/deploy/claude-workers.mjs"
SEP2 = "---axf-workers---"
READ_COMMAND = (f'export PATH="$HOME/.local/bin:$PATH"; {SCRIPT} list; echo {SEP}; timeout 15 claude auth status 2>/dev/null || true; '
                f'echo {SEP2}; timeout 8 node {WORKERS_CLI} status --json 2>/dev/null || true')
COMMANDS = {"use": SCRIPT, "save": SCRIPT, "signin": f"node {WORKERS_CLI}", "remove": f"node {WORKERS_CLI}"}
READ_TTL_S = 30.0
PENDING_TTL_S = 180.0  # the 90 s veto countdown and some room; a call he denied clears by itself after this
LIST_LINE = re.compile(r"^(\*)?\s*([a-z0-9-]{1,32})(?: \[(token|api key)\])?(?: \(active\))?$")
TYPES = {"": "login", "token": "token", "api key": "api-key"}  # what `claude-account list` marks each row with
NOTE = "Running builds keep their account. New jobs go to the least busy worker, then the console's account; API keys only take jobs a routing rule sends them."
ROUTER = ROOT / "deploy" / "worker-routing.mjs"
ROLE_NAMES = ("interactive", "worker", "saved", "api-worker", "api-off")

MODE_KEY, ACCOUNT_KEY = "accounts.mode", "accounts.account"   # values of the Claude settings document
MODES = ("one", "multi")
SETTINGS_FRAME = "claude-settings@1"
NOTE_ONE = "One-account mode: every build runs on {name}, and no other account takes over when it hits its limit. Running builds keep their account."
OWNER_ONLY = "The account mode and its account are Brett's own click in the console (Builds → Claude accounts), signed in as himself."

_lock = threading.RLock()
_cache: dict[str, Any] = {"at": 0.0, "value": None}
_pending: dict[str, Any] | None = None


def _data() -> Path:
    return Path(os.environ.get("AXF_CLAUDE_ACCOUNTS_DATA_DIR") or (ROOT / ".axf-console" / "plugins" / FOLDER))


def _seen() -> dict[str, Any]:
    try:
        v = json.loads((_data() / "seen.json").read_text())
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def _remember(name: str, login: dict[str, str]) -> None:
    seen = _seen()
    if seen.get(name) == login:
        return
    _data().mkdir(parents=True, exist_ok=True)
    (_data() / "seen.json").write_text(json.dumps({**seen, name: login}, indent=1))


def _raw_config() -> dict[str, Any]:
    try:
        v = json.loads((_data() / "workers.json").read_text())
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def _settings_file() -> Path:
    """The Claude settings document: the one place the launcher's router and the watchdog read the account mode from."""
    return Path(os.environ.get("AXF_CLAUDE_SETTINGS_FILE") or (Path(os.environ.get("AXHUB_PROJECTS_DIR") or "/projects") / "_shared" / "_data" / "claude" / "settings.json"))


def _settings_values() -> dict[str, Any]:
    try:
        d = json.loads(_settings_file().read_text())
    except (OSError, ValueError):
        return {}
    v = d.get("values") if isinstance(d, dict) else None
    return v if isinstance(v, dict) else {}


def account_mode() -> dict[str, Any]:
    """{ mode, account, pinned, stored }. mode: what the settings document says (anything else = multi, the default).
    account: the one-account pick ('' = none yet: builds use the console's account). pinned: multi mode with an older
    `buildAccount` still set, which keeps every build on that account until it is cleared."""
    vals = _settings_values()
    raw = str(vals.get(MODE_KEY) or "").strip().lower()
    acct = str(vals.get(ACCOUNT_KEY) or "").strip()
    pin = str(_raw_config().get("buildAccount") or "")
    pin = pin if NAME.fullmatch(pin) else ""
    if raw == "one":
        return {"mode": "one", "account": (acct if NAME.fullmatch(acct) else "") or pin, "pinned": "", "stored": True}
    return {"mode": "multi", "account": "", "pinned": pin, "stored": raw == "multi"}


def _write_settings(values: dict[str, Any], by: str, request: Any) -> str:
    """Save values in the Claude settings document. Through its own service (axf.claude-settings@1), which derives the
    owner from the request; while the service doesn't list these keys, the same document is written here (merged, one
    atomic replace). → who wrote it."""
    svc = plugin_services.get("axf.claude-settings@1")
    if svc is not None and hasattr(svc, "set_for") and request is not None:
        r = svc.set_for(request, values)
        if isinstance(r, dict) and r.get("ok"):
            return "claude-settings"
        code = str((r or {}).get("code") or "") if isinstance(r, dict) else ""
        if code == "denied":
            raise HTTPException(403, str(r.get("message") or OWNER_ONLY)[:300])
        if code != "not_found":
            raise HTTPException(503, f"The Claude settings didn't take it: {str((r or {}).get('message') or code or 'no answer')[:200]}")
    f = _settings_file()
    if not (f.parent.is_dir() or f.parent.parent.is_dir()):
        raise HTTPException(503, f"The Claude settings document isn't on this machine ({f}): the account mode is kept there.")
    with _lock:
        doc: Any = {}
        if f.exists():
            try:
                doc = json.loads(f.read_text())
            except (OSError, ValueError):
                doc = None
            if not isinstance(doc, dict) or not isinstance(doc.get("values", {}), dict):
                raise HTTPException(503, "The Claude settings document can't be read, so nothing was changed.")
        at = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + ".000Z"
        marks = doc.get("changed") if isinstance(doc.get("changed"), dict) else {}
        out = {"$axf": SETTINGS_FRAME, **doc, "updatedAt": at, "values": {**doc.get("values", {}), **values},
               "changed": {**marks, **{k: {"at": at, "by": str(by)[:80], "via": "console"} for k in values}}}
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp = f.with_name(f"{f.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(out, indent=1))
        tmp.replace(f)
    return "document"


def route(op: str, payload: dict[str, Any]) -> Any:
    """deploy/worker-routing.mjs <op> with JSON on stdin (fixed argv, no shell). Raises 503 when node or the file is missing."""
    try:
        p = subprocess.run(["node", str(ROUTER), op], input=json.dumps(payload), capture_output=True, text=True, timeout=20, cwd=str(ROOT))
    except (OSError, subprocess.TimeoutExpired) as e:
        raise HTTPException(503, f"The job router didn't run: {str(e)[:120]}") from None
    if p.returncode != 0:
        raise HTTPException(503, f"The job router failed: {(p.stderr or '').strip()[:200]}")
    return json.loads(p.stdout or "null")


def config() -> dict[str, Any]:
    """The routing config with every default filled in (claude-workers@1)."""
    return route("normalize", {"config": _raw_config()})


def workers() -> list[str]:
    """The subscription logins that take headless jobs, in order (from the host's view; config order when it can't be read)."""
    v = _read()
    host = v.get("host") or {}
    if host:
        return [n for n, h in host.items() if h.get("role") == "worker"]
    cfg = _raw_config()
    return [n for n in cfg.get("workers") or [] if isinstance(n, str) and NAME.fullmatch(n) and n not in (cfg.get("excluded") or [])]


def _save_config(new: dict[str, Any], who: str, owner: bool) -> dict[str, Any]:
    """Normalise and write workers.json. A raised or removed spend cap needs Brett's own click (owner)."""
    with _lock:
        before = _raw_config()
        raised = route("raised", {"before": before, "after": new})
        if raised and not owner:
            raise HTTPException(403, f"Raising a spend cap is Brett's own click in the console ({'; '.join(raised)[:300]}). Lowering one is fine.")
        cfg = route("normalize", {"config": new})
        _data().mkdir(parents=True, exist_ok=True)
        tmp = _data() / f"workers.json.{os.getpid()}.tmp"
        tmp.write_text(json.dumps(cfg, indent=1))
        tmp.replace(_data() / "workers.json")
    _forget_read()
    return cfg


def _save_workers(names: list[str]) -> None:
    """Older callers: `names` take jobs, every other saved subscription login is stopped."""
    cfg = _raw_config()
    known = [n for n in _read().get("names", []) if n not in names]
    _save_config({**cfg, "workers": names, "excluded": [n for n in known if n not in names]}, "console", True)


def parse_workers(text: str) -> dict[str, dict[str, Any]]:
    """`claude-workers.mjs status --json` → name → what the host knows: limit, running jobs, runs, cost. Nothing else passes."""
    try:
        v = json.loads(text or "{}")
    except ValueError:
        return {}
    rows = v.get("accounts") if isinstance(v, dict) else None
    out: dict[str, dict[str, Any]] = {}
    for a in rows if isinstance(rows, list) else []:
        if not isinstance(a, dict) or not isinstance(a.get("name"), str):
            continue
        lim = a.get("limited") if isinstance(a.get("limited"), dict) else None
        sp = a.get("spend") if isinstance(a.get("spend"), dict) else None
        out[a["name"]] = {"limited": {k: str(lim.get(k) or "")[:40] for k in ("until", "kind", "reason")} if lim else None,
                          "role": str(a.get("role") or "") if a.get("role") in ROLE_NAMES else "", "kind": "api" if a.get("kind") == "api" else "subscription",
                          "label": str(a.get("label") or "")[:40], "queued": int(a.get("queued") or 0), "building": int(a.get("building") or 0), "queue": int(a.get("queue") or 0),
                          "hasKey": a.get("hasKey") is not False, "why": str(a.get("why") or "")[:200], "takesJobs": bool(a.get("takesJobs")),
                          "spend": {k: (float(sp.get(k) or 0) if k not in ("state", "why") else str(sp.get(k) or "")[:120]) for k in ("day", "week", "dayCap", "weekCap", "alertAt", "state", "why")} if sp else None,
                          "running": [str(s)[:80] for s in a.get("running") or []][:20], "runsToday": int(a.get("runsToday") or 0),
                          "costToday": float(a.get("costToday") or 0), "costWeek": float(a.get("costWeek") or 0),
                          "email": str(a.get("email") or "")[:200], "plan": str(a.get("plan") or "")[:40],
                          "recent": [{k: r.get(k) for k in ("session", "name", "agent", "model", "at", "end", "exit", "costUsd")} for r in (a.get("recent") or [])[:5] if isinstance(r, dict)]}
    return out


def clean_name(raw: Any) -> str:
    """The name asked for, or 400. Spoken names come as "Account 2": lower case, spaces to dashes, then the one rule."""
    name = re.sub(r"\s+", "-", raw.strip().lower()) if isinstance(raw, str) else ""
    if not NAME.fullmatch(name):
        raise HTTPException(400, "A name is 1 to 32 lower-case letters, digits or dashes.")
    return name


def parse_list(text: str) -> tuple[list[str], str, dict[str, str]]:
    """`claude-account list` → (names, active name, name → type). Anything that isn't a well-formed row is dropped."""
    names, active, types = [], "", {}
    for line in (text or "").splitlines():
        m = LIST_LINE.match(line.rstrip())
        if m:
            names.append(m.group(2))
            types[m.group(2)] = TYPES[m.group(3) or ""]
            if m.group(1):
                active = m.group(2)
    return names, active, types


def parse_login(text: str) -> dict[str, str]:
    """`claude auth status` → only {email, plan}: every other field stays out of this process's answers."""
    try:
        v = json.loads(text or "{}")
    except ValueError:
        return {}
    if not isinstance(v, dict) or not v.get("loggedIn"):
        return {}
    return {"email": str(v.get("email") or "")[:200], "plan": str(v.get("subscriptionType") or "")[:40]}


def parse_status(text: str) -> dict[str, Any]:
    """`claude auth status` → {checked, expiresAt}: did it answer at all, and when the login runs out (ISO, "" when it didn't say)."""
    try:
        v = json.loads(text or "")
    except ValueError:
        return {"checked": False, "expiresAt": ""}
    if not isinstance(v, dict):
        return {"checked": False, "expiresAt": ""}
    return {"checked": True, "expiresAt": str(v.get("loginExpiresAt") or "")[:40]}


def _read() -> dict[str, Any]:
    """The accounts on the host now (30 s cache, shared by every console and the banner chip)."""
    with _lock:
        now = time.time()
        if _cache["value"] is not None and now - _cache["at"] < READ_TTL_S:
            return _cache["value"]
        svc = plugin_services.get("axf.headless@1")
        if svc is None or not hasattr(svc, "vps_read"):
            r: dict[str, Any] = {"ready": False, "out": "", "why": "The Terminal plugin is off or too old, so the console can't reach the VPS host."}
        else:
            r = svc.vps_read(READ_COMMAND, 25)
        listing, _, rest = str(r.get("out") or "").partition(SEP)
        status, _, hosted = rest.partition(SEP2)
        names, active, types = parse_list(listing)
        value = {"ready": bool(r.get("ready")), "why": str(r.get("why") or "")[:200], "names": names, "active": active, "types": types, "login": parse_login(status.strip()), **parse_status(status.strip()), "host": parse_workers(hosted.strip())}
        _cache.update(at=now, value=value)
        return value


def _forget_read() -> None:
    with _lock:
        _cache.update(at=0.0, value=None)


def _pending_now(names: list[str] | None = None, active: str = "") -> dict[str, Any] | None:
    """The call waiting for Brett, until it took effect or its time ran out."""
    global _pending
    with _lock:
        p = _pending
        if p and (time.time() - p["at"] > PENDING_TTL_S or (names is not None and p["name"] in names and p["name"] == active and p["op"] == "use")):
            _pending = p = None
        return dict(p) if p else None


def view() -> dict[str, Any]:
    v = _read()
    names, active, login = v["names"], v["active"], v["login"]
    pending = _pending_now(names, active)
    seen = _seen()
    known = seen.get(active) if active else None
    saving_over = bool(pending and pending["op"] == "save" and pending["name"] == active)
    changed = bool(login.get("email") and known and known.get("email") and known["email"] != login["email"] and not saving_over)
    if active and login.get("email") and not changed:
        _remember(active, login)
        seen[active] = login
    idle = {"limited": None, "running": [], "runsToday": 0, "costToday": 0.0, "costWeek": 0.0, "recent": [], "label": "", "queued": 0, "building": 0, "queue": 0, "spend": None, "why": "", "takesJobs": False}

    def row(n: str) -> dict[str, Any]:
        host = v["host"].get(n, {})
        kind = "api" if v["types"].get(n) == "api-key" or host.get("kind") == "api" else "subscription"
        role = "interactive" if n == active else host.get("role") or ("saved" if kind == "subscription" else "api-off")
        return {"name": n, "active": n == active, "type": v["types"].get(n, "api-key" if kind == "api" else "login"), "kind": kind, "hasKey": host.get("hasKey", True),
                "email": str((seen.get(n) or {}).get("email") or host.get("email") or ""),
                "plan": str((seen.get(n) or {}).get("plan") or host.get("plan") or ""), "role": role,
                **{k: host.get(k, d) for k, d in idle.items()}}

    names = names + [n for n in v["host"] if n not in names]   # API worker slots whose key isn't saved yet
    rows = [row(n) for n in names]
    m = account_mode()
    note = NOTE_ONE.format(name=m["account"] or active or "the console's account") if m["mode"] == "one" else NOTE
    return {"ok": True, "ready": v["ready"], "why": v["why"], "accounts": rows, "active": active, "login": login, "loginChanged": changed, "pending": pending, "note": note,
            "checked": v["checked"], "expiresAt": v["expiresAt"], "mode": m["mode"]}


def _who(request: Request) -> str:
    """The caller's name when it is the owner (his signed-in session or the console token); anyone else → 403."""
    user = getattr(request.state, "axf_user", None)
    if user is None:
        return "console"
    if getattr(user, "admin", False):
        return str(getattr(user, "name", "") or "owner")
    raise HTTPException(403, "Claude accounts is for the owner only.")


async def _name(request: Request) -> str:
    try:
        b = await request.json()
    except ValueError:
        b = {}
    return clean_name(b.get("name") if isinstance(b, dict) else "")


def outcome(r: dict[str, Any]) -> dict[str, Any]:
    """What axHub answered for one vps.run: ran already (a No wait pass), or held for Brett. The host's output is never passed on."""
    if "confirm" in r:
        return {"state": "waiting"}
    text = str(r.get("ok") or "")
    code = re.search(r"^exit (-?\d+)\b", text, re.M)
    if code:
        return {"state": "done"} if code.group(1) == "0" else {"state": "failed", "message": f"The VPS command failed (exit {code.group(1)})."}
    return {"state": "waiting"}


def ask(op: str, name: str, by: str, request: Any = None) -> dict[str, Any]:
    """One held call: `claude-account <op> <name>`, the name already checked. A repeat of the same ask sends nothing.
    `request` = the console request behind it, when there is one: it is what makes a caller the owner."""
    global _pending
    v = view()
    if v["ready"] and op == "use" and name not in [a["name"] for a in v["accounts"]]:
        raise HTTPException(404, f"No saved account called {name}.")
    row = next((a for a in v["accounts"] if a["name"] == name), None)
    # Since Nov 8 2026 every subscription login is a worker: switching the console to one makes it the interactive
    # account (it still takes headless jobs after the workers while that setting is on).
    if op == "remove":
        if not row:
            raise HTTPException(404, f"No saved account called {name}.")
        if row["active"]:
            raise HTTPException(409, f"{name} is the console's account: switch to another one first.")
        if row["running"]:
            raise HTTPException(409, f"{name} is running {len(row['running'])} job(s): wait for them to finish.")
    m = account_mode()
    if op == "use" and name != v["active"] and m["mode"] == "one":
        # one-account mode: nothing switches accounts but Brett. His own switch moves the pick with it, so the two never part
        if request is None or not _owner(request):
            raise HTTPException(403, f"One-account mode: nothing switches accounts. {OWNER_ONLY}")
        if row and row["kind"] == "subscription" and name != m["account"]:
            _write_settings({MODE_KEY: "one", ACCOUNT_KEY: name}, by, request)
            _save_config({**_raw_config(), "buildAccount": name}, by, True)
    elif op == "use" and name != v["active"] and m["pinned"] and row and row["kind"] == "subscription":
        # the older one build account (no mode saved): switching the console moves it too
        _save_config({**_raw_config(), "buildAccount": name}, by, True)
    if op == "use" and name == v["active"]:
        return {"ok": True, "state": "done", "name": name, "message": f"{name} is already the active account.", "note": NOTE}
    if op == "use" and v["loginChanged"]:
        raise HTTPException(409, f"The login on the VPS is no longer {v['active']}: save it under its own name first, or the switch writes it over {v['active']}.")
    p = _pending_now()
    if p and p["op"] == op and p["name"] == name:
        return {"ok": True, "state": "waiting", "name": name, "message": "That is already waiting for your approval.", "note": NOTE, "pending": p}
    if p:
        raise HTTPException(409, f"{p['op']} {p['name']} is still waiting for your approval.")
    svc = plugin_services.get("axf.vinny@1")
    if svc is None:
        raise HTTPException(503, "Switching goes through Vinny: turn the Agent manager on.")
    ready, why = svc.ready()
    if not ready:
        raise HTTPException(503, f"Vinny can't reach axHub: {why}")
    what = {"use": f"Switch Claude on the VPS to {name}", "save": f"Save the current Claude login as {name}",
            "signin": f"Start the Claude sign-in for {name}", "remove": f"Set the saved Claude account {name} aside"}[op]
    try:
        r = svc.call("vps.run", {"command": f"{COMMANDS[op]} {op} {name}", "timeout_seconds": 30}, reason=f"{what} (asked by {by})"[:200])
    except Exception as e:  # noqa: BLE001 — say what went wrong, plainly
        raise HTTPException(502, f"axHub didn't take it: {str(e)[:200]}") from None
    o = outcome(r)
    _forget_read()
    if o["state"] == "waiting":
        with _lock:
            _pending = {"op": op, "name": name, "by": by, "at": time.time()}
        return {"ok": True, **o, "name": name, "message": f"{what}: waiting for your approval (Follow Amber pop-up or axHub). It runs after the countdown unless you deny it.", "note": NOTE}
    return {"ok": o["state"] == "done", **o, "name": name, "message": o.get("message", f"{what}: done."), "note": NOTE}


@router.get("/accounts")
def accounts(request: Request) -> dict[str, Any]:
    _who(request)
    return view()


@router.get("/who")
def who(request: Request) -> dict[str, Any]:
    _who(request)
    v = view()
    row = next((a for a in v["accounts"] if a["active"]), {})
    return {"ok": True, "ready": v["ready"], "active": v["active"], "email": row.get("email", ""), "plan": row.get("plan", "")}


@router.post("/use")
async def use(request: Request) -> dict[str, Any]:
    by = _who(request)
    name = await _name(request)
    return await run_in_threadpool(ask, "use", name, by, request)


@router.post("/save")
async def save(request: Request) -> dict[str, Any]:
    by = _who(request)
    name = await _name(request)
    return await run_in_threadpool(ask, "save", name, by)


@router.post("/role")
async def role(request: Request) -> dict[str, Any]:
    _who(request)
    try:
        b = await request.json()
    except ValueError:
        b = {}
    b = b if isinstance(b, dict) else {}
    name, want = clean_name(b.get("name")), b.get("role")
    if want not in ("worker", "saved"):
        raise HTTPException(400, "role is worker or saved.")
    v = await run_in_threadpool(view)
    row = next((a for a in v["accounts"] if a["name"] == name), None)
    if want == "worker":
        if not row:
            raise HTTPException(404, f"No saved account called {name}.")
        if row["active"]:
            raise HTTPException(409, f"{name} is the console's account: it takes headless jobs after the workers (Job routing → Console account takes jobs).")
        if row["kind"] == "api":
            raise HTTPException(409, "An API key bills per token: set it up under Job routing → API accounts, and it only takes jobs a rule sends it.")

    def change() -> dict[str, Any]:
        cfg = _raw_config()
        order = [n for n in cfg.get("workers") or [] if n != name]
        excluded = [n for n in cfg.get("excluded") or [] if n != name]
        return _save_config({**cfg, "workers": order + [name] if want == "worker" else order, "excluded": excluded if want == "worker" else excluded + [name]}, "console", True)

    await run_in_threadpool(change)
    return {"ok": True, "name": name, "role": want, "message": f"{name} takes headless jobs." if want == "worker" else f"{name} no longer takes headless jobs."}


def mode_view(request: Any = None) -> dict[str, Any]:
    """The account mode, the one-account pick and what can be picked: saved subscription logins (an API key bills per
    token). `buildAccount` is the account every build is held to right now ('' = none): the pick in one-account mode,
    an older pin in multi mode."""
    v = view()
    m = account_mode()
    pick = m["account"] if m["mode"] == "one" else m["pinned"]
    opts = [{"name": a["name"], "label": a.get("label") or "", "email": a.get("email") or "", "plan": a.get("plan") or "", "active": a["active"],
             "limited": a.get("limited")} for a in v["accounts"] if a["kind"] == "subscription"]
    return {"ok": True, "ready": v["ready"], "mode": m["mode"], MODE_KEY: m["mode"], "account": m["account"], "effective": (m["account"] or v["active"]) if m["mode"] == "one" else "",
            "pinned": m["pinned"], "stored": m["stored"], "canChange": bool(request is not None and _owner(request)),
            "buildAccount": pick, "active": v["active"], "consoleMatches": not pick or pick == v["active"],
            "known": not pick or any(o["name"] == pick for o in opts) or not v["ready"], "pending": v["pending"], "options": opts}


def build_account_view() -> dict[str, Any]:
    return mode_view()


def set_mode(mode: str, name: str, by: str, request: Any) -> dict[str, Any]:
    """Set the account mode, with the account for one-account mode. Brett's own signed-in click only. Saved at once and
    read for every new job; the console's switch to the picked account is the usual held call."""
    if request is None or not _owner(request):
        raise HTTPException(403, OWNER_ONLY)
    if mode not in MODES:
        raise HTTPException(422, "mode is one or multi.")
    v = view()
    m = account_mode()
    if mode == "multi":
        _write_settings({MODE_KEY: "multi", ACCOUNT_KEY: ""}, by, request)
        if _raw_config().get("buildAccount"):
            _save_config({**_raw_config(), "buildAccount": ""}, by, True)
        _forget_read()
        return {"ok": True, "state": "done", "mode": "multi", "account": "", "buildAccount": "",
                "message": "Multi-account mode: builds go to every worker again, from the next one on."}
    subs = [a for a in v["accounts"] if a["kind"] == "subscription"]
    name = name or m["account"] or m["pinned"] or next((a["name"] for a in subs if a["active"]), "")
    if not name:
        raise HTTPException(409, "One-account mode needs an account: pick a saved subscription login.")
    row = next((a for a in v["accounts"] if a["name"] == name), None)
    if v["ready"] and not row:
        raise HTTPException(404, f"No saved account called {name}.")
    if row and row["kind"] == "api":
        raise HTTPException(409, f"{name} is an API key (billed per token): the one account is a subscription login.")
    _write_settings({MODE_KEY: "one", ACCOUNT_KEY: name}, by, request)
    _save_config({**_raw_config(), "buildAccount": name}, by, True)
    out = {"ok": True, "mode": "one", "account": name, "buildAccount": name}
    msg = f"One-account mode: {name} runs every build from the next one on, and nothing switches accounts."
    if name == v["active"]:
        return {**out, "state": "done", "message": f"{msg} The console is on it already."}
    try:
        r = ask("use", name, by, request)
    except HTTPException as e:
        return {**out, "state": "console-not-switched", "message": f"{msg} The console is still on {v['active']}: {e.detail}"}
    return {**out, "state": r.get("state", "waiting"), "message": f"{msg} Console: {r.get('message', '')}"}


@router.get("/mode")
def get_mode(request: Request) -> dict[str, Any]:
    _who(request)
    return mode_view(request)


@router.post("/mode")
async def post_mode(request: Request) -> dict[str, Any]:
    by = _who(request)
    b = await _body(request)
    mode = str(b.get("mode") or b.get(MODE_KEY) or "").strip().lower()
    mode = {"one-account": "one", "single": "one", "multi-account": "multi"}.get(mode, mode)
    raw = str(b.get("account") or b.get("name") or "").strip()
    return await run_in_threadpool(set_mode, mode, clean_name(raw) if raw else "", by, request)


@router.get("/build-account")
def get_build_account(request: Request) -> dict[str, Any]:
    _who(request)
    return mode_view(request)


@router.post("/build-account")
async def post_build_account(request: Request) -> dict[str, Any]:
    by = _who(request)
    b = await _body(request)
    raw = str(b.get("name") or "").strip().lower()
    off = raw in ("", "off", "auto", "none")
    return await run_in_threadpool(set_mode, "multi" if off else "one", "" if off else clean_name(raw), by, request)


def _body_dict(b: Any) -> dict[str, Any]:
    return b if isinstance(b, dict) else {}


async def _body(request: Request) -> dict[str, Any]:
    try:
        return _body_dict(await request.json())
    except ValueError:
        return {}


def _owner(request: Request) -> bool:
    """Brett's own signed-in session (not the console token, which sessions, MCP and voice use)."""
    user = getattr(request.state, "axf_user", None)
    return bool(user is not None and getattr(user, "admin", False))


def routing_view() -> dict[str, Any]:
    v = view()
    cfg = config()
    host_rows = [{"name": a["name"], "kind": a["kind"], "active": a["active"], "hasKey": a.get("hasKey", True), "limited": a["limited"], "running": len(a["running"]),
                  "queued": a["queued"], "costToday": a["costToday"], "costWeek": a["costWeek"]} for a in v["accounts"]]
    return {"ok": True, "ready": v["ready"], "why": v["why"], "config": cfg, "accounts": v["accounts"], "alerts": route("alerts", {"config": cfg, "accounts": host_rows}),
            "fields": {"jobTypes": _job_types(), "models": ["fable", "opus"], "priorities": ["P0", "P1", "P2", "P3"], "profiles": ["all"], "subs": ["any", "busy"]}, "note": NOTE}


def _job_types() -> list[str]:
    """build (orchestrator builds), agent-job, and every job-type@1 asset id (framework/assets/job-type)."""
    out = ["build", "agent-job"]
    try:
        out += sorted(p.stem for p in (ROOT / "framework" / "assets" / "job-type").glob("*.json"))
    except OSError:
        pass
    return out


def preview(job: Any) -> dict[str, Any]:
    v = view()
    rows = [{"name": a["name"], "kind": a["kind"], "active": a["active"], "hasKey": a.get("hasKey", True), "limited": a["limited"],
             "running": len(a["running"]) + int(a.get("queued") or 0), "queued": a["queued"], "costToday": a["costToday"], "costWeek": a["costWeek"]} for a in v["accounts"]]
    return route("decide", {"config": _raw_config(), "accounts": rows, "job": _body_dict(job)})


@router.get("/routing")
def get_routing(request: Request) -> dict[str, Any]:
    _who(request)
    return routing_view()


@router.put("/routing")
async def put_routing(request: Request) -> dict[str, Any]:
    by = _who(request)
    b = await _body(request)
    cfg = await run_in_threadpool(_save_config, _body_dict(b.get("config")), by, _owner(request))
    return {"ok": True, "config": cfg, "message": "Job routing saved."}


@router.post("/routing/settings")
async def routing_settings(request: Request) -> dict[str, Any]:
    by = _who(request)
    b = await _body(request)

    def change() -> dict[str, Any]:
        cfg = config()
        if "interactiveTakesJobs" in b:
            cfg["interactiveTakesJobs"] = bool(b["interactiveTakesJobs"])
        for k in ("building", "queue"):
            if k in b:
                cfg["limits"][k] = b[k]
        return _save_config(cfg, by, _owner(request))

    cfg = await run_in_threadpool(change)
    return {"ok": True, "config": cfg, "message": f"Console account takes jobs: {'on' if cfg['interactiveTakesJobs'] else 'off'} · {cfg['limits']['building']} building · {cfg['limits']['queue']} queued per account."}


@router.post("/routing/rule")
async def routing_rule(request: Request) -> dict[str, Any]:
    by = _who(request)
    b = await _body(request)
    op, rid = b.get("op"), str(b.get("id") or "")

    def change() -> dict[str, Any]:
        cfg = config()
        rules = cfg["rules"]
        idx = next((i for i, r in enumerate(rules) if r["id"] == rid), -1)
        if op != "add" and idx < 0:
            raise HTTPException(404, f"No rule {rid or '(no id)'}.")
        if op == "add":
            at = b.get("at")
            rules.insert(max(0, min(len(rules), int(at))) if isinstance(at, int) else len(rules), _body_dict(b.get("rule")))
        elif op == "update":
            r = _body_dict(b.get("rule"))
            rules[idx] = {**rules[idx], **r, "when": {**rules[idx]["when"], **_body_dict(r.get("when"))}, "id": rid}
        elif op == "remove":
            rules.pop(idx)
        elif op in ("enable", "disable"):
            rules[idx]["enabled"] = op == "enable"
        elif op == "move":
            to = b.get("to")
            dest = idx - 1 if to == "up" else idx + 1 if to == "down" else int(to) if isinstance(to, int) else idx
            rules.insert(max(0, min(len(rules) - 1, dest)), rules.pop(idx))
        else:
            raise HTTPException(400, "op is add, update, remove, move, enable or disable.")
        return _save_config(cfg, by, _owner(request))

    cfg = await run_in_threadpool(change)
    return {"ok": True, "rules": cfg["rules"], "message": f"Rule {op}: done."}


@router.post("/routing/api")
async def routing_api(request: Request) -> dict[str, Any]:
    by = _who(request)
    b = await _body(request)
    op, name = b.get("op"), clean_name(b.get("name"))

    def change() -> dict[str, Any]:
        cfg = config()
        api = cfg["api"]
        if op == "add":
            api[name] = {"label": str(b.get("label") or api.get(name, {}).get("label") or name)[:40], "enabled": True,
                         "dailyCapUsd": b.get("dailyCapUsd", 0), "weeklyCapUsd": b.get("weeklyCapUsd", 0), "alertAt": b.get("alertAt", 0.8)}
        elif name not in api:
            raise HTTPException(404, f"{name} is not an API account here: add it first.")
        elif op == "remove":
            api.pop(name)
        elif op in ("enable", "disable"):
            api[name]["enabled"] = op == "enable"
        elif op == "caps":
            for k in ("dailyCapUsd", "weeklyCapUsd", "alertAt", "label"):
                if k in b:
                    api[name][k] = b[k]
        else:
            raise HTTPException(400, "op is add, remove, enable, disable or caps.")
        return _save_config(cfg, by, _owner(request))

    cfg = await run_in_threadpool(change)
    a = cfg["api"].get(name)
    msg = f"{a['label'] or name}: {'on' if a['enabled'] else 'off'} · ${a['dailyCapUsd']}/day · ${a['weeklyCapUsd']}/week" if a else f"{name} is no longer an API account."
    return {"ok": True, "api": cfg["api"], "message": msg}


@router.post("/routing/test")
async def routing_test(request: Request) -> dict[str, Any]:
    _who(request)
    b = await _body(request)
    d = await run_in_threadpool(preview, b.get("job") if "job" in b else b)
    return {"ok": True, **d}


@router.post("/label")
async def label(request: Request) -> dict[str, Any]:
    by = _who(request)
    b = await _body(request)
    name, text = clean_name(b.get("name")), str(b.get("label") or "").strip()[:40]

    def change() -> dict[str, Any]:
        cfg = config()
        if name in cfg["api"]:
            cfg["api"][name]["label"] = text
        else:
            cfg["perAccount"][name] = {**cfg["perAccount"].get(name, {}), "label": text}
        return _save_config(cfg, by, True)

    await run_in_threadpool(change)
    return {"ok": True, "name": name, "label": text, "message": f"{name} is shown as {text or name}."}


@router.post("/signin")
async def signin(request: Request) -> dict[str, Any]:
    by = _who(request)
    name = await _name(request)
    return await run_in_threadpool(ask, "signin", name, by)


@router.post("/remove")
async def remove(request: Request) -> dict[str, Any]:
    by = _who(request)
    name = await _name(request)
    return await run_in_threadpool(ask, "remove", name, by)


def worker_health() -> dict[str, Any]:
    """Systems check: a job needs an account that can run it."""
    v = view()
    if not v["ready"]:
        return {"status": "unknown", "summary": v["why"] or "Can't read the VPS host.", "unreachable": True}
    rows = [a for a in v["accounts"] if a["kind"] == "subscription" and a.get("takesJobs", a["role"] == "worker")]
    if not rows:
        return {"status": "warn", "summary": "No subscription account takes headless jobs: Job routing → Workers."}
    free = [a for a in rows if not a["limited"]]
    if free:
        return {"status": "ok", "summary": f"{len(free)} of {len(rows)} Claude accounts can take headless jobs."}
    ends = sorted(a["limited"]["until"] for a in rows if a["limited"])
    return {"status": "error", "summary": f"No Claude account can take jobs{f' until {ends[0]}' if ends else ''}: new builds wait or run on the console's account."}


def api_health() -> dict[str, Any]:
    """Systems check: API accounts near or over a spend cap, or set up without a key."""
    try:
        alerts = routing_view()["alerts"]
    except HTTPException as e:
        return {"status": "unknown", "summary": str(e.detail)[:200], "unreachable": True}
    if not alerts:
        return {"status": "ok", "summary": "API accounts are under their spend caps."}
    worst = "error" if any(a["level"] == "error" for a in alerts) else "warn"
    return {"status": worst, "summary": "; ".join(a["text"] for a in alerts)[:300]}


# ------------------------------------------------------------------ account-switch@1 (framework/spec/ACCOUNT-SWITCH.md)

LOCAL_WORKERS = ROOT / "deploy" / "claude-workers.mjs"
SWITCH_HEALTH_ID = "claude-account-wait"


def switch_cli(*args: str, timeout: int = 30) -> dict[str, Any]:
    """`claude-workers.mjs <args> --json` here (the switch log is the accounts/switches data on /projects). → the JSON
    answer, or {"error": …}. Every argument is a fixed word or a value the caller checked."""
    try:
        p = subprocess.run(["node", str(LOCAL_WORKERS), *args, "--json"], capture_output=True, text=True, timeout=timeout, cwd=str(ROOT))
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"error": str(e)[:200]}
    lines = (p.stdout or "").strip().splitlines()
    try:
        return json.loads(lines[-1]) if lines else {"error": (p.stderr or "no output").strip()[-300:]}
    except json.JSONDecodeError:
        return {"error": (p.stderr or p.stdout).strip()[-300:]}


def wait_health() -> dict[str, Any]:
    """Systems check: red while any job waits for an account with its model (which model, how many, since when)."""
    r = switch_cli("waiting")
    if "error" in r:
        return {"status": "unknown", "summary": f"Can't read the account switch log: {r['error']}"[:300], "unreachable": True}
    rows = r.get("byModel") or []
    if not rows:
        return {"status": "ok", "summary": "No job is waiting for a Claude account."}
    parts = [f"{x.get('jobs', 0)} job(s) wait for {x.get('model', '?')} since {str(x.get('since', ''))[:16].replace('T', ' ')}"
             + (f", first account back {str(x.get('retryAt'))[:16].replace('T', ' ')}" if x.get("retryAt") else "") for x in rows]
    return {"status": "error", "summary": ("No account has the model left: " + "; ".join(parts) + ".")[:400],
            "details": {"byModel": rows, "waiting": [{k: w.get(k) for k in ("id", "job", "jobKind", "build", "step", "model", "waitReason", "retryAt", "at")} for w in (r.get("waiting") or [])][:50]},
            "link": "view:claude-accounts/tab:switches"}


def retry_waiting(by: str = "console") -> dict[str, Any]:
    """Auto fix: re-run the retry pass (resume every waiting job whose account is back; nothing is killed or started)."""
    r = switch_cli("retry-waiting")
    if "error" in r:
        return {"state": "failed", "message": str(r["error"])[:200]}
    n = len(r.get("resumed") or [])
    return {"state": "done", "message": f"Resumed {n} waiting job(s) on an account with their model." if n else "Nothing to resume yet: no account with the waiting jobs' model is back."}


SINCE = re.compile(r"[0-9TZ:.+-]{1,40}")
OUTCOMES = ("switched", "waiting", "resumed", "dropped")


def switches_view(build: str = "", account: str = "", since: str = "", outcome: str = "", limit: int = 200) -> dict[str, Any]:
    """GET switches: the switch log, newest first (account-switch@1 records from the accounts/switches table)."""
    args = ["switches"]
    if build:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,80}", build):
            raise HTTPException(422, "build: a build id (lower-case letters, digits, dashes).")
        args += ["--build", build]
    if account:
        args += ["--account", clean_name(account)]
    if since:
        if not SINCE.fullmatch(since):
            raise HTTPException(422, "since: an ISO time or epoch milliseconds.")
        args += ["--since", since]
    if outcome:
        if outcome not in OUTCOMES:
            raise HTTPException(422, f"outcome: one of {', '.join(OUTCOMES)}.")
        args += ["--outcome", outcome]
    args += ["--limit", str(max(1, min(int(limit or 200), 1000)))]
    r = switch_cli(*args)
    if "error" in r:
        raise HTTPException(503, f"Can't read the switch log: {r['error']}"[:300])
    return {"switches": r.get("switches") or []}


def waiting_view() -> dict[str, Any]:
    """GET waiting: the jobs waiting for an account with their model, and the totals per model."""
    r = switch_cli("waiting")
    if "error" in r:
        raise HTTPException(503, f"Can't read the switch log: {r['error']}"[:300])
    return {"waiting": r.get("waiting") or [], "byModel": r.get("byModel") or []}


@router.get("/switches")
async def get_switches(build: str = "", account: str = "", since: str = "", outcome: str = "", limit: int = 200) -> dict[str, Any]:
    return await run_in_threadpool(switches_view, build, account, since, outcome, limit)


@router.get("/waiting")
async def get_waiting() -> dict[str, Any]:
    return await run_in_threadpool(waiting_view)


@router.post("/retry-waiting")
async def post_retry_waiting() -> dict[str, Any]:
    return await run_in_threadpool(retry_waiting)


def settings_view() -> dict[str, Any]:
    """The plugin's settings (claudeAccounts.*): apiOverflow = a job whose account hit a limit may move to an API account
    with its model once no subscription has it left (account-switch@1; default off)."""
    on = bool(config().get("apiOverflow"))
    return {"apiOverflow": on, "claudeAccounts.apiOverflow": on,
            "help": "API overflow: when no subscription account has a job's model left, the job may move to an API account with that model (it is billed per token). Off: the job waits for a subscription."}


def set_overflow(on: bool, by: str, owner: bool) -> dict[str, Any]:
    """Turn API overflow on or off. On sends jobs to paid API accounts, so it is Brett's own click (like a raised cap);
    off is anyone's."""
    if on and not owner:
        raise HTTPException(403, "Turning API overflow on sends jobs to paid API accounts: that is Brett's own click in the console (or `claude-workers.mjs overflow on` on the VPS). Turning it off is fine.")
    _save_config({**config(), "apiOverflow": bool(on)}, by, owner)
    return {"ok": True, **settings_view(), "message": f"API overflow {'on: a job with no subscription left for its model may move to an API account' if on else 'off: a job with no subscription left for its model waits for one'}."}


@router.get("/settings")
async def get_settings() -> dict[str, Any]:
    return await run_in_threadpool(settings_view)


@router.post("/settings")
async def post_settings(request: Request) -> dict[str, Any]:
    by = _who(request)
    b = await _body(request)
    v = b.get("apiOverflow", b.get("claudeAccounts.apiOverflow", b.get("overflow")))
    if isinstance(v, str):
        v = {"on": True, "true": True, "off": False, "false": False}.get(v.strip().lower())
    if not isinstance(v, bool):
        raise HTTPException(422, "apiOverflow is true or false (on / off).")
    return await run_in_threadpool(set_overflow, v, by, _owner(request))


class AccountsService:
    """axf.claude-accounts@1: the accounts on the VPS (no credentials) and the one held switch."""

    def view(self) -> dict[str, Any]:
        return view()

    def use(self, name: str, by: str) -> dict[str, Any]:
        return ask("use", clean_name(name), by)

    def mode(self) -> dict[str, Any]:
        """The account mode (one | multi), the one-account pick and what can be picked. Read-only: the mode and the pick
        change only by Brett's own click (POST mode)."""
        return mode_view()

    def build_account(self) -> dict[str, Any]:
        """The same view under its older name: `buildAccount` = the account every build is held to ('' = none)."""
        return mode_view()

    def set_build_account(self, name: str, by: str) -> dict[str, Any]:
        """Refused: another plugin can't pick the account. It is Brett's own click."""
        raise HTTPException(403, OWNER_ONLY)

    def routing(self) -> dict[str, Any]:
        """Job routing for other plugins (the Build orchestrator's settings): API accounts with their caps, alert level and
        on/off, the routing rules in order, the spend alerts. Read-only; changes go through POST /routing/api and /routing/rule."""
        v = routing_view()
        cfg = v["config"]
        spend = {a["name"]: a.get("spend") for a in v["accounts"] if a.get("kind") == "api"}
        keys = {a["name"]: a.get("hasKey", True) for a in v["accounts"]}
        return {"ready": v["ready"], "why": v["why"], "alerts": v["alerts"], "rules": cfg.get("rules") or [],
                "api": [{"name": n, **c, "hasKey": keys.get(n, False), "spend": spend.get(n)} for n, c in (cfg.get("api") or {}).items()]}


plugin_services.provide("axf.claude-accounts@1", AccountsService(), FOLDER)


def _register_health(tries: int = 12) -> None:
    svc = plugin_services.get("axf.health@1")
    if svc is not None:
        svc.register({"id": "claude-workers", "label": "Claude worker accounts", "run": worker_health, "severity": "warn", "service": "claude", "order": 62,
                      "breaks": "New headless builds run on the console's own account until a worker can take them.",
                      "instructions": ["Builds → Claude accounts shows when each worker comes back. Sign a worker in again there if its login failed."]}, owner=FOLDER)
        svc.register({"id": "claude-api-spend", "label": "Claude API accounts", "run": api_health, "severity": "warn", "service": "claude", "order": 63,
                      "breaks": "An API account at its daily or weekly cap takes no more jobs; one without a key takes none at all.",
                      "instructions": ["Settings → Plugins → Claude accounts → Job routing shows each API account's spend and caps. Only your own click raises a cap.",
                                       "No key yet: Terminal → VPS host, run `claude-account savekey <name>` (e.g. hulu-api) and paste the key at the hidden prompt."]}, owner=FOLDER)
        svc.register({"id": SWITCH_HEALTH_ID, "label": "Jobs waiting for a Claude account", "run": wait_health, "severity": "error", "service": "claude", "order": 61, "interval": 120,
                      "breaks": "A build step, lander fix, Autofixer run or split hit its account's limit and no other account has its model: it waits (the model is never changed).",
                      "fix": {"type": "action", "label": "Auto fix"},
                      "autoFix": {"label": "Re-run the retry pass", "run": retry_waiting, "mode": "auto"},
                      "links": [{"label": "Open Claude accounts → Switches", "href": "view:claude-accounts/tab:switches"}],
                      "instructions": ["`node deploy/claude-workers.mjs waiting` lists the waiting jobs; `retry-waiting` resumes the ones whose account is back (the watchdog does it every pass).",
                                       "To go on now: sign in or add an account with that model (Builds → Claude accounts), or turn API overflow on: `node deploy/claude-workers.mjs overflow on`."]}, owner=FOLDER)
    elif tries > 0:  # plugins load in any order
        timer = threading.Timer(5.0, _register_health, args=(tries - 1,))
        timer.daemon = True
        timer.start()


_register_health()
