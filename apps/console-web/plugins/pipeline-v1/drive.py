#!/usr/bin/env python3
"""Pipeline v1's driver on the VPS host: one pass of server/driver.py, run every two minutes by the cron line
deploy/host.sh installs (flock: never two passes at once).

    python3 apps/console-web/plugins/pipeline-v1/drive.py pass [--dry-run]   one pass (dry run: say what's there, move nothing)
    python3 apps/console-web/plugins/pipeline-v1/drive.py status             what Build Studio and the driver say now

Why on the host: the pipeline's hands are git worktrees off the checkout, `gh`, and headless Claude runs through
deploy/claude-headless.sh with the Claude logins and tmux the host has; the console container has none of them. So this
process loads Pipeline v1's own server code (the same pieces the console serves) and gives it Build Studio through the
console's REST (`build-studio@1` = RestStudio: pipeline/next, pipeline/running, pipeline/groups, pipeline/report), with
the console token from the console's env file (AXF_TOKEN, never printed). Every move is still a Build Studio report.

After each pass it posts what it did to the console (`POST /api/plugins/pipeline-v1/driver`, shown in Build Studio's
pipeline status) and tells Brett through the console's alert hub (`tell`). Never silent:

- one alert per build and stuck reason (key `pipeline-v1:stuck:<id>:<reason>`), for builds that hold the line and for
  builds the jam fix is re-running. It starts as a banner line (info) and says what the driver is already doing;
- once the reason is STUCK_ALERT_S (15 min) old the same alert goes to error, once: that is the push on every channel
  the hub has (the phone through Phone Connect, the console banner, web push, ntfy);
- when the phone has then been offline for PHONE_OFFLINE_S (30 min, or none is paired) the alert also goes out another
  way, once: the axHub tool named in AXF_PIPELINE_ALERT_TOOL (a text or mail sender, `service.tool`) with
  AXF_PIPELINE_ALERT_ARGS (a JSON object; `{title}` and `{body}` in its strings are filled in), through the hub's `call`
  with AXHUB_TOKEN. With no tool set, one banner alert says the phone can't be reached and what to connect;
- the alert resolves itself when the build moves; one more alert when a build lands or is reported failed;
- an account that needs a sign-in (a run ended on a dead login; the driver's `signin` list) is told once, on every
  channel, per account (key `pipeline-v1:signin:<account>`): which account, what waits on it, and the alert opens Claude
  accounts, where that account's Sign in is. It is not repeated while the account stays dead, whatever runs or waits,
  and it resolves itself when the account has worked again (the launcher's own events).
- an account at its usage limit (a run ended on a 5-hour, weekly or model limit; `signin` entries with `kind: usage`)
  is told once per account as a warning (key `pipeline-v1:limit:<account>`): which account, until when, and what
  moved or waits. Nothing needs a sign-in; it resolves itself the same way once the account has worked again.

Each run makes two passes, one per lane: the live line (alerts as above), then the test lane (Build Studio's
contract.json → lanes: its own queue, pause and slot; real builds that never land on main). The test lane's pass is
posted with `lane: test` and raises no stuck alerts (every test run is recorded in Build Studio's test log instead);
it only tells how a run ended (`tell_test`): one alert when a test build is reported failed (e.g. CI still red past the
fix cap: every attempt, what is left for a look) or lands (key `pipeline-v1:test:<failed|landed>:<id>`).
When the plugin is switched off in the console the pass does nothing (the routes answer 404).
VPS under heavy load: each pass first runs the throttle (server/throttle.py): every pipeline run is slowed evenly (the
same nice) and nothing is stopped or killed; the pass posts `throttle` and the pipeline status says it.

Env: AXF_CONSOLE_URL (default http://127.0.0.1:<console port> is not assumed: https://console.amberxai.com),
AXF_TOKEN (else read from AXF_CONSOLE_ENV, default /opt/axf/.axf-console/env), AXF_PIPELINE_V1_DIR (worktrees and
briefs, default /root/axf-builds/pv1), AXF_PIPELINE_REPO (the checkout worktrees are made from, default this checkout),
AXHUB_URL / AXHUB_TOKEN, AXF_PIPELINE_ALERT_TOOL, AXF_PIPELINE_ALERT_ARGS (each from the environment, else that env file).
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import types
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]  # apps/console-web/plugins/pipeline-v1 -> the checkout
os.environ.setdefault("AXF_PIPELINE_V1_DIR", "/root/axf-builds/pv1")
os.environ.setdefault("AXF_PIPELINE_REPO", str(REPO))
sys.path.insert(0, str(REPO / "apps/console-web/server"))

BASE = os.environ.get("AXF_CONSOLE_URL", "https://console.amberxai.com").rstrip("/")
SOURCE = "pipeline-v1"


STUCK_ALERT_S = 15 * 60
PHONE_OFFLINE_S = 30 * 60
SEVERITIES = ["info", "success", "warning", "error", "critical"]


def setting(name: str) -> str:
    """A value from the environment, else from the console's env file (never printed)."""
    t = os.environ.get(name, "").strip()
    if t:
        return t
    f = Path(os.environ.get("AXF_CONSOLE_ENV", "/opt/axf/.axf-console/env"))
    for line in f.read_text().splitlines() if f.is_file() else []:
        if line.startswith(f"{name}="):
            return line.split("=", 1)[1].strip().strip("'\"")
    return ""


