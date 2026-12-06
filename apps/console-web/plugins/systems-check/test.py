#!/usr/bin/env python3
"""Self-test for the Systems check plugin (no network, no model: fake axf.llm@1 and axf.agents@1).

    python3 apps/console-web/plugins/systems-check/test.py

Checks the report (built-in + codebase-declared checks for every plugin and project manifest), credentials going to
the core store and never coming back, the AI switches (greyed out with what's missing, found by capability), the
AI routine (validated, saved, run without AI afterwards, nothing executed), What's new (commit ranges, unknown or
bad commits, saved summaries shown when AI is off) and the axf.syscheck@1 service.
"""
from __future__ import annotations

import importlib.util
import json
import time
import os
import subprocess
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
os.environ["AXF_SYSTEMS_CHECK_DIR"] = tempfile.mkdtemp(prefix="axf-sc-test-")
os.environ["AXF_SYSCHECK_NO_SCHEDULE"] = "1"  # no background health runs during the test
WD = Path(tempfile.mkdtemp(prefix="axf-sc-wd-"))  # the watchdog checks read fixture logs here, never the host's
os.environ.update({"AXF_SYSCHECK_LOG_DIR": str(WD / "log"), "AXF_SYSCHECK_CRON_DIR": str(WD / "cron"), "AXF_SYSCHECK_SYSTEMCTL": "off",
                   "AXF_PIPELINE_STATUS_DIR": str(WD / "status"), "AXF_EXPECTED_STATE_DIR": str(WD / "es")})
sys.path.insert(0, str(HERE.parent.parent / "server"))
import console_context as cx  # noqa: E402
import credentials  # noqa: E402
import plugin_services  # noqa: E402

CRED_DIR = Path(tempfile.mkdtemp(prefix="axf-sc-cred-"))
credentials.init(CRED_DIR)  # the store writes here, never into the repo
PLUGINS = {f.parent.name: {"folder": f.parent.name, "server": "loaded", "error": None} for f in (REPO / "apps/console-web/plugins").glob("*/plugin.json") if not f.parent.name.startswith("_")}
cx.set_context(ROOT=REPO, GITHUB_REPO="MossesX/AmberX-AXF", PLUGINS=PLUGINS, current_token=lambda: "t" * 32, persist_root=lambda: None,
               log=lambda *a, **k: None, plugin_enabled=lambda f: f in PLUGINS)
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []

spec = importlib.util.spec_from_file_location("axf_console_plugins.systems_check_test", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)
routine = sys.modules["axf_console_plugins.systems_check_test.routine"]
for _k in ("git-push", "ci-main"):  # health checks that would reach the network: faked here, tested below with fake services
    mod.REGISTRY._checks[_k]["run"] = lambda: {"status": "ok", "summary": "fake"}  # noqa: SLF001

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")


@app.middleware("http")
async def _who(request, call_next):  # stands in for the console's auth: x-test-role picks the caller
    import wall
    role = request.headers.get("x-test-role", "admin")
    if role == "admin":
        request.state.axf_user = wall.TOKEN_CALLER
    elif role == "user":
        request.state.axf_user = wall.Caller("sam", "user", frozenset(), "session")
    return await call_next(request)
c = TestClient(app)
ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


print("systems-check self-test")
r = c.get("/p/check?force=1").json()
ids = {x["id"] for x in r["checks"]}
check("console-token" in ids and "github-token" in ids, "built-in checks run")
check(all(f"plugin:{f}" in ids for f in PLUGINS), "every plugin folder gets a codebase-declared check")
check(any(i.startswith("plugin:ai-assistant:") for i in ids), "plugins' own declared self-checks (hooks.mjs) run")
check("project:." in ids and any(i.startswith("project:apps/") for i in ids), "every project manifest is validated")
check("shared-data-files" in ids, "the root manifest's shared data files are checked")
check({"plugins", "routine"} <= {s["id"] for s in r["services"]}, "plugin and routine groups listed")
check(r["routine"] is None and r["aiOn"] is False, "no routine and AI off on a fresh install")
check(plugin_services.get("axf.syscheck@1").run_all(), "axf.syscheck@1 serves alerts")
check(c.post("/p/check/console-token").json()["status"] == "ok", "re-run one built-in check")
check(c.post("/p/check/plugin:ai-assistant").json()["id"] == "plugin:ai-assistant", "re-run one derived check (id with a colon)")
check(c.post("/p/check/nope").status_code == 404, "unknown check is 404")

# credentials: core store, never returned
check(c.post("/p/secret", json={"key": "PATH", "value": "x"}).status_code == 400, "only known credentials are stored")
check(c.post("/p/secret", json={"key": "COOLIFY_TOKEN", "value": "bad\nvalue"}).status_code in (400, 422), "newlines refused")
rs = c.post("/p/secret", json={"key": "COOLIFY_TOKEN", "value": "tok-1234567890abcdef"})
check(rs.status_code == 200 and "tok-1234567890abcdef" not in rs.text, "credential saved and never echoed")
check("COOLIFY_TOKEN=tok-1234567890abcdef" in (CRED_DIR / ".axf-console" / "secrets.env").read_text() and os.environ.get("COOLIFY_TOKEN") == "tok-1234567890abcdef", "…in the core credential store and the environment")
check((CRED_DIR / ".axf-console" / "secrets.env").stat().st_mode & 0o077 == 0, "credential file is owner-only")
c.post("/p/secret/clear", json={"key": "COOLIFY_TOKEN"})
check("COOLIFY_TOKEN" not in os.environ, "credential cleared")

# Moshi key: public key saved here, installed on the VPS only by the host doctor (after it asks)
core = mod.SVC.core
core.host_file = CRED_DIR / "host-check.json"
def moshi_report(status):
    core.host_file.write_text(json.dumps({"at": int(time.time()), "checks": {"host-moshi-key": {"status": status, "summary": "Moshi's key can sign in as root (SHA256:abc)" if status == "ok" else "no key"}}}))
    core._cache = None
    return c.post("/p/check/moshi-key").json()
m = moshi_report("error")
check(m["status"] == "error" and m["fix"]["type"] == "secrets" and m["fix"]["fields"][0]["key"] == "MOSHI_SSH_PUBKEY", "missing Moshi key asks for it (Keys banner)")
check(c.post("/p/secret", json={"key": "MOSHI_SSH_PUBKEY", "value": "ssh-ed25519 AAAA; rm -rf /"}).status_code == 400, "a bad public key is refused")
PUB = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOGOC/N77BgvtZdG/uidgdTbvzLfmJuahdbTZgOlB2FC moshi"
check(c.post("/p/secret", json={"key": "MOSHI_SSH_PUBKEY", "value": PUB}).status_code == 200, "Moshi public key saved")
m = moshi_report("error")
check(m["status"] == "warn" and "Auto fix" in m["summary"] and m["fix"]["type"] == "host", "saved but not on the VPS: Auto fix adds it")
hfm = sys.modules.get(spec.name + ".hostfix")
mc = hfm.command("moshi-key")
check(mc and "authorized_keys" in mc and "'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOGOC/N77BgvtZdG/uidgdTbvzLfmJuahdbTZgOlB2FC moshi'" in mc
      and "grep -qsF" in mc and hfm.Jobs.allowed("moshi-key"), "the Moshi key command adds exactly the saved key line, once")
check(moshi_report("ok")["status"] == "ok", "on the VPS: ok")
c.post("/p/secret/clear", json={"key": "MOSHI_SSH_PUBKEY"})

# Auto fix for VPS checks: only commands from the table, handed to Mosses for axHub's vps.run, run once approved there
hf = sys.modules.get(spec.name + ".hostfix")
check(hf is not None, "hostfix module loaded with the plugin")
calls = []
def fake_call(states):
    def f(tool, args, conf=None):
        calls.append((tool, args["command"], conf))
        st_ = states.pop(0)
        if st_ == "confirm": return {"confirm": "11111111-2222-3333-4444-555555555555"}
        if st_ == "reject": raise hf.HubError("The user rejected this call.")
        return {"ok": "$ cmd\nexit 0 · 10 ms\n"}
    return f
os.environ["AXHUB_TOKEN"] = "hub-token-for-test"


class FakeMosses:
    """axf.agents@1 with Mosses holding axhub_call: every Auto fix goes through him."""
    def __init__(self, tools=("axhub_call",), answers=None):
        self.tools, self.answers, self.runs = tools, list(answers or []), []
    def get_agent(self, aid):
        return {"id": aid, "name": "Mosses", "system_prompt": "You are Mosses.", "tools": [{"name": t} for t in self.tools]} if aid == "coder" else None
    def run_tool(self, aid, name, args, ctx=None):
        self.runs.append((aid, name, args))
        return json.dumps(self.answers.pop(0)) if self.answers else json.dumps({"status": "ok", "output": "$ x\nexit 0 · 1 ms"})


ms = sys.modules.get(spec.name + ".mosses")
fm = FakeMosses(answers=[{"status": "confirm", "confirmationId": "11111111-2222-3333-4444-555555555555", "link": "https://hub/a"}, {"status": "ok", "output": "$ ufw\nexit 0 · 2 ms"}])
plugin_services.provide("axf.agents@1", fm, "fake-mosses")
r1 = ms.call("vps.run", {"command": "ufw allow 60000:61000/udp"})
r2 = ms.call("vps.run", {"command": "ufw allow 60000:61000/udp"}, "11111111-2222-3333-4444-555555555555")
aid, tool, a1 = fm.runs[0]
check(r1 == {"confirm": "11111111-2222-3333-4444-555555555555"} and r2["ok"].endswith("exit 0 · 2 ms"), "Auto fix goes through Mosses: approval id, then the output")
check(aid == "coder" and tool == "axhub_call" and a1["tool"] == "vps.run" and a1["wait"] is False and a1["arguments"]["command"] == "ufw allow 60000:61000/udp"
      and fm.runs[1][2]["confirmation_id"] == "11111111-2222-3333-4444-555555555555", "…as Mosses's axhub_call (the exact command, no waiting, then the approval id)")
fm.answers = [{"status": "error", "message": "Rejected on the hub."}]
try:
    ms.call("vps.run", {"command": "x"}); rej = ""
except hf.HubError as e:
    rej = str(e)
check(rej == "Rejected on the hub.", "the hub's answer comes back through Mosses")
plugin_services.withdraw("fake-mosses")
plugin_services.provide("axf.agents@1", FakeMosses(tools=("repo_read",)), "fake-mosses")
check("Safety" in ms.ready()[1], "Mosses without axhub_call: says to allow him dangerous tools")
plugin_services.withdraw("fake-mosses")
check("agent manager" in ms.ready()[1], "no agent manager: says Auto fix needs Mosses")
plugin_services.provide("axf.agents@1", FakeMosses(), "fake-mosses")
rechecked = []
jobs = hf.Jobs(lambda cid: rechecked.append(cid), fake_call(["confirm", "confirm", "ok"]), poll_s=0.01)
jobs.start("host-mosh-ports")
for _ in range(200):
    if (jobs.get("host-mosh-ports") or {}).get("state") in ("done", "failed"): break
    time.sleep(0.01)
