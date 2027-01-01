#!/usr/bin/env python3
"""The new console's pipeline, on the VPS host: one pass of host/driver.py per lane, made at once when a run of the
pipeline ends (the wake-up), and every minute by the cron line deploy/install-devconsole.sh installs (the sweep).

    python3 apps/devconsole/plugins/pipeline/drive.py pass [--dry-run]   one pass (dry run: say what is there, move nothing)
    python3 apps/devconsole/plugins/pipeline/drive.py status             the switch, who drives, what is running
    python3 apps/devconsole/plugins/pipeline/drive.py wake [why]         one pass now, queued behind a running one
    python3 apps/devconsole/plugins/pipeline/drive.py wake-after <run> <since>   a run's waker: wait for its end, then wake

**The wake-up** (Jan 1 2027, Brett: "as soon as that shit's done, it starts"). Every run a pass starts (a step, a re-run,
a fix run) gets a waker (host/launcher.py `start_waker`) that waits for the run's session-end line and then runs
`wake`: one normal pass, with its switch, pause, throttle and lock, which checks the step off and starts every step
whose whole wait list is done, as far as the slots go. There is no second way to start a step. A wake-up during a
pass makes one more pass right after it; many at once make one (`wake`); never two passes at once. The cron line is
the sweep, every minute, for a wake-up that got lost (a crash, a restart). Runs that were going before the wake-up
landed have no waker: the sweep collects them as before.

Why on the host: the pipeline's hands are git worktrees off the checkout, `gh`, and headless Claude runs through
deploy/claude-headless.sh with the Claude logins and tmux the host has; the console's container has none of them (it
cannot even write a file). So this process runs the pieces (host/) and reaches Build Studio only through the new
console's shell (host/door.py: Build Studio's `pipeline.*` commands of PIPELINE.md). It does not need the old
console: it asks it nothing and nothing here fails when it is gone.

What a pass does, in order:

1. **One pass at a time, one pipeline at a time.** It takes the lock the old pipeline's cron takes
   (`/run/axf-pipeline-v1.lock`), so a pass of this pipeline and one of the old never run together on this host.
2. **The switch.** It asks the plugin (`pipeline.switch`). Off (the start): nothing is taken, started or reported; if
   Build Studio still shows this pipeline as on, it is told once that it is off, so the driver can be handed back.
   A console that does not answer, or a plugin that is not there: nothing, and the next pass asks again.
3. **Never two pipelines.** Build Studio must say this one drives (`driver.on`; while the old Build Studio drives it
   hands out nothing and refuses the hello). And when the old pipeline's own switch can be read on this host and says
   it is still on, this pipeline does not start: it says so on its screen and tells Brett, once.
4. **Hello** (`build-studio.pipeline.hello`), which also tells this pass the driver's epoch; every report carries it.
5. **The rules** are read through the rules store's one door (deploy/rules-brief.mjs list) and handed in with every
   ask for builds, as the contract says; Build Studio writes them into each step's brief.
6. The live lane's pass, then the test lane's (host/driver.py), with the throttle first (host/throttle.py).
7. What the pass did is posted to the plugin (`pipeline.pass`: its screen and "pipeline status" show it), and Brett is
   told what he has to know (`tell`), then a last hello carries the state (working, stuck, paused) and the note.

**It survives a restart in the middle of a step.** Nothing is kept in this process or in a file of its own: a run is
a tmux session of the host launcher, its start is a git ref, its end a line of the launcher's own log, and every
status is Build Studio's. A pass that is cut off (the console restarts, the host reboots) is simply made again: a
step reported running whose launch never happened goes back to start, a run that died with the host is seen as hung
and re-run, an ended run is collected.

Alerts (`tell`): one per build and reason, kept in the plugin's own table on axHub (`pipeline.alert`), shown on its
screen. A reason that is STUCK_ALERT_S old turns loud once; loud alerts, a build given up on and an account that needs
a sign-in also go out through the axHub tool named in AXF_PIPELINE_ALERT_TOOL (a text or mail sender, `service.tool`,
with AXF_PIPELINE_ALERT_ARGS), once each, as a second road. The first road is the console's own: its Phone Connect
plugin hears a loud alert and sends it to the phone (deploy/devconsole-phone.mjs carries it). With no tool set
that is the only road; a tool that is set and fails is told once, as an alert.

**A step that failed once and moved to a sub build** (Dec 31 2026, host/subbuild.py) is told once per sub build, as a
warning with one phone notice: what goes on, what moved and why it failed. Nothing is stuck and nothing needs his
hands but his word: the sub build waits for it in Build Studio. Its alert's key is the sub build's id, so a move that
is told again (after a restart) is never said twice.

**A build that could use more slots than it does** (Dec 29 2026) is told as a warning with one phone notice and no
second road (it is advice, nothing is stuck): after a split, a build of three or more steps that never runs two side
by side (`more-slots`, with what ties its steps together), and step slots that stayed free for IDLE_SLOTS_S while a
step that could start waited for its round (`idle-slots`: quiet when first seen, told once it has lasted, written
into the build's split log, closed when it is over).

Env (names only; each from the environment, else AXF_PIPELINE_ENV, default /etc/devconsole/pipeline.env, never
printed): AXF_PIPELINE_DOOR, AXF_DEVCONSOLE_CONTAINER, AXF_DEVCONSOLE_DOMAIN (host/door.py), AXF_PIPELINE_V1_DIR
(worktrees and briefs, default /root/axf-builds/pv1), AXF_PIPELINE_REPO (the checkout worktrees are made from, default
this checkout), AXF_PIPELINE_LOCK, AXF_PIPELINE_OLD (the old pipeline's switch: `off` = do not look), AXHUB_URL /
AXHUB_TOKEN, AXF_PIPELINE_ALERT_TOOL, AXF_PIPELINE_ALERT_ARGS, AXF_RULES_URL, AXF_PIPELINE_WAKE_LOCK (the wake-up's place
in line, default the pass lock + `.wake`), AXF_PIPELINE_WAKE_WAIT_S (how long a wake-up waits for a running pass,
WAKE_WAIT_S), AXF_PIPELINE_WAKE_MAX_S / AXF_PIPELINE_WAKE_OWNER (host/launcher.py: when a waker stops waiting).
"""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import time
import types
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]  # apps/devconsole/plugins/pipeline -> the checkout
PLUGIN = "pipeline"
SOURCE = "pipeline"
LOCK = "/run/axf-pipeline-v1.lock"   # the very file the old pipeline's cron locks: never a pass of each at once
ENV_FILE = "/etc/devconsole/pipeline.env"
OLD_CRON = "/etc/cron.d/axf-pipeline-v1"
OLD_ENV = "/opt/axf/.axf-console/env"
OLD_URL = "https://console.amberxai.com"