def token() -> str:
    t = setting("AXF_TOKEN")
    if t:
        return t
    raise SystemExit("drive: no console token (AXF_TOKEN or the console's env file)")


class Refused(Exception):
    def __init__(self, code: int, detail: str):
        super().__init__(f"{code}: {detail}")
        self.code, self.detail = code, detail


def api(method: str, path: str, body: dict | None = None, timeout: int = 30) -> dict:
    req = urllib.request.Request(f"{BASE}/api/{path}", method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": f"Bearer {token()}", "Content-Type": "application/json", "User-Agent": "axf-pipeline-v1-driver"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try:
            detail = json.loads(raw).get("detail") or raw
        except ValueError:
            detail = raw
        raise Refused(e.code, str(detail)[:300]) from None


def provider_of(cap: str, need: bool = True) -> str:
    """The plugin folder that provides a capability (from plugin.json: nothing here names another plugin's folder)."""
    for man in sorted(HERE.parent.glob("*/plugin.json")):
        if f"service:{cap}" in (json.loads(man.read_text()).get("provides") or []):
            return man.parent.name
    if need:
        raise SystemExit(f"drive: no plugin provides {cap}")
    return ""


class RestStudio:
    """build-studio@1 over the console's REST, the same methods the pipeline calls in process."""

    contract = "build-studio@1"

    def __init__(self) -> None:
        self.BS = f"plugins/{provider_of(self.contract)}"

    def next(self, limit: int = 1, lane: str = "live") -> list[dict]:
        return api("GET", f"{self.BS}/pipeline/next?limit={int(limit)}&lane={lane}")["next"]

    def running(self, lane: str = "live") -> list[dict]:
        return api("GET", f"{self.BS}/pipeline/running?lane={lane}")["running"]

    def control(self, lane: str = "live") -> dict:
        return api("GET", f"{self.BS}/pipeline/running?lane={lane}")["control"]

    def report(self, report: dict, by: str = "pipeline-v1") -> dict:
        return api("POST", f"{self.BS}/pipeline/report", report)

    def parallel_groups(self, item_id: str) -> list[list[str]]:
        from urllib.parse import quote
        return api("GET", f"{self.BS}/pipeline/groups?id={quote(item_id)}")["groups"]


def load_pipeline():
    import plugin_services
    plugin_services.provide("build-studio@1", RestStudio(), provider_of("build-studio@1"))
    sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
    spec = importlib.util.spec_from_file_location("axf_console_plugins.pipeline_v1", HERE / "server/__init__.py",
                                                  submodule_search_locations=[str(HERE / "server")])
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod, importlib.import_module(spec.name + ".driver")


def alert(severity: str, key: str, title: str, body: str, link: str = "view:build-studio", meta: dict | None = None) -> None:
    try:
        api("POST", "alerts", {"source": SOURCE, "severity": severity, "key": key, "title": title[:200], "body": body[:1500], "link": link,
                               **({"meta": meta} if meta else {})})
    except (Refused, OSError) as e:
        print(f"drive: alert not sent ({e})", file=sys.stderr)


def phone_offline_s(now: float) -> float | None:
    """How long the phone has been out of reach, in seconds: 0 = online, inf = none paired or never seen, None = it
    could not be asked (Phone Connect off or not answering: nothing is assumed)."""
    folder = provider_of("axf.phone@1", need=False)
    if not folder:
        return float("inf")
    try:
        p = api("GET", f"plugins/{folder}/presence")
    except Refused as e:
        return float("inf") if e.code == 404 else None  # 404 = the plugin is off: no phone gets anything
    except OSError:
        return None
    if p.get("online"):
        return 0.0
    try:
        from datetime import datetime
        return max(0.0, now - datetime.fromisoformat(str(p.get("lastSeenAt") or "").replace("Z", "+00:00")).timestamp())
    except ValueError:
        return float("inf")


def _fill(v, title: str, body: str):
    if isinstance(v, str):
        return v.replace("{title}", title).replace("{body}", body)
    if isinstance(v, dict):
        return {k: _fill(x, title, body) for k, x in v.items()}
    return [_fill(x, title, body) for x in v] if isinstance(v, list) else v


def hub_call(tool: str, arguments: dict, reason: dict, timeout: int = 40) -> str:
    """One `call` on axHub (MCP over https, the hub's own token, sent nowhere else). Returns the hub's answer text; a
    held veto call counts as sent (the hub runs it). Raises Refused when the hub refuses or can't be reached."""
    url, tok = (setting("AXHUB_URL") or "https://axhub.amberxai.com").rstrip("/"), setting("AXHUB_TOKEN")
    if not tok or not url.startswith("https://"):
        raise Refused(0, "no axHub token here (AXHUB_TOKEN)")

    def rpc(method: str, params: dict, sid: str = "") -> tuple[dict, str]:
        req = urllib.request.Request(f"{url}/mcp", method="POST", data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                     headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                                              "X-Axhub-Session": "pipeline-v1-driver", **({"Mcp-Session-Id": sid} if sid else {})})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw, sid = r.read().decode(errors="replace"), r.headers.get("mcp-session-id") or sid
        except urllib.error.HTTPError as e:
            raise Refused(e.code, "axHub refused the call") from None
        except OSError as e:
            raise Refused(0, f"axHub could not be reached ({type(e).__name__})") from None
        msgs = [json.loads(ln[5:]) for ln in raw.splitlines() if ln.startswith("data:") and ln[5:].strip()] if raw.lstrip().startswith(("event:", "data:")) else [json.loads(raw or "{}")]
        msg = next((m for m in reversed(msgs) if "result" in m or "error" in m), {})
        if "error" in msg:
            raise Refused(0, str(msg["error"].get("message", "axHub error"))[:300])
        return msg.get("result") or {}, sid

    _res, sid = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "axf-pipeline-v1-driver", "version": "1"}})
    res, _sid = rpc("tools/call", {"name": "call", "arguments": {"tool": tool, "arguments": arguments, "reason": reason}}, sid)
    text = "\n".join(c.get("text", "") for c in res.get("content") or [] if isinstance(c, dict))
    if res.get("isError") and "held" not in text:
        raise Refused(0, text[:300] or "axHub answered an error")
    return text


