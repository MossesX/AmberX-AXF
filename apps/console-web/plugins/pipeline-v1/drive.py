#!/usr/bin/env python3
"""Pipeline v1's driver on the VPS host: one pass of server/driver.py, run every two minutes by the cron line
deploy/host.sh installs (flock: never two passes at once).

    python3 apps/console-web/plugins/pipeline-v1/drive.py pass [--dry-run]   one pass (dry run: say what's there, move nothing)
    python3 apps/console-web/plugins/pipeline-v1/drive.py status             what Build Studio and the driver say now
    python3 apps/console-web/plugins/pipeline-v1/drive.py tester-rule '<json>'   a running Tester run changes a rule
    python3 apps/console-web/plugins/pipeline-v1/drive.py tester-fix '<json>'    a running Tester run launches a fix build

The last two are what a Tester run's step calls (its brief says how, PIPELINE.md 2c): `tester-rule` takes {build, op:
add | edit | remove, why, test, …} and `tester-fix` {build, title, steps, why, test}; Build Studio refuses either
without why and which test caused it, or when that build has no Tester run going.

Why on the host: the pipeline's hands are git worktrees off the checkout, `gh`, and headless Claude runs through
deploy/claude-headless.sh with the Claude logins and tmux the host has; the console container has none of them. So this
process loads Pipeline v1's own server code (the same pieces the console serves) and gives it Build Studio through the
console's REST (`build-studio@1` = RestStudio: pipeline/next, pipeline/running, pipeline/groups, pipeline/report, and for
the Tester lane pipeline/tester and pipeline/tester-report), with
the console token from the console's env file (AXF_TOKEN, never printed). Every move is still a Build Studio report.

After each pass it posts what it did to the console (`POST /api/plugins/pipeline-v1/driver`, shown in Build Studio's
pipeline status) and tells Brett through the console's alert hub: one alert per stuck build and reason (key
`pipeline-v1:stuck:<id>`, raised once, resolved when the build moves again), and one when a build lands or fails, or a
Tester run ends (`pipeline-v1:tester:<id>`, passed or failed).
When the plugin is switched off in the console the pass does nothing (the routes answer 404).

Env: AXF_CONSOLE_URL (default http://127.0.0.1:<console port> is not assumed: https://console.amberxai.com),
AXF_TOKEN (else read from AXF_CONSOLE_ENV, default /opt/axf/.axf-console/env), AXF_PIPELINE_V1_DIR (worktrees and
briefs, default /root/axf-builds/pv1), AXF_PIPELINE_REPO (the checkout worktrees are made from, default this checkout).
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


def token() -> str:
    t = os.environ.get("AXF_TOKEN", "").strip()
    if t:
        return t
    f = Path(os.environ.get("AXF_CONSOLE_ENV", "/opt/axf/.axf-console/env"))
    for line in f.read_text().splitlines() if f.is_file() else []:
        if line.startswith("AXF_TOKEN="):
            return line.split("=", 1)[1].strip().strip("'\"")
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


def provider_of(cap: str) -> str:
    """The plugin folder that provides a capability (from plugin.json: nothing here names another plugin's folder)."""
    for man in sorted(HERE.parent.glob("*/plugin.json")):
        if f"service:{cap}" in (json.loads(man.read_text()).get("provides") or []):
            return man.parent.name
    raise SystemExit(f"drive: no plugin provides {cap}")


class RestStudio:
    """build-studio@1 over the console's REST, the same methods the pipeline calls in process."""

    contract = "build-studio@1"

    def __init__(self) -> None:
        self.BS = f"plugins/{provider_of(self.contract)}"

    def next(self, limit: int = 1) -> list[dict]:
        return api("GET", f"{self.BS}/pipeline/next?limit={int(limit)}")["next"]

    def running(self) -> list[dict]:
        return api("GET", f"{self.BS}/pipeline/running")["running"]

    def control(self) -> dict:
        return api("GET", f"{self.BS}/pipeline/running")["control"]

    def report(self, report: dict, by: str = "pipeline-v1") -> dict:
        return api("POST", f"{self.BS}/pipeline/report", report)

    def tester(self) -> list[dict]:
        return api("GET", f"{self.BS}/pipeline/tester")["lane"]

    def tester_next(self, limit: int = 1) -> list[dict]:
        return api("GET", f"{self.BS}/pipeline/tester?limit={int(limit)}")["next"]

    def tester_report(self, report: dict, by: str = "pipeline-v1 tester") -> dict:
        return api("POST", f"{self.BS}/pipeline/tester-report", report)

    def tester_log(self, body: dict, by: str = "pipeline-v1 tester") -> dict:
        return api("POST", f"{self.BS}/pipeline/tester-log", body)

    def tester_rule(self, change: dict, by: str = "pipeline-v1 tester") -> dict:
        return api("POST", f"{self.BS}/pipeline/tester-rule", change)

    def tester_fix(self, fix: dict, by: str = "pipeline-v1 tester") -> dict:
        return api("POST", f"{self.BS}/pipeline/tester-fix", fix)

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


def alert(severity: str, key: str, title: str, body: str, link: str = "view:build-studio") -> None:
    try:
        api("POST", "alerts", {"source": SOURCE, "severity": severity, "key": key, "title": title[:200], "body": body[:1500], "link": link})
    except (Refused, OSError) as e:
        print(f"drive: alert not sent ({e})", file=sys.stderr)


def tell(out: dict) -> None:
    """One alert per stuck build and reason (raised once: an open alert with the same key and title is left alone);
    resolve the stuck alerts of builds that moved on; one alert per build that landed or failed in this pass."""
    try:
        snap = api("GET", "alerts")
    except (Refused, OSError):
        snap = {}
    open_ = {a.get("key"): a for a in (snap.get("alerts") or []) if a.get("source") == SOURCE and not a.get("resolved")}
    now_keys = set()
    for x in out.get("stuck") or []:
        key = f"{SOURCE}:stuck:{x.get('id') or 'queue'}"
        now_keys.add(key)
        title = f"Pipeline stuck: {x.get('title')}"
        if (open_.get(key) or {}).get("body") != x.get("why"):
            alert("error", key, title, str(x.get("why") or ""))
    gone = [k for k in open_ if str(k).startswith(f"{SOURCE}:stuck:") and k not in now_keys]
    if gone:
        try:
            api("POST", "alerts/resolve", {"keys": gone})
        except (Refused, OSError):
            pass
    for e in out.get("events") or []:
        if e["kind"] == "landed":
            alert("success", f"{SOURCE}:landed:{e['id']}", f"Landed on main: {e['title']}", e["note"])
        elif e["kind"] in ("tester-passed", "tester-failed"):
            ok = e["kind"] == "tester-passed"
            alert("success" if ok else "warning", f"{SOURCE}:tester:{e['id']}", f"Tester run {'passed' if ok else 'failed'}: {e['title']}", e["note"])
        else:
            alert("error", f"{SOURCE}:failed:{e['id']}", f"Pipeline gave up: {e['title']}", e["note"])


def tester_call(cmd: str, raw: str) -> int:
    """`tester-rule` / `tester-fix` from a Tester run's step: one JSON object, one Build Studio call, the answer printed."""
    try:
        body = json.loads(raw)
        if not isinstance(body, dict):
            raise ValueError("not an object")
    except ValueError as e:
        print(f"drive: {cmd} takes one JSON object ({e})", file=sys.stderr)
        return 2
    rs = RestStudio()
    try:
        out = rs.tester_rule(body) if cmd == "tester-rule" else rs.tester_fix(body)
    except Refused as e:
        print(f"drive: {cmd} refused ({e.code}): {e.detail}", file=sys.stderr)
        return 1
    print(json.dumps({k: out.get(k) for k in ("ok", "say", "rule", "item") if k in out}, default=str)[:4000])
    return 0


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else "pass"
    if cmd in ("tester-rule", "tester-fix"):
        return tester_call(cmd, argv[1] if len(argv) > 1 else "")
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
                          "next": [{k: b.get(k) for k in ("id", "title")} for b in RestStudio().next(1)], "host": pv.launcher.host_ready() or "ready"}, indent=2))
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
    out["host"] = os.uname().nodename
    try:
        api("POST", "plugins/pipeline-v1/driver", {k: out[k] for k in ("at", "note", "paused", "host")} | {"did": out["did"][-8:], "stuck": out["stuck"][:5],
                                                                                         "tester": {"note": (out.get("tester") or {}).get("note", "")}})
    except (Refused, OSError) as e:
        print(f"drive: pass not posted ({e})", file=sys.stderr)
    tell(out)
    print(json.dumps(out, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