j = jobs.get("host-mosh-ports")
check(j["state"] == "done" and rechecked == ["host-mosh-ports"], "approved on the hub → ran, then re-checked")
check(calls[0] == ("vps.run", "ufw allow 60000:61000/udp && bash /opt/axf/deploy/console-doctor.sh --report", None) and calls[-1][2], "the exact table command, then the same call with the approval id")
jobs2 = hf.Jobs(lambda cid: None, fake_call(["confirm", "reject"]), poll_s=0.01)
jobs2.start("host-mosh")
for _ in range(200):
    if (jobs2.get("host-mosh") or {}).get("state") in ("done", "failed"): break
    time.sleep(0.01)
check(jobs2.get("host-mosh")["state"] == "failed" and "Rejected" in jobs2.get("host-mosh")["message"], "rejected on the hub → nothing runs")
try:
    jobs.start("host-moshi-key"); refused = False
except hf.HubError:
    refused = True
check(refused and not hf.Jobs.allowed("host-moshi-key") and not hf.Jobs.allowed("host-mosh; rm -rf /"), "checks not in the table (Moshi key, anything else) are refused")
# Claude on failure: a failed fix goes to headless Claude Code on the VPS through vps.run (approved), reporting on an entry
cf = sys.modules.get(spec.name + ".claudefix")
check(cf is not None, "claudefix module loaded with the plugin")
fails = []
jf = hf.Jobs(lambda cid: None, lambda tool, args, conf=None: {"ok": "$ cmd\nexit 1 · 5 ms\nE: no mosh"}, poll_s=0.01, on_fail=lambda cid, why: fails.append((cid, why)))
jf.start("host-mosh")
for _ in range(200):
    if (jf.get("host-mosh") or {}).get("state") in ("done", "failed"): break
    time.sleep(0.01)
time.sleep(0.02)
check(fails and fails[0][0] == "host-mosh" and "no mosh" in fails[0][1], "a VPS fix that ran and failed is handed on, with the output's last lines")
fails.clear()
jr = hf.Jobs(lambda cid: None, fake_call(["confirm", "reject"]), poll_s=0.01, on_fail=lambda cid, why: fails.append(cid))
jr.start("host-mosh")
for _ in range(200):
    if (jr.get("host-mosh") or {}).get("state") in ("done", "failed"): break
    time.sleep(0.01)
check(not fails, "a fix Brett rejected on the hub is never handed to Claude")

class FakeChanges:
    def __init__(self): self.opened, self.updates = [], []
    def open(self, e, by): self.opened.append((e, by)); return {"id": "chg-20261022-abcdef1234"}
    def update(self, cid, patch): self.updates.append((cid, patch)); return {}
fc = FakeChanges()
sett = {"claudeOnFail": False, "claudeShell": False}
class FakeDispatch:
    """The Build orchestrator's axf.build-dispatch@1: records what it was asked to queue."""
    def __init__(self, fail: str = ""): self.calls, self.fail = [], fail
    def request(self, title, detail="", **kw):
        if self.fail: raise RuntimeError(self.fail)
        self.calls.append((title, detail, kw)); return {"ok": True, "id": f"fix-build-{len(self.calls)}", "status": "queued"}
fd = FakeDispatch()
L = cf.Launches(lambda: sett, changes=lambda: fc, dispatch=lambda: fd)
bad = {"id": "host-mosh", "service": "vps", "title": "mosh server", "status": "error", "summary": "mosh-server not installed",
       "details": ["x" * 300] * 12, "instructions": ["sudo apt-get install -y mosh"], "fix": {"type": "host", "command": "bash /opt/axf/deploy/console-doctor.sh --fix host-mosh"}}
check(L.maybe_launch(bad, "apt failed") is None and not fd.calls, "setting off: nothing is handed over")
sett["claudeOnFail"] = True
check(L.maybe_launch({**bad, "status": "ok"}, "x") is None, "a check that passes is never handed over")
j = L.maybe_launch(bad, "apt failed")
check(j["state"] == "launched" and j["build"] == "fix-build-1" and "Queue" in j["message"], "a failed fix goes to the Build orchestrator's Queue as a build (the one way to start builds)")
title, detail, kw = fd.calls[0]
check("mosh server" in title and kw.get("queue") is True and kw.get("priority") == "P1" and kw.get("by") == "systems-check", "filed as High, straight to the Queue, by systems-check")
check("mosh server" in detail and "never main" in detail and "secrets" in detail, "the brief names the check, the branch rule and the secrets rule")
check(not hasattr(cf, "launch_command") and not hasattr(cf, "headless") and not hasattr(L, "_run"), "no launcher, no axHub vps.run: nothing here starts a session")
check(fc.opened and fc.opened[0][0]["kind"] == "fix" and any("Build orchestrator" in str(p.get("doing", "")) for _, p in fc.updates),
      "a change-log entry is opened and says which orchestrator build it became")
check(L.maybe_launch(bad, "again")["state"] == "launched" and len(fd.calls) == 1, "not handed over again within the cooldown")
sett["claudeShell"] = True
L2 = cf.Launches(lambda: sett, changes=lambda: fc, dispatch=lambda: fd)
L2.maybe_launch({**bad, "id": "host-docker"}, "x")
check("may run shell commands" in fd.calls[-1][1], "shell on: the brief allows commands")
L3 = cf.Launches(lambda: sett, changes=lambda: fc, dispatch=lambda: None)
check(L3.maybe_launch({**bad, "id": "host-x"}, "x")["state"] == "failed" and "orchestrator is off" in L3.get("host-x")["message"], "orchestrator off: the fix is not started another way, and it says why")
L4 = cf.Launches(lambda: sett, changes=lambda: fc, dispatch=lambda: FakeDispatch("no room"))
check(L4.maybe_launch({**bad, "id": "host-y"}, "x")["state"] == "failed" and any(p.get("status") == "failed" for _, p in fc.updates), "the orchestrator refusing it → failed, and the entry says so")
check("rm -rf" not in cf.branch_for("host-mosh; rm -rf /"), "odd ids never reach a branch name")
check(c.post("/p/claude/host-mosh", json={}).status_code == 409, "the route refuses while the setting is off")
check(c.get("/p/claude").json()["on"] is False, "GET claude reports the setting")
# Every check gets a fix (Oct 23 2026): fixed commands for what can run unattended, Mosses for the rest
cmds = c.get("/p/autofix").json()["commands"]
check("host-report" in cmds, "host report has a fixed VPS command")
ms_ = sys.modules.get(spec.name + ".mosses")
done = []
tk = ms_.Tasks(lambda cid: done.append(cid), run=lambda aid, prompt: {"text": "Ran claude-sync install.\nFixed.", "tools": [{"name": "axhub_call"}]})
j = tk.start({"id": "host-claude-sync", "title": "claude-sync", "service": "claude", "status": "warn", "summary": "not installed",
              "instructions": ["git clone https://github.com/MossesX/axHub ~/axHub"], "fix": {"type": "host", "command": "bash /opt/axf/deploy/console-doctor.sh --fix host-claude-sync"}})
for _ in range(200):
    if (tk.get("host-claude-sync") or {}).get("state") in ("done", "failed"): break
    time.sleep(0.01)
j = tk.get("host-claude-sync")
check(j["state"] == "done" and j["message"] == "Fixed." and j["commands"] == 1 and done == ["host-claude-sync"], "a check with no fixed command goes to Mosses; then it's checked again")
p_ = ms_.task_prompt({"id": "x", "title": "T", "service": "vps", "status": "warn", "summary": "S", "details": ["d1"], "instructions": ["i1"], "fix": {"type": "host", "command": "do-it"}})
check("axhub_call" in p_ and "vps.run" in p_ and "d1" in p_ and "i1" in p_ and "Known fix command: do-it" in p_ and "console-doctor.sh --report" in p_, "Mosses gets the check's details and how to work")
bad = ms_.Tasks(lambda cid: None, run=lambda aid, prompt: (_ for _ in ()).throw(RuntimeError("no provider")))
bad.start({"id": "y", "title": "Y"})
for _ in range(200):
    if (bad.get("y") or {}).get("state") in ("done", "failed"): break
    time.sleep(0.01)
check(bad.get("y")["state"] == "failed" and "no provider" in bad.get("y")["message"], "when Mosses can't finish it says why")
# Vinny first, then Mosses, then Claude (Oct 24 2026)
class FakeVinny:
    def __init__(self, call_answers=None, run_state="done", has=True):
        self.calls, self.call_answers, self.run_state, self.has, self.started = [], list(call_answers or []), run_state, has, []
    def ready(self): return True, ""
    def auto_fix_first(self): return True
    def call(self, tool, arguments, conf=None, timeout=600, reason=""):
        self.calls.append((tool, arguments, conf))
        a = self.call_answers.pop(0) if self.call_answers else {"ok": "$ x\nexit 0"}
        if isinstance(a, Exception): raise a
        return a
    def find_fix(self, key, text=""): return {"id": "doc", "name": "Doctor", "kind": "vps"} if self.has else None
    def start_fix(self, key, text="", ctx=None, source=""):
        self.started.append((key, ctx)); return {"id": "r1", "name": "Doctor", "state": "running"} if self.has else None
    def get_run(self, rid): return {"id": rid, "name": "Doctor", "state": self.run_state, "message": "Done." if self.run_state == "done" else "exit 1", "output": "ok"}
fv = FakeVinny()
plugin_services.provide("axf.vinny@1", fv, "fake-vinny")
before = len(fm.runs) if hasattr(fm, "runs") else 0
r = ms_.call("vps.run", {"command": "ufw allow 60000:61000/udp"})
check(r == {"ok": "$ x\nexit 0"} and fv.calls and fv.calls[0][1]["command"] == "ufw allow 60000:61000/udp", "a fixed command goes to Vinny first")
fv.call_answers = [hf.HubError("Vinny couldn't take it: off")]
fm2 = FakeMosses(); plugin_services.withdraw("fake-mosses"); plugin_services.provide("axf.agents@1", fm2, "fake-mosses")
r = ms_.call("vps.run", {"command": "y"})
check(r["ok"].startswith("$ x") and len(fm2.runs) == 1, "…and to Mosses when Vinny can't take it")
fv.call_answers = [hf.HubError("Rejected on the hub.")]
try:
    ms_.call("vps.run", {"command": "y"}); rej2 = ""
except hf.HubError as e:
    rej2 = str(e)