def other_way(title: str, body: str, now: float) -> str:
    """The alert by another road when the phone is out of reach: '' = not needed (the phone is there, or was until
    under PHONE_OFFLINE_S ago, or could not be asked), else what happened ('sent by <tool>', 'no way: …')."""
    off = phone_offline_s(now)
    if off is None or off < PHONE_OFFLINE_S:
        return ""
    how = "no phone is paired" if off == float("inf") else f"the phone has been offline for {int(off // 60)} min"
    tool = setting("AXF_PIPELINE_ALERT_TOOL")
    key = f"{SOURCE}:unreachable"
    if tool:
        try:
            args = json.loads(setting("AXF_PIPELINE_ALERT_ARGS") or '{"title": "{title}", "body": "{body}"}')
            hub_call(tool, _fill(args, title, body), {"title": f"Pipeline alert by {tool}: {title}"[:120],
                                                      "description": f"{how}, so the pipeline's stuck-build alert goes out through {tool} as well. It only sends this one message."})
            return f"sent by {tool}"
        except (Refused, ValueError) as e:
            why = f"{tool} did not send it ({getattr(e, 'detail', '') or e})"
    else:
        why = "no axHub text or mail tool is set (AXF_PIPELINE_ALERT_TOOL in the console's env file: an axHub service that can send a text or a mail)"
    alert("warning", key, "Pipeline alerts can't reach the phone",
          f"{how} and {why}. The alert is in the console banner and went to web push and ntfy where they are set up: {title}", "view:build-studio")
    return f"no way: {why}"[:200]