WAKE_ENV = "AXF_PIPELINE_WAKE"   # launcher.WAKE_ENV: "on" for the length of a pass, so the runs it starts get a waker
WAKE_SETTLE_S = 1.5   # a wake-up waits this long in line first: runs that end at the same moment make one pass
WAKE_WAIT_S = 960     # a wake-up waits this long at the most for a running pass to end (a pass is cut off at PASS_CAP_S)
WAKE_LOCK_POLL_S = 0.25
PASS_CAP_S = 900   # a pass is cut off after this long: the `timeout 900` of the cron line deploy/install-devconsole.sh installs
STUCK_ALERT_S = 15 * 60
IDLE_SLOTS_S = 10 * 60   # step slots free this long while a step that could start waits: Brett is told once
SEVERITIES = ["info", "success", "warning", "error", "critical"]


def setting(name: str) -> str:
    """A value from the environment, else from the pipeline's env file on the host (never printed)."""
    t = os.environ.get(name, "").strip()
    if t:
        return t
    f = Path(os.environ.get("AXF_PIPELINE_ENV") or ENV_FILE)
    try:
        lines = f.read_text().splitlines() if f.is_file() else []
    except OSError:
        lines = []
    for line in lines:
        if line.startswith(f"{name}="):
            return line.split("=", 1)[1].strip().strip("'\"")
    return ""


def load_pipeline():
    """The pieces (host/) as one package, and the door's module. Nothing of the console is imported."""
    os.environ.setdefault("AXF_PIPELINE_V1_DIR", setting("AXF_PIPELINE_V1_DIR") or "/root/axf-builds/pv1")
    os.environ.setdefault("AXF_PIPELINE_REPO", setting("AXF_PIPELINE_REPO") or str(REPO))
    name = "axf_devconsole_pipeline"
    if name in sys.modules:
        pv = sys.modules[name]
    else:
        spec = importlib.util.spec_from_file_location(name, HERE / "host/__init__.py", submodule_search_locations=[str(HERE / "host")])
        pv = importlib.util.module_from_spec(spec)
        sys.modules[name] = pv
        spec.loader.exec_module(pv)
    return pv, importlib.import_module(name + ".driver"), importlib.import_module(name + ".door")


def lock(path: str = "", wait_s: float = 0) -> Any:
    """The one-pass lock, or None when another pass holds it (this pipeline's, or the old pipeline's on this host).
    `wait_s`: wait that long for it to come free first (a wake-up queued behind a running pass). `path`: another lock
    file (the wake-up's own, WAKE_LOCK)."""
    import fcntl
    path = path or setting("AXF_PIPELINE_LOCK") or LOCK
    try:
        fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o644)
    except OSError:
        return types.SimpleNamespace(fd=None)   # nowhere to lock (not root, a scratch box): the pass runs
    until = time.time() + wait_s
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return types.SimpleNamespace(fd=fd)
        except OSError:
            if time.time() >= until:
                os.close(fd)
                return None
            time.sleep(WAKE_LOCK_POLL_S)


def unlock(held: Any) -> None:
    if held is not None and held.fd is not None:
        os.close(held.fd)
        held.fd = None


# ── the wake-up ─────────────────────────────────────────────────────────────────────────────────────────────────────