check(rej2 == "Rejected on the hub." and len(fm2.runs) == 1, "…but never after Brett rejected it")
def _wait(tk_, cid):
    for _ in range(300):
        if (tk_.get(cid) or {}).get("state") in ("done", "failed"): return tk_.get(cid)
        time.sleep(0.01)
    return tk_.get(cid)
mos, claude_ = [], []
tk2 = ms_.Tasks(lambda cid: None, run=lambda aid, p: mos.append(p) or {"text": "ok", "tools": []}, status=lambda cid: "ok",
                on_fail=lambda cid, why: claude_.append(why), vinny_svc=lambda: fv, sleep=lambda s: None)
fv.run_state = "done"
tk2.start({"id": "host-report", "title": "Report"})
j = _wait(tk2, "host-report")
check(j["state"] == "done" and j["message"].startswith("Fixed by Vinny") and not mos and not claude_, "a check Vinny has a command for is fixed by Vinny, no model")
fv.run_state = "failed"; st_ = {"v": "warn"}
tk3 = ms_.Tasks(lambda cid: None, run=lambda aid, p: mos.append(p) or {"text": "tried", "tools": []}, status=lambda cid: st_["v"],
                on_fail=lambda cid, why: claude_.append(why), vinny_svc=lambda: fv, sleep=lambda s: None)
tk3.start({"id": "host-report", "title": "Report"})
j = _wait(tk3, "host-report"); time.sleep(0.05)
check(mos and "Already tried: Vinny" in mos[-1] and claude_, "Vinny fails → Mosses gets it (told what was tried) → still failing → Claude")
fv.has = False; mos.clear(); claude_.clear()
tk4 = ms_.Tasks(lambda cid: None, run=lambda aid, p: mos.append(p) or {"text": "fixed", "tools": []}, status=lambda cid: "ok",
                on_fail=lambda cid, why: claude_.append(why), vinny_svc=lambda: fv, sleep=lambda s: None)
tk4.start({"id": "z", "title": "Z"}); _wait(tk4, "z"); time.sleep(0.05)
check(len(mos) == 1 and "Already tried" not in mos[0] and not claude_, "no command for it in Vinny's book → straight to Mosses")
plugin_services.withdraw("fake-vinny")
plugin_services.withdraw("fake-mosses")
r = c.post("/p/mosses/host-claude-sync")
check(r.status_code == 409 and "Mosses" in r.json()["detail"] and c.get("/p/mosses").json()["ready"] is False, "without Mosses the badge says exactly what's missing")
plugin_services.provide("axf.agents@1", FakeMosses(), "fake-mosses")
check(c.post("/p/autofix/host-claude-login").status_code == 400, "route refuses checks that need you at the machine")
del os.environ["AXHUB_TOKEN"]
plugin_services.withdraw("fake-mosses")
r = c.post("/p/autofix/host-mosh")
check(r.status_code == 409 and "Mosses" in r.json()["detail"], "without Mosses there's no Auto fix (it says so)")

# AI switches need the assistant + Mosses
a = c.get("/p/ai").json()
check(not a["requirements"]["ok"] and not a["effective"]["systems"], "AI greyed out with nothing installed")
r409 = c.post("/p/ai/test")
check(r409.status_code == 409 and "AI assistant" in r409.json()["detail"] and "Mosses" in r409.json()["detail"], "AI test says what's missing")
def _providing(cap):
    return sorted(f.parent.name for f in (REPO / "apps/console-web/plugins").glob("*/plugin.json")
                  if not f.parent.name.startswith("_") and f"service:{cap}" in json.loads(f.read_text()).get("provides", []))


check(sorted(p["folder"] for p in a["requirements"]["assistant"]["providers"]) == _providing("axf.llm@1"), "the missing assistant is found by capability (for the install link)")
check(sorted(p["folder"] for p in a["requirements"]["mosses"]["providers"]) == _providing("axf.agents@1")
      and all(p["tab"] for p in a["requirements"]["mosses"]["providers"]), "…and the agent manager, with its settings tab")
check(c.put("/p/settings", json={"ai": {"systems": True}}).status_code == 409, "can't turn AI on while something's missing")
check(c.post("/p/routine/run").status_code == 409, "no AI run while off")
st = c.get("/p/ai/state").json()
check(not st["ok"] and "isn't connected" in st["error"], "key Auto fix: Claude not connected without the assistant + Mosses")
check(c.post("/p/keys/GITHUB_TOKEN/guide").status_code == 409, "key Auto fix refused while Claude isn't connected")

REPLY = {"checks": [
    {"id": "coolify-url-set", "kind": "env", "params": {"name": "COOLIFY_URL"}, "title": "Coolify URL", "service": "coolify", "severity": "warn", "why": "redeploys need it"},
    {"id": "readme", "kind": "file", "params": {"path": "README.md"}, "title": "README exists", "severity": "info"},
    {"id": "pkg-name", "kind": "json", "params": {"path": "apps/console-web/package.json", "key": "name"}, "title": "console package name"},
    {"id": "containers", "kind": "service", "params": {"name": "axf.containers@1"}, "title": "container access"},
    {"id": "evil-path", "kind": "file", "params": {"path": "../../etc/passwd"}, "title": "x"},
    {"id": "evil-kind", "kind": "command", "params": {"cmd": "rm -rf /"}, "title": "x"},
    {"id": "evil-http", "kind": "http", "params": {"url": "http://169.254.169.254/latest"}, "title": "x"},
    {"id": "readme", "kind": "file", "params": {"path": "README.md"}, "title": "dupe"},
]}


class FakeLlm:
    calls: list = []

    def profiles(self):
        return [{"id": "fake", "keyReady": True}]

    def complete(self, messages, system=None, profile=None, model=None, tools=None, params=None):
        self.calls.append({"system": system, "text": messages[-1]["content"]})
        if messages[-1]["content"].startswith("Connection test"):
            if getattr(self, "broken", False):
                raise RuntimeError("401 invalid x-api-key")
            return {"text": "OK, Mosses here.", "model": "fake-1", "profile": "fake"}
        if messages[-1]["content"].startswith("Brett needs a"):
            return {"text": "1. Open the page\n2. Tap Generate token\n3. Copy it\n4. Paste it here", "model": "fake-1"}
        if messages[-1]["content"].startswith("You're running the systems check"):
            return {"text": "Aight boss, here's the routine:\n" + json.dumps(REPLY), "model": "fake-1", "profile": "fake"}
        return {"text": "## New\n- **Mosses** got container powers\n- Snapshots before every change", "model": "fake-1"}


class FakeAgents:
    def get_agent(self, aid):
        return {"id": aid, "name": "Mosses", "system_prompt": "You are Mosses."} if aid == "coder" else None


llm = FakeLlm()
plugin_services.provide("axf.llm@1", llm, "fake-assistant")
check(not c.get("/p/ai").json()["requirements"]["ok"], "assistant alone isn't enough")
plugin_services.provide("axf.agents@1", FakeAgents(), "fake-agent-manager")
a = c.get("/p/ai").json()
check(a["requirements"]["ok"] and a["requirements"]["mosses"]["name"] == "Mosses", "assistant + Mosses → AI available")
t = c.post("/p/ai/test").json()
check(t["ok"] and t["agent"] == "Mosses" and t["model"] == "fake-1" and t["reply"].startswith("OK") and t["ms"] >= 0 and "You are Mosses" in llm.calls[-1]["system"], "AI test: one request through the assistant, as Mosses (switches still off)")
llm.broken = True
t = c.post("/p/ai/test").json()
check(not t["ok"] and "invalid x-api-key" in t["error"], "AI test reports the provider's error")
check(not c.get("/p/ai/state").json()["ok"], "AI state follows a failed test")
check(c.post("/p/keys/GITHUB_TOKEN/guide").status_code == 409, "key Auto fix greyed out while Claude's connection fails")
llm.broken = False
st = c.get("/p/ai/state?refresh=true").json()
check(st["ok"] and st["model"] == "fake-1", "AI state ok once Claude answers")
g = c.post("/p/keys/GITHUB_TOKEN/guide").json()
check(g["url"].startswith("https://github.com/settings/personal-access-tokens/new?") and "contents=write" in g["url"] and "actions=write" in g["url"] and "target_name=MossesX" in g["url"], "GitHub: pre-filled fine-grained token page")
check(len(g["steps"]) == 4 and "Paste" in g["steps"][-1] and "Brett needs a GitHub token" in llm.calls[-1]["text"], "Claude writes the steps for this key")
check(c.post("/p/keys/ANTHROPIC_API_KEY/guide").json()["url"] == "https://console.anthropic.com/settings/keys", "Anthropic key page")
check(c.post("/p/keys/COOLIFY_URL/guide").status_code == 404 and c.post("/p/keys/NOPE/guide").status_code == 404, "only secret keys the console asks for")
check(all("ghp_" not in str(x) and "sk-ant" not in str(x) for x in g.values()), "the guide never carries a key")
check(c.put("/p/settings", json={"ai": {"systems": True, "whatsnew": True}}).status_code == 200, "AI switches turn on")
rr = c.post("/p/routine/run").json()["routine"]
kept = {x["id"] for x in rr["checks"]}
check(kept == {"coolify-url-set", "readme", "pkg-name", "containers"}, f"AI routine validated (kept {sorted(kept)})")
check(len(rr["rejected"]) == 4 and rr["agent"] == "Mosses" and rr["head"], "bad proposals rejected; routine records agent and commit")
check("You are Mosses" in llm.calls[-1]["system"] and "Console plugins" in llm.calls[-1]["text"] and "secrets.env" not in llm.calls[-1]["text"].replace("credentials", ""),
      "Mosses gets a codebase digest (no secret values)")
r = c.get("/p/check?force=1").json()
rc = {x["id"]: x for x in r["checks"] if x["id"].startswith("routine:")}
check(rc["routine:readme"]["status"] == "ok" and rc["routine:pkg-name"]["status"] == "ok", "routine checks run")
check(rc["routine:coolify-url-set"]["status"] == "warn" and rc["routine:coolify-url-set"]["service"] == "coolify", "failing routine check keeps its severity and group")
check(r["routine"]["checks"] == 4 and not r["routine"]["stale"], "report says where the routine came from")
c.put("/p/settings", json={"ai": {"systems": False}})
n_calls = len(llm.calls)
r = c.get("/p/check?force=1").json()
check(any(x["id"] == "routine:readme" for x in r["checks"]) and len(llm.calls) == n_calls, "AI off: the saved routine still runs, with no model call")
check("pattern" not in routine.validate([{"id": "x1", "kind": "env", "params": {"name": "A_B", "pattern": "(a|aa)+$"}}])[0][0]["params"], "env checks are presence only (no pattern on a secret's value)")
check(routine._public_ips("localhost") == [] and routine._public_ips("10.0.0.1") == [], "https checks resolve once and only to public addresses")
check(routine.run_one({"id": "h", "kind": "http", "params": {"url": "https://localhost/"}, "title": "h", "service": "routine", "severity": "warn"}, mod.SVC.core.item)["summary"].startswith("refused"),
      "https checks only reach public hosts")