def tell_signin(out: dict, open_: dict, now: float, back=None) -> None:
    """One alert per account that needs a sign-in, raised once (error: every channel; another way when the phone is out
    of reach). It stays while the account is dead and resolves when `back(account, since)` says it has worked again."""
    need: dict[str, dict] = {}
    for x in out.get("signin") or []:
        if x.get("account"):
            need.setdefault(x["account"], x)
    for acct, x in need.items():
        if x.get("kind") == "usage":  # out on its usage limit: a warning, once; it comes back by itself at the reset
            key = f"{SOURCE}:limit:{acct}"
            if key not in open_:
                alert("warning", key, f"Claude account {acct} is at its usage limit",
                      f"{x.get('title') or x.get('id')}: {x.get('why') or ''}\nWhat the driver is doing: {x.get('doing') or 'the build waits'}\n"
                      "Nothing needs a sign-in: it comes back by itself when the limit resets. To go sooner, add or free another account in Claude accounts.",
                      "view:claude-accounts", {"account": acct})
            continue
        key = f"{SOURCE}:signin:{acct}"
        if key in open_:
            continue
        title = f"Claude account {acct} needs a sign-in"
        body = (f"Its login ended and can't renew itself. {x.get('title') or x.get('id')}: {x.get('why') or ''}\n"
                f"What the driver is doing: {x.get('doing') or 'the build waits'}\nSign it in: Claude accounts → {acct} → Sign in.")
        how = other_way(title, body, now)
        alert("error", key, title, body, "view:claude-accounts", {"account": acct, **({"otherWay": how} if how else {})})
    gone = []
    for key, a in open_.items():
        pre = next((p for p in (f"{SOURCE}:signin:", f"{SOURCE}:limit:") if str(key).startswith(p)), "")
        acct = str(key)[len(pre):]
        if pre and acct not in need and back is not None:
            try:
                if back(acct, float(a.get("firstAt") or 0) / 1000):
                    gone.append(key)
            except Exception as e:  # noqa: BLE001 — asked again on the next pass
                print(f"drive: could not tell whether {acct} is back ({e})", file=sys.stderr)
    if gone:
        try:
            api("POST", "alerts/resolve", {"keys": gone})
        except (Refused, OSError):
            pass