def wake(why: str = "") -> int:
    """One normal pass, now, because a run of this pipeline ended (`drive.py wake`, started by the run's waker).

    Never two passes at once, and never a wake-up lost: the wake-up first takes its own lock (WAKE_LOCK, never waiting).
    Who has it is the one wake-up in line: it waits up to WAKE_WAIT_S for the one-pass lock (a pass that is running
    ends first), lets its place in line go the moment it has the pass lock, and makes one pass. A wake-up that finds
    the place in line taken ends at once: the one in line has not started its pass yet, so that pass sees this run's
    end too. So a wake-up during a pass makes one more pass right after it, and many at once make one, not one each.
    It waits WAKE_SETTLE_S in line first, so runs that end at the same moment are one pass. A wait that runs out
    (a pass that hangs) leaves it to the sweep."""
    try:
        wait_s = float(setting("AXF_PIPELINE_WAKE_WAIT_S") or WAKE_WAIT_S)
    except ValueError:
        wait_s = WAKE_WAIT_S
    queued = lock(setting("AXF_PIPELINE_WAKE_LOCK") or (setting("AXF_PIPELINE_LOCK") or LOCK) + ".wake")
    if queued is None:
        print(f"drive: wake-up ({why or 'a run ended'}): one is already in line for the next pass; it sees this one too")
        return 0
    try:
        time.sleep(WAKE_SETTLE_S)
        held = lock(wait_s=wait_s)
    finally:
        unlock(queued)   # from here a new wake-up makes one more pass after this one
    if held is None:
        print(f"drive: wake-up ({why or 'a run ended'}): the pass lock stayed taken for {int(wait_s)} s; the sweep picks it up")
        return 0
    import signal
    signal.alarm(PASS_CAP_S)   # cut off like the cron line's `timeout 900`: a wake-up's pass that hangs never holds the lock for good
    try:
        print(f"drive: woken ({why or 'a run ended'}) at {time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}")
        sys.stdout.flush()
        return one_pass(wakers=True)
    finally:
        signal.alarm(0)
        unlock(held)


def wake_after(name: str, since: float) -> int:
    """The waker of one run (host/launcher.py start_waker): wait for the run's end, then wake the pipeline. It ends by
    itself: at the run's end, after launcher.WAKE_MAX_S, or once the launcher's events folder is gone."""
    pv, _driver, _studio = load_pipeline()
    end = pv.launcher.wait_end(name, since)
    if end is None:
        return 0
    return wake(f"{name} ended, exit {end.get('exit')}")