# What's new (one shared "seen" point on the server; only admins move it)
head = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
base = subprocess.run(["git", "-C", str(REPO), "rev-parse", "--verify", "-q", "HEAD~3^{commit}"], capture_output=True, text=True).stdout.strip()
w = c.get("/p/whats-new").json()
check(any(p["folder"] == "systems-check" for p in w["plugins"]), "plugin versions listed (for added / updated / removed)")
check(w["seen"]["sha"] == head and not w["commits"], "first run starts counting from now, for everyone")
check(w["canClear"] is True and c.get("/p/whats-new", headers={"x-test-role": "user"}).json()["canClear"] is False, "canClear: admins yes, hub users no")
check(c.get("/p/whats-new", headers={"x-test-role": "none"}).json()["canClear"] is False, "unknown caller can't clear (fails closed)")
check(c.post("/p/whats-new/seen", json={"head": head}, headers={"x-test-role": "user"}).status_code == 403, "a non-admin can't clear What's new")
check(c.post("/p/whats-new/seen", json={"head": head}, headers={"x-test-role": "none"}).status_code == 403, "an unknown caller can't clear What's new")
check(c.post("/p/whats-new/seen", json={"head": "../../x"}).status_code == 400, "head must look like a commit id")
check(c.post("/p/whats-new/seen", json={"head": "f" * 40}).status_code == 400, "head must be a commit on the branch")
if not base:  # a shallow checkout (CI clones one commit): no history to count changes in
    print("  - commit-range checks skipped (shallow clone: no HEAD~3)")
    base = head
else:
    store = mod.store
    store.save_whats_new_seen(base, {"systems-check": "0.0.0"}, "test")
    w = c.get("/p/whats-new", headers={"x-test-role": "user"}).json()
    check(w["head"] == head and w["known"] and len(w["commits"]) >= 1 and base not in [x["sha"] for x in w["commits"]], "commits since the shared seen point (not the seen one)")
    check(w["seen"]["plugins"] == {"systems-check": "0.0.0"}, "seen plugin versions shared (so updates show)")
    w = c.get("/p/whats-new?summary=1").json()
    check(w["summary"]["text"].startswith("## New") and w["summary"]["agent"] == "Mosses", "AI summary by Mosses")
    c.put("/p/settings", json={"ai": {"whatsnew": False}})
    n_calls = len(llm.calls)
    w = c.get("/p/whats-new?summary=1").json()
    check(w["summary"]["cached"] and len(llm.calls) == n_calls, "AI off: the saved summary still shows, no model call")
    r = c.post("/p/whats-new/seen", json={"head": head})
    check(r.status_code == 200 and r.json()["seen"]["by"] == "console-token", "an admin clears it (who is recorded)")
    w = c.get("/p/whats-new", headers={"x-test-role": "user"}).json()
    check(not w["commits"] and w["seen"]["sha"] == head, "cleared for every viewer")
c.put("/p/settings", json={"whatsNewBanner": False})
check(c.get("/p/whats-new").json()["banner"] is False, "banner can be switched off")

plugin_services.withdraw("fake-agent-manager")
check(not c.get("/p/ai").json()["effective"]["systems"], "removing Mosses switches AI off again")
check(c.post("/p/ai/test").status_code == 409, "AI test refused again without Mosses")
check(c.delete("/p/routine").json()["ok"] and c.get("/p/routine").json()["routine"] is None, "routine can be deleted")

# Coolify address rules (Oct 21 2026): https anywhere, plain http only to Coolify's own container on the Docker network.
_chk = sys.modules.get("axf_console_plugins.systems_check_test.checks")
if _chk is not None:
    from axf_server import http as _h
    check(_h.target_ok("http://coolify:8080", _chk.COOLIFY_INTERNAL_HOSTS) and _h.target_ok("https://coolify.example.com", _chk.COOLIFY_INTERNAL_HOSTS)
          and not _h.target_ok("http://31.97.13.252:8000", _chk.COOLIFY_INTERNAL_HOSTS), "Coolify URL: https or http://coolify only, never http to an IP")
# ---- plugin rows get real Auto fixes (Oct 23 2026)
dv = sys.modules.get(spec.name + ".derive")
tmpd = Path(tempfile.mkdtemp()) / "data"; (tmpd / "sub").mkdir(parents=True); (tmpd / "sub" / "f.json").write_text("{}")
os.chmod(tmpd, 0o755); os.chmod(tmpd / "sub", 0o755); os.chmod(tmpd / "sub" / "f.json", 0o644)
dv._lock_down(tmpd)
check(all((q.stat().st_mode & 0o077) == 0 for q in [tmpd, *tmpd.rglob("*")]), "plugin data folder Auto fix: folders 700, files 600")
flips = []
_old_set = cx.set_plugin_enabled
cx.set_plugin_enabled = lambda f, on: flips.append((f, on))
check(dv._enable(["container-access"])() == "switched on container-access" and flips == [("container-access", True)], "a needed plugin that's off: Auto fix switches it on")
cx.set_plugin_enabled = _old_set
check(hf.command("host-claude-sync") and "git clone -q https://github.com/MossesX/axHub" in hf.command("host-claude-sync") and "claude-sync.mjs install" in hf.command("host-claude-sync"),
      "claude-sync gets a VPS Auto fix (clone or update ~/axHub, then install)")
r = c.post("/p/fix/plugin:nope")
check(r.status_code == 400, "fix: an unknown codebase check has no Auto fix")
# ---- one row per app whose baked framework is behind (Oct 23 2026)
_it = lambda cid, svc, title, st, summ, **k: {"id": cid, "title": title, "status": st, "summary": summ, "fix": k.get("fix"), "autoFix": False, **k}
dv.FIXES.clear()
row = dv._rebake_row(_it, {"dir": "apps/x", "app": "X", "state": "stale", "changed": ["core/a.ts"], "missing": [], "extra": [], "edited": []})
check(row["status"] == "warn" and row["autoFix"] and "rebake:apps/x" in dv.FIXES and "re-bake" in row["title"], "stale app: its own warn row with Auto fix")
row = dv._rebake_row(_it, {"dir": "apps/y", "app": "Y", "state": "edited", "edited": ["core/b.ts"]})
check(row["status"] == "warn" and "rebake:apps/y" not in dv.FIXES and row.get("instructions"), "edited copy: no Auto fix (edits would be lost), instructions instead")
check(dv._rebake_row(_it, {"dir": "apps/z", "state": "current"})["status"] == "ok", "current app: ok row")
_old_node = dv._node
dv._node = lambda args, timeout=30: {"pushed": True, "pr": "https://github.com/o/r/pull/9"} if args[1] == "publish" and args[2] == "apps/x" else None
check("pull/9" in dv.FIXES["rebake:apps/x"](), "Auto fix publishes the re-bake as a pull request")
dv._node = lambda args, timeout=30: {"error": "re-baking needs GITHUB_TOKEN"}
try:
    dv.FIXES["rebake:apps/x"]()
    check(False, "a failed re-bake raises")
except RuntimeError as e:
    check("GITHUB_TOKEN" in str(e), "a failed re-bake says why")
dv._node = _old_node
dv.FIXES.clear()
doctor = (Path(__file__).resolve().parents[4] / "deploy" / "console-doctor.sh").read_text()
check('export PATH="$USER_HOME/.local/bin:$PATH"' in doctor, "doctor sees ~/.local/bin (claude, claude-pick, claude-sync) from cron and vps.run")

# ---- Fix failed dialog (Oct 28 2026): approved launch, connection badge, VPS command (Vinny first)
sett["claudeOnFail"] = False
L2 = cf.Launches(lambda: sett, changes=lambda: fc, dispatch=lambda: FakeDispatch())
fbad = {"id": "host-mosh", "service": "vps", "title": "mosh server", "status": "error", "summary": "mosh-server not installed",
        "details": [], "instructions": ["sudo apt-get install -y mosh"], "fix": {"type": "host", "command": "bash /opt/axf/deploy/console-doctor.sh --fix host-mosh"}}
bad2 = {**fbad, "id": "host-tmux"}
check(L2.maybe_launch(bad2, "x") is None, "setting off and not approved: nothing starts")
L2.maybe_launch(bad2, "x", force=True, approved=True)
for _ in range(300):
    if (L2.get("host-tmux") or {}).get("state") in ("launched", "failed"): break
    time.sleep(0.01)
check((L2.get("host-tmux") or {}).get("state") == "launched", "approved in the dialog: queued with the orchestrator without the setting")
_old_ai = mod.ai_state
mod.ai_state = lambda refresh=False: {"ok": True, "model": "claude-opus-5-5", "profile": "Max (brett)", "error": "", "at": 1}
conn = mod.claude_connection()
check(conn["state"] == "ok" and conn["profile"] == "Max (brett)" and conn["model"] == "claude-opus-5-5" and conn["error"] == "", "badge: connected, with model and account")
mod.ai_state = lambda refresh=False: {"ok": False, "model": "", "profile": "", "error": "Your credit balance is too low", "at": 1}
check(mod.claude_connection()["state"] == "no-credit", "badge: out of credits")
mod.ai_state = lambda refresh=False: {"ok": False, "model": "", "profile": "", "error": "401 invalid x-api-key", "at": 1}
check(mod.claude_connection()["state"] == "dead", "badge: dead connection")
r = c.post("/p/fix-help-claude/host-mosh", json={"reason": "x"})
check(r.status_code == 409 and "isn't connected" in r.json()["detail"], "no launch while Claude is dead")
mod.ai_state = _old_ai
_old_v = mod._vinny_svc
class FakeVinny:
    def find_fix(self, key, text=""): return {"id": "restart-console", "name": "Restart the console", "kind": "vps", "command": "docker restart axf-console"} if key == "host-mosh" else None
mod._vinny_svc = lambda: FakeVinny()
v = mod.vps_command(fbad)
check(v and v["by"] == "vinny" and v["command"] == "docker restart axf-console", "VPS command: Vinny's mapped one first")
v = mod.vps_command({**fbad, "id": "host-other"})
check(v and v["by"] == "check" and "console-doctor.sh --fix host-mosh" in v["command"], "else the check's own host command")
mod._vinny_svc = lambda: None
check(mod.vps_command({"id": "x", "fix": {"type": "action"}}) is None, "no command when there is none")
r = c.post("/p/fix-help-vinny/host-mosh")
check(r.status_code == 409 and "Vinny" in r.json()["detail"], "Vinny not ready: says so")
mod._vinny_svc = _old_v