def tell(out: dict, now: float | None = None, back=None) -> None:
    """One alert per build and stuck reason, for builds that hold the line and builds the jam fix is working on: a
    banner line at first (info), the push on every channel once the reason is STUCK_ALERT_S old (error, once), and
    another way once when the phone is out of reach (other_way). The banner text follows what the driver is doing
    without a new push. Resolve the alerts of builds that moved on; one alert per build that landed or failed."""
    import time
    now = time.time() if now is None else now
    try:
        snap = api("GET", "alerts")
    except (Refused, OSError):
        snap = {}
    open_ = {a.get("key"): a for a in (snap.get("alerts") or []) if a.get("source") == SOURCE and not a.get("resolved")}
    tell_signin(out, open_, now, back)
    now_keys = set()
    for x in [*(out.get("stuck") or []), *(out.get("fixing") or [])]:
        key = f"{SOURCE}:stuck:{x.get('id') or 'queue'}:{x.get('reason') or 'stuck'}"[:200]
        now_keys.add(key)
        fixing = x in (out.get("fixing") or [])
        title = f"Pipeline {'fixing itself' if fixing else 'stuck'}: {x.get('title')}"
        body = f"{x.get('why') or ''}\nWhat the driver is doing: {x.get('doing') or 'nothing; it holds the line'}"
        a = open_.get(key) or {}
        first = min(float(a.get("firstAt") or now * 1000) / 1000, float(x.get("since") or now))
        late = now - first >= STUCK_ALERT_S
        loud = SEVERITIES.index(a.get("severity", "info")) >= SEVERITIES.index("error") if a else False
        if late and not loud:
            mins = int((now - first) // 60)
            alert("error", key, title, f"{body}\nStuck for {mins} min.")
        elif not a or (a.get("body") or "").split("\nStuck for ")[0] != body:
            alert(a.get("severity") or "info", key, title, body + (f"\nStuck for {int((now - first) // 60)} min." if loud else ""))
        if late and not (a.get("meta") or {}).get("otherWay"):
            how = other_way(title, body, now)
            if how:
                alert("error", key, title, f"{body}\nStuck for {int((now - first) // 60)} min.", meta={"otherWay": how})
    gone = [k for k in open_ if str(k).startswith(f"{SOURCE}:stuck:") and k not in now_keys]
    if gone or f"{SOURCE}:unreachable" in open_ and not now_keys:
        try:
            api("POST", "alerts/resolve", {"keys": [*gone, *([f"{SOURCE}:unreachable"] if not now_keys else [])]})
        except (Refused, OSError):
            pass
    for e in out.get("events") or []:
        if e["kind"] == "landed":
            alert("success", f"{SOURCE}:landed:{e['id']}", f"Landed on main: {e['title']}", e["note"])
        else:
            title = f"Pipeline gave up: {e['title']}"
            body = f"{e['note']}\nWhat the driver is doing: the build is reported failed, the line is free and the next queued build starts."
            how = other_way(title, body, now)
            alert("error", f"{SOURCE}:failed:{e['id']}", title, body, meta={"otherWay": how} if how else None)


def tell_test(out: dict) -> None:
    """The test lane tells Brett only how a run ended (never stuck alerts: a drill holds nothing live): one alert per
    test build reported failed (warning: what broke and why, e.g. the fix cap with every attempt) or landed (success)."""
    for e in out.get("events") or []:
        if e["kind"] == "failed":
            alert("warning", f"{SOURCE}:test:failed:{e['id']}", f"Test lane: {e['title']} failed",
                  f"{e['note']}\nThe test lane's slot is free and its next queued build starts; the whole run is in Build Studio's test log.")
        elif e["kind"] == "landed":
            alert("success", f"{SOURCE}:test:landed:{e['id']}", f"Test lane: {e['title']} landed on main", e["note"])


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else "pass"
    try:
        api("GET", "plugins/pipeline-v1/status")
    except Refused as e:
        if e.code == 404:
            print(f"drive: pipeline-v1 is off in the console ({e.detail}); nothing to do")
        else:
            print(f"drive: the console did not answer ({e.code}: {e.detail.strip()[:120]}); trying again next pass")
        return 0
    except OSError as e:
        print(f"drive: the console could not be reached ({e}); trying again next pass")
        return 0
    pv, driver = load_pipeline()
    if cmd == "status":
        print(json.dumps({"control": RestStudio().control(), "running": [{k: b.get(k) for k in ("id", "title", "status")} for b in RestStudio().running()],
                          "next": [{k: b.get(k) for k in ("id", "title")} for b in RestStudio().next(1)], "host": pv.launcher.host_ready() or "ready",
                          "test": {"control": RestStudio().control("test"), "running": [{k: b.get(k) for k in ("id", "title", "status")} for b in RestStudio().running("test")]}}, indent=2))
        return 0
    if cmd != "pass":
        print(__doc__)
        return 2
    if "--dry-run" in argv:
        print(json.dumps({"host": pv.launcher.host_ready() or "ready", "running": [{k: b.get(k) for k in ("id", "title", "status")} for b in RestStudio().running()],
                          "split": pv.split_next(dry_run=True)}, indent=2, default=str))
        return 0
    if pv.launcher.host_ready():
        print(f"drive: {pv.launcher.host_ready()}", file=sys.stderr)
        return 1
    out = driver.drive(pv)
    post(out)
    tell(out, back=pv.jam.works_again)
    print(json.dumps(out, default=str))
    try:
        test = driver.drive(pv, lane="test")  # the test lane: its own queue, pause and slot; recorded in the test log, alerts only how a run ended
    except Refused as e:
        print(f"drive: test lane pass skipped ({e.code}: {e.detail[:120]})", file=sys.stderr)
        return 0
    post(test, "test")
    tell_test(test)
    print(json.dumps(test, default=str))
    return 0


def post(out: dict, lane: str = "live") -> None:
    """What one pass did, to the console (POST driver; the route takes 4 KB: the oldest lines go first)."""
    out["host"] = os.uname().nodename
    seen = {k: out[k] for k in ("at", "note", "paused", "host")} | {"did": [d[:240] for d in out["did"][-8:]]} | {
        k: [{f: str(x.get(f) or "")[:200] for f in ("id", "title", "account", "state", "why", "doing") if x.get(f)} for x in out[k][:3]] for k in ("stuck", "fixing", "signin")}
    if out.get("parked"):   # builds waiting at the sandbox gate (for Brett's answer, their turn, or a gate that cannot be read)
        seen["parked"] = [{f: str(x.get(f) or "")[:200] for f in ("id", "title", "why", "gate") if x.get(f)} for x in out["parked"][:3]]
    if isinstance(out.get("throttle"), dict):
        seen["throttle"] = {k: out["throttle"][k] for k in ("on", "perCpu", "memAvailPct", "runs", "note") if k in out["throttle"]}
    if lane != "live":
        seen["lane"] = lane
    while len(json.dumps(seen)) > 3800 and seen["did"]:
        seen["did"].pop(0)
    try:
        api("POST", "plugins/pipeline-v1/driver", seen)
    except (Refused, OSError) as e:
        print(f"drive: {lane} pass not posted ({e})", file=sys.stderr)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