def old_pipeline_on() -> str:
    """Why this pipeline may not run because the old one still does ('' = it does not, or it cannot be told).

    The old pipeline runs from its own cron file and only while its plugin is switched on in the old console. Both
    are looked at, read only: the cron file on this host, then the old console's answer for the plugin's status with
    the old console's own token from its env file (200 = on, 404 = off). Anything else (no cron file, no token, no
    answer: the old console is gone or down) says nothing, and the driver lock in Build Studio is what holds."""
    how = (setting("AXF_PIPELINE_OLD") or "").strip()
    if how == "off":
        return ""
    if how.startswith("http://127.0.0.1:") or how.startswith("http://localhost:"):   # a stand-in (tests)
        url, token = how, "test"
    else:
        if not Path(OLD_CRON).is_file():
            return ""
        url, token = OLD_URL, ""
        try:
            for line in Path(OLD_ENV).read_text().splitlines():
                if line.startswith("AXF_TOKEN="):
                    token = line.split("=", 1)[1].strip().strip("'\"")
        except OSError:
            return ""
        if not token:
            return ""
    req = urllib.request.Request(f"{url.rstrip('/')}/api/plugins/pipeline-v1/status", headers={"Authorization": f"Bearer {token}", "User-Agent": "axf-devconsole-pipeline"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            if r.status == 200:
                return ("the old pipeline (Pipeline v1 in the old console) is still switched on. Two pipelines never run at once: "
                        "switch it off in the old console (Settings → Plugins → Pipeline v1), and this one starts on its next pass")
    except (urllib.error.HTTPError, OSError):
        return ""
    return ""


def read_rules() -> dict[str, Any]:
    """The rules every build follows, through the rules store's one door (deploy/rules-brief.mjs list): {state: store |
    defaults | unreachable, version, rules: [{id, title, text, appliesTo}], reason}. Unreachable hands in no rules: the
    launcher then puts them into each brief when the run starts, and waits for the store rather than guess."""
    tool = REPO / "deploy/rules-brief.mjs"
    try:
        out = subprocess.run(["node", str(tool), "list", "--json"], capture_output=True, text=True, timeout=60, env={**os.environ, **({"AXHUB_TOKEN": setting("AXHUB_TOKEN")} if setting("AXHUB_TOKEN") else {})})
        got = json.loads(out.stdout or "null") if out.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired, ValueError):
        got = None
    if not isinstance(got, dict) or not isinstance(got.get("rules"), list):
        return {"state": "unreachable", "version": "", "rules": [], "reason": "the rules could not be read on this host (deploy/rules-brief.mjs list)"}
    return {"state": str(got.get("state") or "unreachable"), "version": str(got.get("version") or ""), "reason": str(got.get("reason") or ""),
            "rules": [r for r in got["rules"] if isinstance(r, dict) and r.get("state", "on") == "on"]}


# ── telling Brett ───────────────────────────────────────────────────────────────────────────────────────────────────

class Teller:
    """The alerts of one pass: the plugin's own table through its commands, and the other way out for loud ones."""

    def __init__(self, door: Any, refused: type):
        self.door, self.Refused = door, refused

    def open(self) -> dict[str, dict]:
        try:
            got = self.door.run(f"{PLUGIN}.alerts", {"open": True})
        except self.Refused:
            return {}
        return {str(a.get("key")): a for a in got.get("alerts") or [] if isinstance(a, dict) and not a.get("resolved")}

    def alert(self, severity: str, key: str, title: str, body: str, meta: dict | None = None, phone: bool = False) -> None:
        """Keep one alert. `phone`: it goes to the phone once even though it is not loud (advice, not a stuck build)."""
        try:
            self.door.run(f"{PLUGIN}.alert", {"severity": severity, "key": key[:200], "title": title[:200], "body": body[:1500], **({"meta": meta} if meta else {}),
                                              **({"phone": True} if phone else {})})
        except self.Refused as e:
            print(f"drive: alert not kept ({e})", file=sys.stderr)

    def resolve(self, keys: list[str]) -> None:
        if not keys:
            return
        try:
            self.door.run(f"{PLUGIN}.alert.resolve", {"keys": keys})
        except self.Refused:
            pass

    def other_way(self, title: str, body: str) -> str:
        """A loud alert by a second road, when one is set on this host (an axHub text or mail tool): 'sent by <tool>'.
        The first road needs nothing here: a loud alert kept in the console is told to the phone by the console's Phone
        Connect plugin, which hears it. With no second road set that is all there is, and it is enough. A second road
        that is set and does not work is told once, as an alert."""
        tool = setting("AXF_PIPELINE_ALERT_TOOL")
        if tool:
            try:
                args = json.loads(setting("AXF_PIPELINE_ALERT_ARGS") or '{"title": "{title}", "body": "{body}"}')
                hub_call(tool, _fill(args, title, body), {"title": f"Pipeline alert by {tool}: {title}"[:120],
                                                          "description": f"A second road for the pipeline's loud alerts, beside the phone notice the console sends itself: this one goes out through {tool}. It only sends this one message."})
                return f"sent by {tool}"
            except (HubRefused, ValueError) as e:
                why = f"{tool} did not send it ({getattr(e, 'detail', '') or e})"
        else:
            return "by Phone Connect"
        self.alert("warning", f"{SOURCE}:unreachable", "The second road for pipeline alerts did not work",
                   f"{why}. The alert is on the Pipeline's screen and goes to the phone through Phone Connect: {title}")
        return f"no way: {why}"[:200]


class HubRefused(Exception):
    def __init__(self, detail: str):
        super().__init__(detail)
        self.detail = detail


def _fill(v, title: str, body: str):
    if isinstance(v, str):
        return v.replace("{title}", title).replace("{body}", body)
    if isinstance(v, dict):
        return {k: _fill(x, title, body) for k, x in v.items()}
    return [_fill(x, title, body) for x in v] if isinstance(v, list) else v


def hub_call(tool: str, arguments: dict, reason: dict, timeout: int = 40) -> str:
    """One `call` on axHub (MCP over https, the hub's own token, sent nowhere else). Returns the hub's answer text; a
    held veto call counts as sent (the hub runs it). Raises HubRefused when the hub refuses or can't be reached."""
    url, tok = (setting("AXHUB_URL") or "https://axhub.amberxai.com").rstrip("/"), setting("AXHUB_TOKEN")
    if not tok or not url.startswith("https://"):
        raise HubRefused("no axHub token here (AXHUB_TOKEN)")

    def rpc(method: str, params: dict, sid: str = "") -> tuple[dict, str]:
        req = urllib.request.Request(f"{url}/mcp", method="POST", data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                     headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                                              "X-Axhub-Session": "devconsole-pipeline-driver", **({"Mcp-Session-Id": sid} if sid else {})})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw, sid = r.read().decode(errors="replace"), r.headers.get("mcp-session-id") or sid
        except urllib.error.HTTPError:
            raise HubRefused("axHub refused the call") from None
        except OSError as e:
            raise HubRefused(f"axHub could not be reached ({type(e).__name__})") from None
        msgs = [json.loads(ln[5:]) for ln in raw.splitlines() if ln.startswith("data:") and ln[5:].strip()] if raw.lstrip().startswith(("event:", "data:")) else [json.loads(raw or "{}")]
        msg = next((m for m in reversed(msgs) if "result" in m or "error" in m), {})
        if "error" in msg:
            raise HubRefused(str(msg["error"].get("message", "axHub error"))[:300])
        return msg.get("result") or {}, sid

    _res, sid = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "axf-devconsole-pipeline-driver", "version": "1"}})
    res, _sid = rpc("tools/call", {"name": "call", "arguments": {"tool": tool, "arguments": arguments, "reason": reason}}, sid)
    text = "\n".join(c.get("text", "") for c in res.get("content") or [] if isinstance(c, dict))
    if res.get("isError") and "held" not in text:
        raise HubRefused(text[:300] or "axHub answered an error")
    return text