# ---------------------------------------------------------------- live key + health checks (health@1, Oct 30 2026)
probes = sys.modules["axf_console_plugins.systems_check_test.probes"]
health = sys.modules["axf_console_plugins.systems_check_test.health"]
hc = sys.modules["axf_console_plugins.systems_check_test.healthchecks"]
NOW = 1_800_000_000.0
SECRET = "ghp_" + "S" * 36


def gh_fake(user=200, scopes="repo, workflow", expiry="", repo=200, push=True, pulls=200, actions=200):
    calls = []
    def f(url, headers=None, method="GET", body=None, **kw):
        calls.append(url)
        if user == 0:
            return 0, {}, "timed out"
        if url.endswith("/user"):
            h = {} if scopes is None else {"x-oauth-scopes": scopes}
            if expiry:
                h["github-authentication-token-expiration"] = expiry
            return user, h, json.dumps({"login": "MossesX"}) if user == 200 else ""
        if "/pulls" in url:
            return pulls, {}, "[]"
        if "/actions/runs" in url:
            return actions, {}, "{}"
        return repo, {}, json.dumps({"permissions": {"push": push}})
    f.calls = calls
    return f


R = "MossesX/AmberX-AXF"
g = probes.github(SECRET, R, gh_fake(), now=NOW)
check(g["status"] == "ok" and "MossesX" in g["summary"] and SECRET not in json.dumps(g), "GitHub ok: classic token with repo + workflow, no token in the text")
g = probes.github(SECRET, R, gh_fake(user=401), now=NOW)
check(g["status"] == "error" and "401" in g["summary"] and g.get("dead"), "GitHub 401: red, says expired or revoked")
g = probes.github(SECRET, R, gh_fake(scopes="repo"), now=NOW)
check(g["status"] == "error" and "workflow" in g["summary"] and g.get("missing_scope"), "GitHub classic token missing a scope: red, names it")
g = probes.github(SECRET, R, gh_fake(scopes=None, actions=403), now=NOW)
check(g["status"] == "error" and "Actions" in g["summary"], "fine-grained token missing Actions: red, names it")
g = probes.github(SECRET, R, gh_fake(scopes=None, push=False), now=NOW)
check(g["status"] == "error" and "Contents" in g["summary"], "fine-grained token without write: red")
g = probes.github(SECRET, R, gh_fake(scopes=None, repo=404), now=NOW)
check(g["status"] == "error" and "can't see" in g["summary"], "token can't see the repo: red")
soon = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(NOW + 3 * 86400 + 60))
g = probes.github(SECRET, R, gh_fake(expiry=soon), now=NOW)
check(g["status"] == "warn" and "3 days" in g["summary"] and g.get("expiring"), "expiring within a week: amber, says when")
late = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(NOW + 30 * 86400))
check(probes.github(SECRET, R, gh_fake(expiry=late), now=NOW)["status"] == "ok", "expiring in a month: ok")
past = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(NOW - 60))
check(probes.github(SECRET, R, gh_fake(expiry=past), now=NOW)["status"] == "error", "expired: red")
check(probes.parse_expiry("2026-11-05 18:00:00 -0500") == probes.parse_expiry("2026-11-05 23:00:00 UTC"), "expiry header with an offset")
g = probes.github(SECRET, R, gh_fake(user=0), now=NOW)
check(g["status"] == "error" and g.get("unreachable"), "GitHub unreachable: red, marked unreachable")
check(probes.github("", R, gh_fake())["status"] == "warn", "no token: amber (the Keys banner asks for it)")

def simple(code):
    return lambda url, headers=None, method="GET", body=None, **kw: (code, {}, "" if code else "refused")
for name, fn in (("Anthropic key", lambda c: probes.anthropic_key("sk-ant-x", simple(c))), ("Claude sign-in", lambda c: probes.claude_code_token("t", simple(c))),
                 ("OpenAI", lambda c: probes.openai_key("k", simple(c))), ("ElevenLabs", lambda c: probes.elevenlabs_key("k", simple(c))),
                 ("ntfy", lambda c: probes.ntfy("https://ntfy.sh", "axf", "tk", simple(c)))):
    check(fn(200)["status"] == "ok" and fn(401)["status"] == "error" and fn(0).get("unreachable"), f"{name}: ok / 401 red / unreachable")
check(probes.ntfy("https://ntfy.sh", "", "", simple(200))["status"] == "info", "ntfy without a topic: info, not red")

ci = lambda runs: probes.github_ci_main(SECRET, R, lambda *a, **k: (200, {}, json.dumps({"workflow_runs": runs})))
check(ci([{"path": "a.yml", "name": "Android", "conclusion": "success"}, {"path": "a.yml", "name": "Android", "conclusion": "failure"}])["status"] == "ok", "CI on main: newest run per workflow counts")
r = ci([{"path": "d.yml", "name": "Deploy", "conclusion": "failure", "html_url": "https://github.com/x/actions/runs/1"}])
check(r["status"] == "error" and "Deploy" in r["summary"] and r["link"].startswith("https://"), "CI failing on main: red with the run link")
def ci_jobs(url, *a, **k):
    if "/jobs" in url:
        return 200, {}, json.dumps({"jobs": [{"name": "Gradle", "conclusion": "failure"}, {"name": "Web", "conclusion": "success"}, {"name": "Sweep", "conclusion": "failure"}]})
    return 200, {}, json.dumps({"workflow_runs": [{"id": 7, "path": "a.yml", "name": "Android", "conclusion": "failure", "head_sha": "abc1234def", "html_url": "https://github.com/x/actions/runs/7"}]})
r = probes.github_ci_main(SECRET, R, ci_jobs)
check(r["status"] == "error" and r["jobs"] == ["Gradle", "Sweep"] and "Gradle, Sweep" in r["summary"] and r["sha"] == "abc1234def"
      and "failing jobs: Gradle, Sweep" in r["details"][0], "CI failing on main: names the failing jobs")
r = probes.github_ci_main(SECRET, R, lambda url, *a, **k: (500, {}, "") if "/jobs" in url else ci_jobs(url))
check(r["status"] == "error" and r["jobs"] == [] and "Android" in r["summary"], "jobs unreadable: still red, names the workflow")
asked = []
q = hc.queue_ci_fix({"status": "error", "jobs": ["Gradle"], "sha": "abc1234def", "link": "https://github.com/x/actions/runs/7"},
                    run=lambda *a: asked.append(a) or {"ok": True, "agent": "tex", "runId": "job-ci-fix-1"})
check(q["state"] == "started" and q["jobId"] == "job-ci-fix-1" and "tex" in q["message"] and asked[0][0] == "ci-fix"
      and "jobs=Gradle" in asked[0] and "sha=abc1234def" in asked[0], "ci-main auto fix: queues a ci-fix job with the run, jobs and commit")
q = hc.queue_ci_fix({"status": "error", "jobs": ["Gradle"], "sha": "abc1234def"}, run=lambda *a: asked.append(a) or {"ok": True})
check(q["state"] == "started" and len(asked) == 1, "one fix job per red commit")
q = hc.queue_ci_fix({"status": "error", "jobs": [], "sha": "fff0000"}, run=lambda *a: {"ok": False, "why": "nobody owns Fix red CI on main"})
check(q["state"] == "failed" and "nobody owns" in q["message"], "no agent free: the auto fix fails and the item stays red")
check(hc.queue_ci_fix({"status": "ok"}, run=lambda *a: asked.append(a) or {})["state"] == "done" and len(asked) == 1, "green again: nothing queued")

class Usage:
    def __init__(self, used): self.total, self.free = 100e9, (1 - used) * 100e9
check(probes.disk("/", usage=lambda p: Usage(0.9))["status"] == "error" and probes.disk("/", usage=lambda p: Usage(0.5))["status"] == "ok", "disk over 85%: red")

class Run:
    def __init__(self, rc, err=""): self.returncode, self.stderr, self.stdout = rc, err, ""
check(probes.git_push("/x", run=lambda *a, **k: Run(0))["status"] == "ok", "git push dry run ok")
gp = probes.git_push("/x", run=lambda *a, **k: Run(128, "remote: Invalid username or password.\nfatal: Authentication failed for 'https://tok@github.com/x'"))
check(gp["status"] == "error" and gp.get("dead") and "tok@" not in json.dumps(gp), "git push refused: red, credentials stripped from the output")

iso = lambda ms: time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(ms / 1000)) + "Z"
nm = NOW * 1000
b = hc.builds_stuck([{"id": "a", "title": "Build A", "status": "running", "lastSeenAt": iso(nm - 45 * 60_000)},
                     {"id": "b", "title": "Build B", "status": "running", "lastSeenAt": iso(nm - 5 * 60_000)},
                     {"id": "c", "title": "Headless C", "status": "failed", "startedAt": iso(nm - 3600_000), "finishedAt": iso(nm - 3600_000 + 20_000), "result": {"summary": "go-pass ended"}}], nm)
check(b["status"] == "error" and b["stuck"] == 1 and b["quick"] == 1 and "go-pass" in " ".join(b["details"]), "stuck builds: no heartbeat 30 min + launch that exited at once")
check(hc.builds_stuck([{"id": "b", "status": "running", "lastSeenAt": iso(nm - 60_000)}], nm)["status"] == "ok", "a live build isn't stuck")

# fix-merge-failed: a build whose merge was reverted on main stays on the banner until it leaves the status
fm = sys.modules["axf_console_plugins.systems_check_test.fix_merge"]
check(fm.judge([{"id": "a", "status": "running"}, {"id": "gone", "status": "fix-merge-failed", "deleted": True}])["status"] == "ok", "fix-merge-failed: no build in the status is green (deleted ones don't count)")
fj = fm.judge([{"id": "b-new", "title": "Newer", "status": "fix-merge-failed", "statusAt": "2026-12-02T06:00:00.000Z"},
               {"id": "b-old", "title": "Build Old", "status": "fix-merge-failed", "statusAt": "2026-12-02T05:10:00.000Z",
                "failure": {"why": "lander tests: 2 failed"}, "fixPrs": [{"build": "fix-b-old-1", "pr": 7}]},
               {"id": "c", "status": "complete"}])