def tell_signin(t: Teller, out: dict, open_: dict, back=None) -> None:
    """One alert per account that needs a sign-in (error, once, and the other way out) or is at its usage limit (a
    warning, once: nothing needs his hands). It resolves when `back(account, since)` says the account worked again."""
    need: dict[str, dict] = {}
    for x in out.get("signin") or []:
        if x.get("account"):
            need.setdefault(x["account"], x)
    for acct, x in need.items():
        if x.get("kind") == "usage":
            key = f"{SOURCE}:limit:{acct}"
            if key not in open_:
                t.alert("warning", key, f"Claude account {acct} is at its usage limit",
                        f"{x.get('title') or x.get('id')}: {x.get('why') or ''}\nWhat the pipeline is doing: {x.get('doing') or 'the build waits'}\n"
                        "Nothing needs a sign-in: it comes back by itself when the limit resets. To go sooner, add or free another Claude account.", {"account": acct})
            continue
        key = f"{SOURCE}:signin:{acct}"
        if key in open_:
            continue
        title = f"Claude account {acct} needs a sign-in"
        body = (f"Its login ended and can't renew itself. {x.get('title') or x.get('id')}: {x.get('why') or ''}\n"
                f"What the pipeline is doing: {x.get('doing') or 'the build waits'}\nSign it in on the VPS: node deploy/claude-login.mjs (account {acct}).")
        how = t.other_way(title, body)
        t.alert("error", key, title, body, {"account": acct, "otherWay": how})
    gone = []
    for key, a in open_.items():
        pre = next((p for p in (f"{SOURCE}:signin:", f"{SOURCE}:limit:") if key.startswith(p)), "")
        acct = key[len(pre):]
        if pre and acct not in need and back is not None:
            try:
                if back(acct, float(a.get("firstAt") or 0) / 1000):
                    gone.append(key)
            except Exception as e:  # noqa: BLE001 — asked again on the next pass
                print(f"drive: could not tell whether {acct} is back ({e})", file=sys.stderr)
    t.resolve(gone)


MORE_SLOTS_DOING = ("What the pipeline is doing: the build goes on as it was split, one step at a time. To have it use more slots, "
                    "recall it, cut its steps so they change different files, and send it again.")


def tell_slots(t: Teller, out: dict, open_: dict, now: float, idle_s: int = IDLE_SLOTS_S, log=None) -> None:
    """Step slots free while a step that could start waits for its round (the pass's `idle`): one alert per build,
    quiet when first seen (info, it only keeps when it began), and once it has lasted `idle_s` Brett is told once: a
    warning with one phone notice, and a line in the build's split log (`log(build id, [lines])`). It closes when the
    slots are used or the step started; if it comes back it is timed anew."""
    now_keys = set()
    for x in out.get("idle") or []:
        key = f"{SOURCE}:idle-slots:{x.get('id')}"[:200]
        now_keys.add(key)
        a = open_.get(key) or {}
        title = f"Step slots stay empty: {x.get('title')}"
        body = f"{x.get('why') or ''}\nWhat the pipeline is doing: nothing more; the step starts when its round comes. The rounds were set at the split."
        first = float(a.get("firstAt") or now * 1000) / 1000
        mins = int((now - first) // 60)
        if not a:
            t.alert("info", key, title, body)
        elif not a.get("phone") and now - first >= idle_s:
            t.alert("warning", key, title, f"{body}\nFree for {mins} min.", phone=True)
            if log is not None:
                at = time.strftime("%Y-%m-%d %H:%M", time.gmtime(now))
                try:
                    log(x.get("id"), [f"{at} UTC: step slots stayed empty for {mins} min while a step that could start waited. {x.get('why') or ''}"])
                except Exception as e:  # noqa: BLE001 — the alert told it; the log line is tried no second time
                    print(f"drive: the split log of {x.get('id')} was not written ({e})", file=sys.stderr)
        elif not a.get("phone") and (a.get("body") or "") != body:
            t.alert(a.get("severity") or "info", key, title, body)
    t.resolve([k for k in open_ if k.startswith(f"{SOURCE}:idle-slots:") and k not in now_keys])


def tell(t: Teller, out: dict, now: float | None = None, back=None, stuck_s: int = STUCK_ALERT_S, idle_s: int = IDLE_SLOTS_S, log=None) -> None:
    """One alert per build and stuck reason, for builds that hold the line and builds the jam fix is working on: quiet
    at first (info), loud once the reason is `stuck_s` old (error, once, and the other way out). The text follows what
    the pipeline is doing. Alerts of builds that moved on resolve; one alert per build that landed or was given up on."""
    now = time.time() if now is None else now
    open_ = t.open()
    tell_signin(t, out, open_, back)
    tell_slots(t, out, open_, now, idle_s, log)
    now_keys = set()
    for x in [*(out.get("stuck") or []), *(out.get("fixing") or [])]:
        key = f"{SOURCE}:stuck:{x.get('id') or 'queue'}:{x.get('reason') or 'stuck'}"[:200]
        now_keys.add(key)
        fixing = x in (out.get("fixing") or [])
        title = f"Pipeline {'fixing itself' if fixing else 'stuck'}: {x.get('title')}"
        body = f"{x.get('why') or ''}\nWhat the pipeline is doing: {x.get('doing') or 'nothing; it holds the line'}"
        a = open_.get(key) or {}
        first = min(float(a.get("firstAt") or now * 1000) / 1000, float(x.get("since") or now))
        late = now - first >= stuck_s
        loud = SEVERITIES.index(a.get("severity", "info")) >= SEVERITIES.index("error") if a else False
        mins = int((now - first) // 60)
        if late and not loud:
            how = "" if (a.get("meta") or {}).get("otherWay") else t.other_way(title, body)
            t.alert("error", key, title, f"{body}\nStuck for {mins} min.", {"otherWay": how} if how else None)
        elif not a or (a.get("body") or "").split("\nStuck for ")[0] != body:
            t.alert(a.get("severity") or "info", key, title, body + (f"\nStuck for {mins} min." if loud else ""))
    gone = [k for k in open_ if k.startswith(f"{SOURCE}:stuck:") and k not in now_keys]
    if f"{SOURCE}:unreachable" in open_ and not now_keys:
        gone.append(f"{SOURCE}:unreachable")
    t.resolve(gone)
    for e in out.get("events") or []:
        if e["kind"] == "landed":
            t.alert("success", f"{SOURCE}:landed:{e['id']}", f"Landed on main: {e['title']}", e["note"])
        elif e["kind"] == "splitter-fallback":   # Fable did not design the build's steps: said loudly, the build goes on the way of before
            title = f"Splitter fell back: {e['title']}"
            body = f"{e['note']}\nWhat the pipeline is doing: the build goes on with the plan's own steps. Recall it and send it again to have its steps designed."
            how = t.other_way(title, body)
            t.alert("error", f"{SOURCE}:splitter-fallback:{e['id']}", title, body, {"otherWay": how} if how else None)
        elif e["kind"] == "moved":   # one failed try: the step left for a sub build and the rest goes on. Told once per sub build (its id is the key)
            t.alert("warning", f"{SOURCE}:moved:{e.get('sub') or e['id']}", f"A step moved to a sub build: {e['title']}", e["note"], phone=True)
        elif e["kind"] == "more-slots":   # three or more steps and never two side by side: advice, told once (a warning, one phone notice)
            t.alert("warning", f"{SOURCE}:more-slots:{e['id']}", f"Could use more slots: {e['title']}", f"{e['note']}\n{MORE_SLOTS_DOING}", phone=True)
        else:
            title = f"Pipeline gave up: {e['title']}"
            body = f"{e['note']}\nWhat the pipeline is doing: the build is reported failed, the line is free and the next queued build starts."
            how = t.other_way(title, body)
            t.alert("error", f"{SOURCE}:failed:{e['id']}", title, body, {"otherWay": how})


def tell_test(t: Teller, out: dict) -> None:
    """The test lane tells only how a run ended (a drill holds nothing live): failed (a warning) or landed."""
    for e in out.get("events") or []:
        if e["kind"] == "failed":
            t.alert("warning", f"{SOURCE}:test:failed:{e['id']}", f"Test lane: {e['title']} failed",
                    f"{e['note']}\nThe test lane's slot is free and its next queued build starts; the whole run is in Build Studio's test log.")
        elif e["kind"] == "landed":
            t.alert("success", f"{SOURCE}:test:landed:{e['id']}", f"Test lane: {e['title']} landed on main", e["note"])
        elif e["kind"] == "splitter-fallback":
            t.alert("warning", f"{SOURCE}:test:splitter-fallback:{e['id']}", f"Test lane: the splitter fell back on {e['title']}",
                    f"{e['note']}\nThe test build goes on with the plan's own steps.")
        elif e["kind"] == "moved":   # a drill: said on the Pipeline's screen, never sent to the phone
            t.alert("info", f"{SOURCE}:test:moved:{e.get('sub') or e['id']}", f"Test lane: a step of {e['title']} moved to a sub build", e["note"])
        elif e["kind"] == "more-slots":   # a drill: said on the Pipeline's screen, never sent to the phone
            t.alert("info", f"{SOURCE}:test:more-slots:{e['id']}", f"Test lane: {e['title']} could use more slots", e["note"])


# ── a pass ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def post(door: Any, refused: type, out: dict, lane: str = "live") -> None:
    """What one pass did, to the plugin (`pipeline.pass`): its screen and "pipeline status" show it."""
    seen = {k: out[k] for k in ("at", "note", "paused", "state", "epoch", "rules") if k in out}
    seen["host"] = os.uname().nodename
    seen["lane"] = lane
    seen["did"] = [str(d)[:240] for d in (out.get("did") or [])[-8:]]
    for k in ("stuck", "fixing", "signin", "parked"):
        seen[k] = [{f: str(x.get(f) or "")[:200] for f in ("id", "title", "account", "state", "why", "doing", "kind", "reason", "gate") if x.get(f)} for x in (out.get(k) or [])[:5]]
    if isinstance(out.get("throttle"), dict):
        seen["throttle"] = {k: out["throttle"][k] for k in ("on", "perCpu", "memAvailPct", "runs", "note") if k in out["throttle"]}
    if isinstance(out.get("stepSlots"), dict):
        seen["stepSlots"] = out["stepSlots"]
    try:
        door.run(f"{PLUGIN}.pass", seen)
    except refused as e:
        print(f"drive: {lane} pass not posted ({e})", file=sys.stderr)


def state_of(out: dict) -> str:
    """The pipeline's state for the hello, from what a pass found."""
    if out.get("paused"):
        return "paused"
    if out.get("stuck") or any(x.get("state") == "wait" for x in out.get("signin") or []):
        return "stuck"
    return "working" if out.get("did") or out.get("fixing") or "running" in str(out.get("note") or "") else "ready"


def apply_settings(pv: Any, sw: dict) -> dict:
    """The plugin's settings, where the host reads them: the hang stop, the throttle, the alert's age, the test lane."""
    cfg = sw.get("settings") if isinstance(sw.get("settings"), dict) else {}
    # hangMinutes: 5 unless Brett set it, 2 at the least (host/hang.py); a value he set is used as it is stored
    pv.jam.HANG_S = pv.hang.hang_s(cfg)
    if cfg.get("throttle") is False:
        pv.throttle.check = lambda *a, **k: {"on": False, "runs": 0, "note": "the throttle is switched off in the Pipeline's settings"}
        pv.throttle.ACTIVE = False
    if hasattr(pv, "use_settings"):
        pv.use_settings(cfg)   # sandboxGate: off (the default) = a build lands on green CI, with no sandbox approval
    return cfg


def one_pass(dry_run: bool = False, wakers: bool = False) -> int:
    """One pass. It says when it must be over (PASS_CAP_S from now, the cron line's own `timeout`), so a model call of
    the splitter never outlives it (host/splitter.py `budget`): a pass cut off in the middle of one would ask it again
    on the next pass, and the one after. `wakers`: every run it starts gets a waker (WAKE_ENV, host/launcher.py), so a
    run of this pipeline, and only one of this pipeline, wakes it when it ends. Only the host's own passes (`pass` and
    `wake`, which hold the one-pass lock) ask for them; a pass made inside another process (a test) starts none."""
    keep = {n: os.environ.get(n) for n in ("AXF_PIPELINE_PASS_ENDS", WAKE_ENV)}   # splitter.PASS_ENDS, launcher.WAKE_ENV
    os.environ["AXF_PIPELINE_PASS_ENDS"] = str(time.time() + PASS_CAP_S)
    if wakers and not dry_run:
        os.environ[WAKE_ENV] = "on"
    else:
        os.environ.pop(WAKE_ENV, None)
    try:
        return _one_pass(dry_run)
    finally:
        for n, was in keep.items():
            if was is None:
                os.environ.pop(n, None)
            else:
                os.environ[n] = was


def _one_pass(dry_run: bool = False) -> int:
    pv, driver, studio = load_pipeline()
    door = studio.Door({**os.environ, **{k: setting(k) for k in ("AXF_PIPELINE_DOOR", "AXF_DEVCONSOLE_CONTAINER", "AXF_DEVCONSOLE_DOMAIN") if setting(k)}})
    try:
        sw = door.run(f"{PLUGIN}.switch")
    except studio.Refused as e:
        print(f"drive: the pipeline plugin is not there in the console ({e.code}: {e.detail[:120]}); nothing to do")
        return 0
    if not sw.get("on"):
        try:   # switched off: if Build Studio still shows this pipeline on, say once that it is off (so the driver can be handed back)
            st = door.run("build-studio.pipeline.status")
            pipe = st.get("pipeline") or {}
            if (st.get("driver") or {}).get("on") and pipe.get("id") == pv.ADAPTER_ID and pipe.get("state") != "off":
                door.run("build-studio.pipeline.hello", {"adapter": pv.ADAPTER_ID, "label": pv.LABEL, "state": "off", "note": "switched off in the Pipeline plugin"})
                print("drive: the pipeline is switched off; Build Studio was told")
                return 0
        except studio.Refused:
            pass
        print("drive: the pipeline is switched off; nothing to do")
        return 0
    cfg = apply_settings(pv, sw)
    at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    teller = Teller(door, studio.Refused)
    blocked = old_pipeline_on()
    if blocked:
        post(door, studio.Refused, {"at": at, "state": "blocked", "note": blocked, "did": []})
        if f"{SOURCE}:two-pipelines" not in teller.open():
            teller.alert("error", f"{SOURCE}:two-pipelines", "The pipeline did not start: the old one is still on", blocked, {"otherWay": teller.other_way("The pipeline did not start: the old one is still on", blocked)})
        print(f"drive: {blocked}")
        return 0
    rules = read_rules()
    s = studio.ShellStudio(door, rules["rules"], pv.ADAPTER_ID, pv.LABEL)
    if not s.driving():
        note = "Build Studio's driver is off here: the old Build Studio drives the builds, so nothing is taken, started or reported (switch the driver over in Build Studio first)"
        post(door, studio.Refused, {"at": at, "state": "waiting", "note": note, "did": []})
        print(f"drive: {note}")
        return 0
    teller.resolve([f"{SOURCE}:two-pipelines"])
    pv.use_studio(s)
    why = pv.launcher.host_ready()
    if why:
        s.hello("stuck", f"this host cannot run builds: {why}")
        post(door, studio.Refused, {"at": at, "state": "stuck", "note": f"this host cannot run builds: {why}", "did": []})
        print(f"drive: {why}", file=sys.stderr)
        return 1
    said = {"version": rules["version"], "source": rules["state"], "count": len(s.rules), **({"reason": rules["reason"][:200]} if rules["reason"] else {})}
    if dry_run:
        print(json.dumps({"host": "ready", "driver": s.driver, "rules": said, "running": [{k: b.get(k) for k in ("id", "title", "status")} for b in s.running()],
                          "split": pv.split_next(dry_run=True)}, indent=2, default=str))
        return 0
    s.hello("working", "a pass is running")   # also tells this pass the driver's epoch
    out = driver.drive(pv)
    out.update(state=state_of(out), epoch=s.epoch, rules=said)
    post(door, studio.Refused, out)
    tell(teller, out, back=pv.jam.works_again, stuck_s=max(1, int(cfg.get("stuckAlertMinutes", STUCK_ALERT_S // 60))) * 60,
         log=lambda bid, lines: pv.split_log_add(bid, lines, "pipeline driver"))
    print(json.dumps(out, default=str))
    note = out.get("note") or ""
    if cfg.get("testLane", True) is not False:
        try:
            test = driver.drive(pv, lane="test")   # its own queue, pause and slot; recorded in Build Studio's test log
            test.update(state=state_of(test), epoch=s.epoch)
            post(door, studio.Refused, test, "test")
            tell_test(teller, test)
            print(json.dumps(test, default=str))
        except studio.Refused as e:
            print(f"drive: test lane pass skipped ({e.code}: {e.detail[:120]})", file=sys.stderr)
    s.hello(out["state"], note)
    return 0


def status() -> int:
    pv, _driver, studio = load_pipeline()
    door = studio.Door()
    out: dict[str, Any] = {"door": door.how}
    try:
        out["switch"] = {k: v for k, v in door.run(f"{PLUGIN}.switch").items() if k in ("on", "at", "by", "why")}
    except studio.Refused as e:
        out["switch"] = f"not there ({e.code})"
    try:
        s = studio.ShellStudio(door)
        st = s.status()
        out.update(driver=s.driver, buildStudio={k: st.get(k) for k in ("pipeline", "paused", "active", "queued", "startable")})
        if s.driver.get("on"):
            out["running"] = [{k: b.get(k) for k in ("id", "title", "status")} for b in s.running()]
            out["test"] = [{k: b.get(k) for k in ("id", "title", "status")} for b in s.running("test")]
    except studio.Refused as e:
        out["buildStudio"] = f"not there ({e.code}: {e.detail[:120]})"
    out["host"] = pv.launcher.host_ready() or "ready"
    out["oldPipeline"] = old_pipeline_on() or "not on (or it cannot be told from here)"
    print(json.dumps(out, indent=2, default=str))
    return 0


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else "pass"
    if cmd not in ("pass", "status", "wake", "wake-after") or (cmd == "wake-after" and len(argv) < 3):
        print(__doc__)
        return 2
    _pv, _driver, studio = load_pipeline()
    try:
        if cmd == "status":
            return status()
        if cmd == "wake-after":
            try:
                since = float(argv[2])
            except ValueError:
                print(__doc__)
                return 2
            return wake_after(argv[1], since)
        if cmd == "wake":
            return wake(" ".join(argv[1:]))
        held = lock()
        if held is None:
            print("drive: another pass is running on this host (this pipeline's, or the old pipeline's); nothing to do")
            return 0
        try:
            return one_pass("--dry-run" in argv, wakers=True)
        finally:
            unlock(held)
    except studio.Unreachable as e:
        print(f"drive: {e}; trying again on the next pass")
        return 0
    except studio.DriverMoved as e:
        print(f"drive: {e}")
        return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