check(fj["status"] == "error" and fj["count"] == 2 and fj["builds"] == ["b-old", "b-new"] and fj["link"] == "row:b-old", "fix-merge-failed: red, oldest first, linked to its row")
check("Build Old" in fj["details"][0] and "lander tests: 2 failed" in fj["details"][0] and "2026-12-02 05:10 UTC" in fj["details"][0] and "fix build fix-b-old-1" in fj["details"][0], "fix-merge-failed: what broke, since when, the fix build")
check("no fix build on record" in fj["details"][1], "fix-merge-failed: says so when no fix build is on record")
f1 = fm.judge([{"id": "x", "title": "Only one", "status": "fix-merge-failed", "fixMerge": {"fixBuild": {"id": "fix-x"}}}])
check(f1["summary"].startswith("Only one:") and "fix build fix-x" in f1["details"][0], "fix-merge-failed: one build is named in the summary; the lander's own record of the fix build wins")
check(fm.judge(None)["status"] == "unknown", "fix-merge-failed: an unreadable builds store is unknown, not green")
check(len(fm.judge([{"id": f"n{i}", "status": "fix-merge-failed"} for i in range(12)])["details"]) == fm.MAX_LINES + 1, "fix-merge-failed: a long list is cut")
_freg = health.Registry()
fm.register(_freg, "systems-check", read=lambda: [{"id": "z", "status": "fix-merge-failed"}])
_fc = _freg.checks()[fm.CHECK_ID]
check(_fc["run"]()["status"] == "error" and _fc["push"] is False and _fc["breaks"] == fm.BREAKS and _fc["owner"] == "systems-check", "fix-merge-failed: registered on health@1, no second push (the lander sends the alert)")
v = hc.veto_calls([{"id": "host-mosh", "state": "failed", "message": "Denied on the hub", "updatedAt": NOW - 60},
                   {"id": "x", "state": "failed", "message": "exit 1", "updatedAt": NOW - 60}], nm)
check(v["status"] == "warn" and len(v["details"]) == 1, "veto calls denied or expired: amber, one line each")
ct = hc.containers([{"name": "amberx-app-backup-1", "state": "restarting", "status": "Restarting (1) 5 seconds ago"}, {"name": "axf-console", "state": "running", "status": "Up 2 hours"}])
check(ct["status"] == "error" and "amberx-app-backup-1" in ct["summary"], "container in a restart loop: red, named")
_bk = lambda st, status: [{"name": "amberx-app-postgres-1", "state": "running", "status": "Up 2 weeks (healthy)", "labels": {"com.docker.compose.project": "amberx-app", "com.docker.compose.service": "postgres"}},  # noqa: E731
                          {"name": "amberx-app-backup-1", "state": st, "status": status, "labels": {"com.docker.compose.project": "amberx-app", "com.docker.compose.service": "backup"}}]
check(hc.amberx_backups(_bk("restarting", "Restarting (2) 39 seconds ago"))["status"] == "error", "amberx backups: restart loop is red")
check("26 h" in hc.amberx_backups(_bk("running", "Up 3 days (unhealthy)"))["summary"], "amberx backups: unhealthy = newest dump older than 26 h")
check(hc.amberx_backups(_bk("exited", "Exited (2) 1 hour ago"))["status"] == "error", "amberx backups: stopped is red")
check(hc.amberx_backups(_bk("running", "Up 5 minutes (healthy)"))["status"] == "ok", "amberx backups: up and healthy is green")
check(hc.amberx_backups(_bk("running", "Up 5 minutes (healthy)")[:1])["status"] == "error", "amberx backups: stack without its backup container is red")
check(hc.amberx_backups([{"name": "axf-console", "state": "running", "status": "Up"}])["status"] == "info", "amberx backups: no stack on this host is info")

# the monitor: registry, since, hold amber, one push per red episode, resolve on green
clock = [NOW]
pushed, resolved = [], []
reg = health.Registry()
state = {"status": "ok", "summary": "fine"}
reg.register({"id": "demo", "label": "Demo key", "run": lambda: dict(state), "breaks": "the demo stops"}, "some-plugin")
reg.register({"id": "soft", "label": "Soft", "run": lambda: {"status": "error", "summary": "x"}, "severity": "warn"}, "some-plugin")
reg.register({"id": "absent", "label": "Absent", "run": lambda: {"status": "error", "summary": "x"}, "when": lambda: False}, "some-plugin")
reg.register({"id": "boom", "label": "Boom", "run": lambda: 1 / 0}, "some-plugin")
mon = health.Monitor(reg, mod.SVC.core.item, lambda: Path(os.environ["AXF_SYSTEMS_CHECK_DIR"]) / "health-test.json",
                     raise_alert=pushed.append, resolve=resolved.extend, clock=lambda: clock[0])
items = {i["id"]: i for i in mon.run(force=True)}
check(set(items) == {"demo", "soft", "boom"}, "registered checks run; one whose `when` is false shows nothing")
check(items["soft"]["status"] == "warn", "severity warn caps a failure at amber")
check(items["boom"]["status"] == "unknown" and "itself failed" in items["boom"]["summary"], "a check that throws is reported, never fatal")
check(items["demo"]["breaks"] == "the demo stops" and items["demo"]["owner"] == "some-plugin" and items["demo"]["health"], "item carries breaks + owner")
state.update(status="error", summary="Demo refused (401).", unreachable=False)
clock[0] += 60
it = mon.annotate(mon.run(force=True))
d = next(i for i in it if i["id"] == "demo")
check(d["status"] == "error" and d["since"] == int(clock[0] * 1000), "red with since = when it broke")
check(len([p for p in pushed if p["key"] == "system:demo"]) == 1 and "Breaks: the demo stops" in pushed[-1]["body"], "new red item pushed once, with what it breaks")
for _ in range(3):
    clock[0] += 900
    mon.run(force=True)
check(len([p for p in pushed if p["key"] == "system:demo"]) == 1, "no repeat pushes while it stays red")
check(next(i for i in mon.items() if i["id"] == "demo")["status"] == "error", "still red")
state.update(status="ok", summary="fine")
clock[0] += 900
mon.run(force=True)
check("system:demo" in resolved, "green again by itself: the phone alert resolves")
state.update(status="error", summary="Couldn't reach demo.", unreachable=True)
clock[0] += 900
d = next(i for i in mon.run(force=True) if i["id"] == "demo")
check(d["status"] == "warn" and d.get("holding") and len([p for p in pushed if p["key"] == "system:demo"]) == 1, "unreachable: held amber first, not pushed")
clock[0] += health.HOLD_S + 1
d = next(i for i in mon.run(force=True) if i["id"] == "demo")
check(d["status"] == "error" and len([p for p in pushed if p["key"] == "system:demo"]) == 2, "still unreachable after the hold: red, pushed (a new episode)")
mon2 = health.Monitor(reg, mod.SVC.core.item, lambda: Path(os.environ["AXF_SYSTEMS_CHECK_DIR"]) / "health-test.json", raise_alert=pushed.append, clock=lambda: clock[0])
clock[0] += 900
mon2.run(force=True)
check(len([p for p in pushed if p["key"] == "system:demo"]) == 2, "a console restart doesn't push the same red item again (state file)")
reg.unregister_owner("some-plugin")
check(not mon.items(), "a plugin's checks leave with it")
check(SECRET not in Path(os.environ["AXF_SYSTEMS_CHECK_DIR"], "health-test.json").read_text(), "no secret in the state file")

# the console's own registry: service, endpoints, built-ins
svc = plugin_services.get("axf.health@1")
check(svc is mod.REGISTRY and {"git-push", "ci-main", "builds-stuck", "disk", "push-path", "veto-calls"} <= set(svc.checks()), "axf.health@1 provided with the built-in checks")
for k in ("git-push", "ci-main", "disk", "containers", "builds-stuck"):
    mod.REGISTRY.checks()[k]["run"] = (lambda: {"status": "ok", "summary": "fake"})
# The background monitor's first run probes the real disk: on a host over its limit it tries the real Auto fix (mode 'on'
# by default) and that attempt would show on the item below. Stop it and forget what it found; 'ask' is saved before the
# disk turns red, so no run in between can act on the old mode.
mod.MONITOR.stop()
for _ in range(100):  # an attempt already started finishes (or fails) within a moment; then its record is dropped
    if (mod.MONITOR.autofix_state("disk") or {}).get("state") != "running":
        break
    time.sleep(0.05)
mod.MONITOR.forget("disk")
with mod.MONITOR._lock:  # noqa: SLF001
    mod.MONITOR._load().pop("disk", None)  # noqa: SLF001
    mod.MONITOR._save()  # noqa: SLF001
check(c.put("/p/settings", json={"autoFix": {"disk": "ask"}}).json()["autoFix"] == {"disk": "ask"}, "auto-fix setting saved per check")
mod.REGISTRY._checks["disk"]["run"] = lambda: {"status": "error", "summary": "Disk is 91% full."}  # noqa: SLF001
mod.MONITOR.last_run = 0
h = c.post("/p/health/run").json()
disk = next(i for i in h["items"] if i["id"] == "disk")
check(disk["status"] == "error" and disk["breaks"] and disk["since"] and disk["fix"]["type"] == "host", "Check now runs health; red disk item has breaks, since and a fix")
check(disk.get("autoFixMode") == "ask" and disk.get("autoFixLabel") and not disk.get("autofix"), "ask first: red with its Auto fix offered, nothing run")
rep = c.get("/p/check?force=1").json()
check(any(x["id"] == "disk" and x["status"] == "error" for x in rep["checks"]), "health items are in the banner report")
check(all("since" in x for x in rep["checks"] if x["status"] in ("error", "warn")), "every banner issue says since when")
gt = next(x for x in rep["checks"] if x["id"] == "github-token")
check(gt.get("breaks", "").startswith("The push banner"), "GitHub token item says what it breaks")
check(c.get("/p/health").json()["intervalSeconds"] == 900, "schedule: every 15 minutes")

# test before save
old_tc = mod.test_candidate
mod.test_candidate = lambda key, value: {"status": "error", "summary": "GitHub refused the token (401): it's expired or revoked.", "dead": True}
r = c.post("/p/secret", json={"key": "GITHUB_TOKEN", "value": SECRET})
check(r.status_code == 400 and "Not saved" in r.json()["detail"] and SECRET not in r.text and not os.environ.get("GITHUB_TOKEN"), "a refused token is not saved")
mod.test_candidate = lambda key, value: {"status": "error", "summary": "Couldn't reach GitHub.", "unreachable": True}
r = c.post("/p/secret", json={"key": "GITHUB_TOKEN", "value": SECRET})
check(r.status_code == 409, "service unreachable: 409, the browser offers Save anyway")
r = c.post("/p/secret/test", json={"key": "GITHUB_TOKEN", "value": SECRET})
check(r.status_code == 200 and r.json()["tested"] and r.json()["unreachable"] and not os.environ.get("GITHUB_TOKEN"), "secret/test tests without saving")
mod.test_candidate = old_tc

# ---------------------------------------------------------------- auto-fix (Oct 30 2026: "fix it yourself")
clock = [NOW]
pushed, recorded = [], []
reg = health.Registry()
st = {"k": {"status": "error", "summary": "Key k is dead."}}
modes: dict[str, str] = {}
fixres = {"r": {"state": "done", "message": "rotated"}}
holds = [True]


def fixer() -> dict:
    out = dict(fixres["r"])
    if out.get("heal"):
        st["k"] = {"status": "ok", "summary": "fine"}
    return out


reg.register({"id": "k", "label": "Key k", "run": lambda: dict(st["k"]), "autoFix": {"label": "Rotate k", "run": fixer, "mitigated": lambda: holds[0]}}, "p2")
sf = Path(os.environ["AXF_SYSTEMS_CHECK_DIR"]) / "health-af.json"
mon = health.Monitor(reg, mod.SVC.core.item, lambda: sf, raise_alert=pushed.append, clock=lambda: clock[0], background=False,
                     mode_of=lambda cid: modes.get(cid, "auto"), recheck=lambda cid: mon.annotate(mon.run_ids([cid])), record=recorded.append)
k = lambda _=None: next(i for i in mon.annotate(mon.items()) if i["id"] == "k")  # noqa: E731 — the state now (fixes run after the pass)
fixres["r"] = {"state": "done", "message": "rotated", "heal": True}
mon.run(force=True)
check(k(mon.items())["status"] == "ok" and not pushed and len(mon.history()) == 1 and recorded[0]["state"] == "done", "red → auto-fix first → fixed: green, never pushed, in the history + change log")
st["k"] = {"status": "error", "summary": "Key k is dead."}
fixres["r"] = {"state": "failed", "message": "no spare key"}
clock[0] += 60
it = k(mon.run(force=True))
check(it["status"] == "error" and "Auto fix tried" in it["summary"] and len(pushed) == 1, "fix failed: red, says what was tried, pushed once")
clock[0] += 60
mon.run(force=True)
check(len(pushed) == 1 and len(mon.history()) == 2, "still red: not fixed again, not pushed again in the same episode")
st["k"] = {"status": "ok", "summary": "fine"}
clock[0] += 60
mon.run(force=True)
st["k"] = {"status": "error", "summary": "Key k is dead."}
fixres["r"] = {"state": "started", "message": "sent as a veto call", "waitS": 300, "jobId": "job-1"}
clock[0] += 60
it = k(mon.run(force=True))
check(it["status"] == "warn" and it.get("fixing") and "Auto fix is on it" in it["summary"] and len(pushed) == 1 and not recorded[-1:] == [None], "veto fix counting down: amber, not pushed")
check(it["autofix"]["jobId"] == "job-1", "the veto job id is on the item")
clock[0] += 400
it = k(mon.run(force=True))
check(it["status"] == "error" and len(pushed) == 2, "veto fix ran but still broken: red, pushed")
st["k"] = {"status": "ok", "summary": "fine"}
clock[0] += 60
mon.run(force=True)
st["k"] = {"status": "error", "summary": "Key k is dead."}
fixres["r"] = {"state": "done", "message": "routed around it", "mitigated": True}
clock[0] += 60
it = k(mon.run(force=True))
check(it["status"] == "warn" and it.get("workaround") and "Worked around" in it["summary"] and len(pushed) == 2, "worked around: amber while it holds")
holds[0] = False
clock[0] += 60
it = k(mon.run(force=True))
check(it["status"] == "error" and len(pushed) == 3, "workaround stops holding: red, pushed")
holds[0] = True
st["k"] = {"status": "ok", "summary": "fine"}
clock[0] += 60
mon.run(force=True)
modes["k"] = "off"
st["k"] = {"status": "error", "summary": "Key k is dead."}
n = len(mon.history())
clock[0] += 60
it = k(mon.run(force=True))
check(it["status"] == "error" and len(mon.history()) == n and it["autoFixMode"] == "off", "auto-fix off: red, nothing run")
modes["k"] = "ask"
fixres["r"] = {"state": "done", "message": "rotated", "heal": True}
mon.autofix_now("k", by="test")
check(k(mon.items())["status"] == "ok" and mon.history()[-1]["by"] == "test", "ask first: the Auto fix button runs it")
fixres["r"] = {"state": "done"}
reg.register({"id": "boom2", "label": "Boom", "run": lambda: {"status": "error", "summary": "x"}, "autoFix": lambda: 1 / 0}, "p2")
mon.run(force=True)
it = next(i for i in mon.annotate(mon.items()) if i["id"] == "boom2")
check(it["status"] == "error" and mon.history()[-1]["state"] == "failed", "a fix that throws is a failed attempt, red")
check(SECRET not in sf.read_text(), "no secret in the auto-fix state")

# veto calls for VPS fixes: never polled
held = 'held: true\n{"status": "held", "job_id": "0f9c1a2b-1111-2222-3333-444455556666", "runsAt": %d}' % int((NOW + 180) * 1000)
r = hc.veto_fix("df -h /", lambda tool, a: {"ok": held}, now=NOW)
check(r["state"] == "started" and 180 < r["waitS"] < 400 and r["jobId"].startswith("0f9c1a2b"), "veto call: started, re-checked after the countdown")
r = hc.veto_fix("df -h /", lambda tool, a: {"confirm": "abc"}, now=NOW)
check(r["state"] == "started" and r["link"].endswith("/approvals/abc"), "approval needed: started, with the one-tap link")
check(hc.veto_fix("x", lambda t, a: {"ok": "exit 0\nok"})["state"] == "done", "ran and passed: done")
check(hc.veto_fix("x", lambda t, a: {"ok": "boom\nexit 1"})["state"] == "failed", "ran and failed: failed")
check("autoFix" not in str(mod.REGISTRY.checks()["disk"]) or mod.REGISTRY.autofix("disk")["label"].startswith("Clear"), "disk carries its veto auto-fix")
check(mod.REGISTRY.autofix("builds-stuck") is not None and mod.REGISTRY.autofix("github-token") is not None, "stuck builds + dead GitHub token have auto-fixes")
check(mod.MONITOR._mode("builds-stuck") == "ask" and mod.MONITOR._mode("github-token") == "auto", "marking builds stalled closes entries (Brett's call): ask first by default; GitHub route: on")  # noqa: SLF001

# github@1: GitHub through axHub (fake hub)
from axf_server import github_hub, http as fhttp  # noqa: E402


class FakeHub:
    def __init__(self, mode: str = "ok") -> None:
        self.mode, self.calls = mode, []

    def __call__(self, rq):
        if self.mode == "down":
            raise fhttp.HttpError("refused")
        m = json.loads(rq.body)
        if m["method"] == "initialize":
            return fhttp.Response(200, {"content-type": "application/json", "mcp-session-id": "s"}, json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": {}}).encode(), rq.url)
        a = m["params"]["arguments"]
        self.calls.append(a["tool"])
        text = json.dumps({"login": "MossesX"}) if a["tool"] == "github.users/get-authenticated" else json.dumps({"workflow_runs": [{"name": "CI", "path": "ci.yml", "conclusion": "failure", "html_url": "https://github.com/x/y/actions/runs/1", "head_sha": "abcdef1"}]})
        return fhttp.Response(200, {"content-type": "application/json"}, json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": {"content": [{"type": "text", "text": text}]}}).encode(), rq.url)


g = mod.GITHUB
g.hub = github_hub.HubLink("https://hub.test", lambda: "HUB-xyz", transport=FakeHub())
g._status = None  # noqa: SLF001
check(c.put("/p/github", json={"route": "local"}).json()["route"] == "local", "route saved: local first")
r = c.get("/p/github?refresh=1").json()
check(r["ok"] and r["login"] == "MossesX" and "HUB-xyz" not in json.dumps(r), "GitHub through axHub works (fake hub), no token shown")
sw = mod.REGISTRY.autofix("github-token")["run"]()
check(sw["state"] == "done" and sw["mitigated"] and g.route() == "hub" and "axHub" in sw["message"], "dead console token: auto-fix switches GitHub to the hub route")
check(mod.REGISTRY.autofix("github-token")["mitigated"](), "worked around while the hub route works")
hubitem = mod.REGISTRY.checks()["github-hub"]["run"]()
check(hubitem["status"] == "ok" and "MossesX" in hubitem["summary"], "github-hub check: ok through the fake hub")
ci = probes.github_ci_main_via(g.client(token=lambda: ""), "MossesX/AmberX-AXF")
check(ci["status"] == "error" and "CI" in ci["summary"] and any("axHub" in d for d in ci["details"]), "CI on main read through axHub")
g.hub = github_hub.HubLink("https://hub.test", lambda: "HUB-xyz", transport=FakeHub("down"))
g._status = None  # noqa: SLF001
sw = mod.REGISTRY.autofix("github-token")["run"]()
check(sw["state"] == "failed" and "doesn't work either" in sw["message"], "hub down too: the auto-fix fails, the item stays red")
check(mod.REGISTRY.checks()["github-hub"]["run"]()["status"] == "error", "github-hub check: red (shown amber) when the hub route is down")
check(plugin_services.get("axf.github@1") is g, "axf.github@1 provided")
r = c.post("/p/health/autofix/nope")
check(r.status_code == 404, "auto-fix endpoint: unknown check 404")
h = c.get("/p/health").json()
check(any(f["id"] == "github-token" for f in h["autoFixes"]) and isinstance(h["history"], list), "health lists the auto-fixes and the history")

# group chat (crew-sections@1): the monitor's owner says a red item, green again and each auto-fix attempt
said: list[tuple] = []
plugin_services.provide("axf.crew-sections@1", type("Crew", (), {"say": lambda self, *a: said.append(a)})(), "fake-crew")
mod._record_fix({"state": "done", "title": "Disk", "check": "disk", "message": "freed 2 GB"})
mod._record_fix({"state": "failed", "title": "Disk", "check": "disk", "message": "no luck"})
mod._health_resolve(["system:disk"])
check([a[:2] for a in said] == [("health-monitor", "done"), ("health-monitor", "failed"), ("health-monitor", "done")] and said[0][3] == "disk", "systems check: auto-fix results and green-again go to the chat as the monitor's owner")
plugin_services.provide("axf.crew-sections@1", type("Broken", (), {"say": lambda self, *a: 1 / 0})(), "fake-crew")
mod._record_fix({"state": "done", "title": "Disk", "check": "disk", "message": "ok"})
check(True, "systems check: a broken chat never breaks the monitor")
plugin_services.withdraw("fake-crew")

# watchdogs (Dec 5 2026, "I didn't know the watchdog wasn't running."): fixture logs; stale → red, fresh → ok, missing → red
wh = sys.modules["axf_console_plugins.systems_check_test.watchdog_health"]
hl = sys.modules["axf_console_plugins.systems_check_test.health"]
WD_IDS = ["watchdog-l2-pass", "session-watchdog", "check-in-service", "recovery-watchdog"]
check(all(i in mod.REGISTRY.checks() and mod.REGISTRY.autofix(i) and mod.REGISTRY.checks()[i]["tick"] for i in WD_IDS), "watchdogs: four health@1 checks registered, each with an auto-fix, run on the minute tick")
check(not wh.applies() and not any(mod.REGISTRY.checks()[i]["when"]() for i in WD_IDS), "watchdogs: no pipeline here (no cron, no shared status folder) → no items at all")
now = time.time()
iso = lambda ago_s: time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(now - ago_s))  # noqa: E731
clk = lambda: now  # noqa: E731
(WD / "log").mkdir()
(WD / "cron").mkdir()
(WD / "es").mkdir()
(WD / "cron" / "axf-watchdog-l2").write_text("# layer 2\n* * * * * root node layer2.mjs run >> /var/log/axf-watchdog-l2.log 2>&1\n")
check(wh.applies() and mod.REGISTRY.checks()["watchdog-l2-pass"]["when"](), "watchdogs: the layer 2 cron is here → the checks apply")
L = lambda name, text: (WD / "log" / f"{name}.log").write_text(text)  # noqa: E731

# (1) layer 2
r = wh.check_l2(clk)
check(r["status"] == "error" and "cannot be read" in r["summary"], "layer 2: missing log → red (unreadable counts as stopped)")
L("axf-watchdog-l2", f"{iso(900)} 0 issue(s), 0 action(s)\n{iso(420)} 2 issue(s), 2 action(s)\n  Watchdog: step s1 stuck\nwatchdog layer 2: ENOSPC: no space left on device, write\n")
r = wh.check_l2(clk)
check(r["status"] == "error" and "has not logged a pass since" in r["summary"] and "7 min ago" in r["summary"], "layer 2: stale log (last pass 7 min ago, error lines after it) → red, says since when")
L("axf-watchdog-l2", f"{iso(900)} 0 issue(s), 0 action(s)\n{iso(40)} 0 issue(s), 0 action(s)\n")
check(wh.check_l2(clk)["status"] == "ok", "layer 2: fresh log → ok")

# (2) session watchdog + audits
r = wh.check_session(clk)
check(r["status"] == "error" and "cannot be read" in r["summary"], "session watchdog: missing watchdog-last.json and audits log → red")
(WD / "es" / "watchdog-last.json").write_text(json.dumps({"at": iso(300), "timerAt": iso(300)}))
L("axf-watchdog-audits", f"{iso(2000)} ran verify:ok model-gate:ok build-origin:ok\n{iso(200)} ran verify:ok model-gate:ok build-origin:ok\n")
check(wh.check_session(clk)["status"] == "ok", "session watchdog: fresh pass and fresh passing audit → ok")
L("axf-watchdog-audits", f"{iso(200)} ran verify:exit 1 model-gate:ok build-origin:ok\n")
r = wh.check_session(clk)
check(r["status"] == "error" and "last audit failed: verify:exit 1" in r["summary"], "session watchdog: the last audit failed (verify:exit 1) → red, names the audit")
L("axf-watchdog-audits", f"{iso(200)} ran verify:ok model-gate:ok build-origin:ok\nwatchdog audits: ENOSPC: no space left on device, write\n")
check(wh.check_session(clk)["status"] == "error", "session watchdog: an audit run that crashed after its last result → red")
L("axf-watchdog-audits", f"{iso(3600)} ran verify:ok model-gate:ok build-origin:ok\n")
r = wh.check_session(clk)
check(r["status"] == "error" and "audits have not run since" in r["summary"], "session watchdog: stale audits log (60 min) → red")
L("axf-watchdog-audits", f"{iso(200)} ran verify:ok model-gate:ok build-origin:ok\n")
(WD / "es" / "watchdog-last.json").write_text(json.dumps({"at": iso(3000)}))
r = wh.check_session(clk)
check(r["status"] == "error" and "20-minute session watchdog has not passed" in r["summary"], "session watchdog: no pass in 50 minutes → red")
(WD / "es" / "watchdog-last.json").write_text(json.dumps({"at": iso(60)}))

# (3) the check-in: systemctl (a fake one), then the snapshot
r = wh.check_checkin(clk)
check(r["status"] == "error" and "cannot be read" in r["summary"], "check-in: no systemd and no snapshot → red")
fake_sc = WD / "systemctl"
def fake_systemctl(active, result, started):
    fake_sc.write_text(f"#!/bin/sh\nprintf 'LoadState=loaded\\nActiveState={active}\\nResult={result}\\nExecMainStartTimestamp={started}\\n'\n")
    fake_sc.chmod(0o755)
sd = lambda ago_s: time.strftime("%a %Y-%m-%d %H:%M:%S UTC", time.gmtime(now - ago_s))  # noqa: E731
os.environ["AXF_SYSCHECK_SYSTEMCTL"] = str(fake_sc)
fake_systemctl("failed", "exit-code", sd(600))
r = wh.check_checkin(clk)
check(r["status"] == "error" and "claude-loop.service is failed" in r["summary"], "check-in: claude-loop.service failed → red")
fake_systemctl("inactive", "success", sd(3600))
r = wh.check_checkin(clk)
check(r["status"] == "error" and "has not run since" in r["summary"], "check-in: last run 60 min ago → red")
fake_systemctl("inactive", "success", sd(600))
check(wh.check_checkin(clk)["status"] == "ok", "check-in: ran 10 min ago and succeeded → ok")
os.environ["AXF_SYSCHECK_SYSTEMCTL"] = "off"

# the container's view: no host log or unit, only the host's pipeline-status snapshot (fresh or stale)
(WD / "status").mkdir()
def snap(gen_ago, services):
    (WD / "status" / "snapshot.json").write_text(json.dumps({"$axf": "pipeline-snapshot@1", "generatedAt": iso(gen_ago), "services": services}))
svc_l2 = lambda last: {"id": "watchdog-l2", "state": "on", "lastRun": {"at": iso(last)}, "log": {"source": "/var/log/axf-watchdog-l2.log", "lines": [f"{iso(last)} 0 issue(s), 0 action(s)"]}}  # noqa: E731
svc_in = lambda st, last: {"id": "check-in", "state": st, "lastRun": {"at": iso(last), "result": "failed" if st == "failed" else "ok"}}  # noqa: E731
(WD / "log" / "axf-watchdog-l2.log").unlink()
snap(60, [svc_l2(30), svc_in("on", 300)])
check(wh.check_l2(clk)["status"] == "ok" and wh.check_checkin(clk)["status"] == "ok", "snapshot: fresh snapshot, fresh pass and check-in → ok")
snap(60, [svc_l2(900), svc_in("failed", 300)])
check(wh.check_l2(clk)["status"] == "error" and wh.check_checkin(clk)["status"] == "error", "snapshot: stale pass, failed check-in → red")
snap(3600, [svc_l2(30), svc_in("on", 300)])
r = wh.check_l2(clk)
check(r["status"] == "error" and "snapshot is" in r["summary"], "snapshot: the snapshot itself is an hour old → red (its writer stopped too)")
L("axf-watchdog-l2", f"{iso(40)} 0 issue(s), 0 action(s)\n")

# (4) the recovery watchdog: skipped without its cron, red when the cron is there and the log is stale or missing
rw = mod.REGISTRY.checks()["recovery-watchdog"]
check(not rw["when"](), "recovery watchdog: cron absent → no item (skipped)")
(WD / "cron" / "axf-build-watchdog").write_text("* * * * * root node watchdog.mjs cron >> /var/log/axf-build-watchdog.log 2>&1\n")
check(rw["when"](), "recovery watchdog: cron installed → checked")
r = wh.check_recovery(clk)
check(r["status"] == "error" and "cannot be read" in r["summary"], "recovery watchdog: missing log → red")
L("axf-build-watchdog", f"watchdog pass {iso(5 * 86400)} · 1 watch(es) ran · 0 caught\n  ✓ sessions: 0 caught of 0 watched\n  – rows: this watch is off\n")
r = wh.check_recovery(clk)
check(r["status"] == "error" and "has not logged a pass since" in r["summary"] and "5 days" in r["summary"], "recovery watchdog: stale log (no pass for 5 days) → red")
L("axf-build-watchdog", f"watchdog pass {iso(50)} · 1 watch(es) ran · 0 caught\n  ✓ sessions: 0 caught of 0 watched\n")
check(wh.check_recovery(clk)["status"] == "ok", "recovery watchdog: fresh log → ok")
check([wh.cron_period_s(x) for x in ("* * * * *", "*/10 * * * *", "17,47 * * * *", "17 3 * * *")] == [60, 600, 1800, 86400], "recovery watchdog: its period comes from the cron line")

# pushed once on first failure, through the alert hub (system:<id>, the notify types this plugin declares)
nt = json.loads((HERE / "notify.json").read_text())
prefixes = {t["match"]["keyPrefix"] for t in nt["types"] if t.get("match", {}).get("source") == "system"}
check(all(f"system:{i}" in prefixes for i in WD_IDS) and all(t["id"].startswith("systems-check.") for t in nt["types"]), "notify.json declares an alert type for each watchdog check")
pushed: list[dict] = []
vps: list[str] = []
reg2 = hl.Registry()
reg2.vps_run = lambda command: (vps.append(command), {"state": "started", "message": "sent as a veto call"})[1]
mon = hl.Monitor(reg2, lambda cid, svc, title, st, summary, **k: {"id": cid, "service": svc, "title": title, "status": st, "summary": summary, **k},
                 lambda: WD / "health-state.json", raise_alert=pushed.append, clock=clk, mode_of=lambda cid: "off", background=False)
reg2.register({"id": "slow-one", "label": "not a tick check", "run": lambda: {"status": "error", "summary": "x"}}, "t")
wh.register(reg2, clock=clk)
(WD / "log" / "axf-watchdog-l2.log").write_text(f"{iso(900)} 0 issue(s), 0 action(s)\n")
snap(60, [svc_in("on", 300)])  # everything else green
mon.run_ticks()
check([a["key"] for a in pushed] == ["system:watchdog-l2-pass"] and pushed[0]["severity"] == "error" and "has not logged a pass" in pushed[0]["body"], "monitor tick: a stopped layer 2 is pushed to the phone on first failure")
check("slow-one" not in [i["id"] for i in mon.items()], "monitor tick: only the tick checks run between the 15-minute passes")
mon._results.clear()  # noqa: SLF001
mon.run_ticks()
check(len(pushed) == 1, "monitor tick: still red on the next pass → not pushed again")
r = reg2.autofix("check-in-service")["run"]()
check(r["state"] == "started" and "systemctl reset-failed claude-loop.service" in vps[-1] and "systemctl start --no-block claude-loop.service" in vps[-1], "check-in auto-fix: reset-failed + start, as a veto call")
reg2.autofix("watchdog-l2-pass")["run"]()
check("/etc/cron.d/axf-watchdog-l2" in vps[-1] and "sh -c" in vps[-1], "layer 2 auto-fix: runs one pass, exactly as its cron line says")

root = os.environ["AXF_SYSTEMS_CHECK_DIR"]
check(all((p.stat().st_mode & 0o077) == 0 for p in Path(root).rglob("*") if p.is_file()), "data files private")
print(f"all {ok} checks passed")
