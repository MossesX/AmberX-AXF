#!/usr/bin/env python3
"""Self-test for the Terminal plugin (real PTYs; a fake axf.containers@1 TTY; a fake claude CLI).

    python3 apps/console-web/plugins/terminal/test.py

Checks the console shell over the WebSocket (input, output, resize), secrets kept out of the environment, re-attach
with the byte offset (no duplicates; reset when it scrolled out), Mosh mode keeping a detached session while a normal
one closes after its grace, container shells through Container access (protected ones need a confirm), the VPS tab's
guards and key, the Claude Code tab, settings validation, the session log and the idle timeout.
"""
from __future__ import annotations

import importlib.util
import json
import os
import socket
import stat
import sys
import tempfile
import threading
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
os.environ["AXF_TERMINAL_DIR"] = tempfile.mkdtemp(prefix="axf-term-test-")
os.environ["SUPER_SECRET_TOKEN"] = "leak-me-not"
os.environ["ANTHROPIC_API_KEY"] = "sk-ant-should-not-leak"
os.environ["AXF_TOKEN"] = "console-token-should-not-leak"
os.environ["HARMLESS_SETTING"] = "visible"
sys.path.insert(0, str(HERE.parent.parent / "server"))
import console_context as cx  # noqa: E402
import plugin_services  # noqa: E402

cx.set_context(ROOT=REPO, current_token=lambda: "t" * 32)
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.terminal_test", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)
sessions = sys.modules["axf_console_plugins.terminal_test.sessions"]

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
c = TestClient(app)
ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


def read_until(ws, needle: bytes, limit: float = 8.0) -> bytes:
    got = b""
    end = time.time() + limit
    while needle not in got and time.time() < end:
        m = ws.receive()
        if m.get("bytes"):
            got += m["bytes"]
        elif m.get("text") and '"exit"' in m["text"]:
            break
    return got


print("terminal self-test")
st = c.get("/p/status").json()
check(st["containers"] is False and "settings" in st, "status answers")
s = c.post("/p/sessions", json={"kind": "console", "cols": 90, "rows": 25}).json()
check(s["kind"] == "console" and s["title"] == "Console" and s["cwd"] == str(REPO), "console shell opens at the repo")
with c.websocket_connect(f"/p/sessions/{s['id']}/ws?have=0") as ws:
    hello = json.loads(ws.receive_text())
    check(hello["type"] == "hello" and hello["info"]["id"] == s["id"], "hello on attach")
    ws.send_text("\x00resize:120,40")
    ws.send_bytes(b"stty size; echo out-$((40+2)); echo COUNT=$(env | grep -c -E 'leak-me-not|sk-ant-should|console-token-should'); echo HARMLESS=$HARMLESS_SETTING\n")
    out = read_until(ws, b"HARMLESS=visible")
    check(b"40 120" in out, "resize reaches the PTY")
    check(b"out-42" in out, "input runs and output streams")
    check(b"COUNT=0" in out, "no token, key or secret in the shell environment")
    check(b"HARMLESS=visible" in out, "ordinary environment kept")
sess = sessions.MANAGER.get(s["id"])
off = sess.offset
with c.websocket_connect(f"/p/sessions/{s['id']}/ws?have={off}") as ws:
    hello = json.loads(ws.receive_text())
    check(not hello["reset"] and hello["offset"] == off, "re-attach from the last byte seen: nothing replayed twice")
    ws.send_bytes(b"echo again\n")
    check(b"again" in read_until(ws, b"again"), "re-attached session still works")
with c.websocket_connect(f"/p/sessions/{s['id']}/ws?have=999999999") as ws:
    hello = json.loads(ws.receive_text())
    check(hello["reset"] and hello["offset"] == sess.offset - len(sess.buf), "unknown offset → reset + full replay")
    first = ws.receive()
    check(first.get("bytes") and b"out-42" in first["bytes"], "replay carries earlier output")

# grace vs Mosh mode
sessions.GRACE_SECONDS = 1
m = c.post("/p/sessions", json={"kind": "console", "mosh": True}).json()
n = c.post("/p/sessions", json={"kind": "console"}).json()
time.sleep(7)
ids = {x["id"] for x in c.get("/p/sessions").json()["items"]}
check(m["id"] in ids, "Mosh mode keeps a detached session")
check(n["id"] not in ids, "a normal session closes after its grace when nobody is attached")
c.delete(f"/p/sessions/{m['id']}")

# idle timeout
i = c.post("/p/sessions", json={"kind": "console", "mosh": True}).json()
time.sleep(1.5)
sessions.MANAGER.get(i["id"]).last_input = time.time() - 61 * 60  # output (the prompt) doesn't count, only typing
time.sleep(6)
check(i["id"] not in {x["id"] for x in c.get("/p/sessions").json()["items"]}, "idle sessions close after 60 min without typing, even while printing")
sessions.MAX_SESSIONS, _was = len(sessions.MANAGER.sessions), sessions.MAX_SESSIONS
check(c.post("/p/sessions", json={"kind": "console"}).status_code in (400, 409, 429), "session cap enforced")
sessions.MAX_SESSIONS = _was

# containers through axf.containers@1
check(c.post("/p/sessions", json={"kind": "container", "container": "web"}).status_code == 403, "no Container access → console shell only")


class FakeTty:
    def __init__(self):
        self.a, self.b = socket.socketpair()
        self.closed = False
        self.size = None
        threading.Thread(target=self._echo, daemon=True).start()

    def _echo(self):  # a tiny "container shell": echoes what it gets, upper-cased
        while True:
            try:
                d = self.b.recv(4096)
            except OSError:
                return
            if not d:
                return
            self.b.sendall(d.upper())

    def read(self):
        try:
            return self.a.recv(65536)
        except OSError:
            return b""

    def write(self, d):
        self.a.sendall(d)

    def resize(self, cols, rows):
        self.size = (cols, rows)

    def close(self):
        self.closed = True
        self.a.close()
        self.b.close()


class FakeContainers:
    opened: list = []

    def list(self):
        return [{"name": "web", "image": "node", "state": "running", "reachable": True, "protected": None},
                {"name": "coolify", "image": "coolify", "state": "running", "reachable": False, "protected": {"label": "Coolify"}}]

    def tty(self, name, actor=None, cwd="", user="", allow_protected=False, cols=100, rows=30, command=None, env=None):
        if name == "coolify" and not allow_protected:
            raise PermissionError("protected")
        self.opened.append({"name": name, "cwd": cwd, "actor": actor, "allow": allow_protected})
        return FakeTty(), {"name": name}


fc = FakeContainers()
plugin_services.provide("axf.containers@1", fc, "fake-container-access")
check([t["name"] for t in c.get("/p/targets").json()["items"]] == ["web", "coolify"], "container targets listed")
cs = c.post("/p/sessions", json={"kind": "container", "container": "web", "cwd": "/app/src"}).json()
check(cs["title"] == "web" and fc.opened[-1] == {"name": "web", "cwd": "/app/src", "actor": {"kind": "user", "id": "console", "name": "Brett (terminal)"}, "allow": False},
      "container shell opens in the right-clicked folder, as you")
with c.websocket_connect(f"/p/sessions/{cs['id']}/ws") as ws:
    json.loads(ws.receive_text())
    ws.send_bytes(b"hello\n")
    check(b"HELLO" in read_until(ws, b"HELLO"), "container TTY streams both ways")
r = c.post("/p/sessions", json={"kind": "container", "container": "coolify"})
check(r.status_code == 403 and "confirm" in r.json()["detail"], "protected container needs a confirm")
pc = c.post("/p/sessions", json={"kind": "container", "container": "coolify", "confirmProtected": True}).json()
check(pc["protected"] and pc["badge"] == "PROTECTED" and fc.opened[-1]["allow"], "…and opens with the badge after it")
check(c.post("/p/sessions", json={"kind": "container", "container": "nope"}).status_code == 404, "unknown container is 404")
plugin_services.withdraw("fake-container-access")

# Windows-style terminal (Oct 28 2026): connections, Claude Code profiles + arguments, look settings
S0 = mod.sessions
check(S0.claude_args({"model": "claude-opus-5-5", "permissionMode": "plan", "flags": ["--verbose"], "prompt": "hi there"})
      == ["--model", "claude-opus-5-5", "--permission-mode", "plan", "--verbose", "hi there"], "profile options become claude arguments")
for bad in ({"model": "x; rm -rf /"}, {"permissionMode": "yolo"}, {"flags": ["; rm"]}, {"flags": ["notaflag"]}):
    try:
        S0.claude_args(bad); check(False, f"claude args refuse {bad}")
    except ValueError:
        check(True, f"claude args refuse {json.dumps(bad)[:40]}")
conns = c.get("/p/connections").json()["items"]
ids = [x["id"] for x in conns]
check(ids[:3] == ["console", "vps", "axhub"] and all({"ready", "claude", "why", "label"} <= set(x) for x in conns), "connections: console, VPS host, axHub (+ containers), each with ready/why")
check(next(x for x in conns if x["id"] == "axhub")["shell"] is False, "axHub is Claude Code only (no shell)")
check(c.post("/p/sessions", json={"kind": "claude", "via": "moon"}).status_code == 400, "claude via must be console, vps, container or axhub")
check(c.post("/p/sessions", json={"kind": "claude", "via": "vps"}).status_code == 400, "Claude Code on the VPS needs the VPS host set up")
good = c.put("/p/settings", json={"scheme": "campbell", "cursorStyle": "block", "lineHeight": 1.3, "scrollback": 20000, "fontFamily": "'Cascadia Mono', Consolas",
                                  "claudeProfiles": [{"id": "review", "name": "Review", "model": "claude-opus-5-5", "permissionMode": "plan", "flags": ["--verbose"], "connection": "vps", "color": "info"}],
                                  "defaultClaudeProfile": "review"})
st = c.get("/p/settings").json()
check(good.status_code == 200 and st["scheme"] == "campbell" and st["claudeProfiles"][0]["connection"] == "vps" and st["defaultClaudeProfile"] == "review", "look settings + Claude Code profiles save")
for bad in ({"scheme": "matrix"}, {"cursorStyle": "laser"}, {"fontFamily": "x;}{"}, {"claudeProfiles": []}, {"claudeProfiles": [{"id": "Bad Id"}]},
            {"claudeProfiles": [{"id": "a", "connection": "ftp"}]}, {"claudeProfiles": [{"id": "a", "flags": ["rm -rf"]}]}, {"claudeProfiles": [{"id": "a"}, {"id": "a"}]}):
    check(c.put("/p/settings", json=bad).status_code == 400, f"settings refuse {json.dumps(bad)[:50]}")
c.put("/p/settings", json={"claudeProfiles": [{"id": "default", "name": "Default"}], "defaultClaudeProfile": "gone"})
check(c.get("/p/settings").json()["defaultClaudeProfile"] == "default", "a default profile that's gone falls back to the first")

# VPS tab
check(c.post("/p/sessions", json={"kind": "vps"}).status_code == 400, "VPS tab needs a host and a key first")
for bad in ({"vps": {"host": "-oProxyCommand=evil"}}, {"vps": {"host": "a b"}}, {"vps": {"host": "h", "user": "root;id"}}, {"user": "root; rm"}, {"claudeToken": "sk-ant-api03-nope"}):
    check(c.put("/p/settings", json=bad).status_code == 400, f"settings refuse {json.dumps(bad)[:40]}")
import shutil  # noqa: E402
if not shutil.which("ssh-keygen"):
    print("  · ssh-keygen not installed here: VPS key checks skipped")
    print(f"all {ok} checks passed")
    sys.exit(0)
k = c.post("/p/ssh/keygen", json={}).json()
check(k["publicKey"].startswith("ssh-ed25519 ") and k["publicKey"].endswith("axf-console-terminal"), "dedicated ed25519 key made")
key = Path(os.environ["AXF_TERMINAL_DIR"]) / "ssh" / "id_ed25519"
check(stat.S_IMODE(key.stat().st_mode) == 0o600 and "PRIVATE" not in json.dumps(c.get("/p/settings").json()), "private key stays on the server (0600)")
check(c.post("/p/ssh/keygen", json={}).json()["publicKey"] == k["publicKey"], "keygen keeps the key unless asked to replace it")
c.put("/p/settings", json={"vps": {"host": "127.0.0.1", "port": 1, "user": "root"}})
v = c.post("/p/sessions", json={"kind": "vps", "cwd": "/root"}).json()
check(v["badge"] == "HOST ROOT" and v["target"] == "127.0.0.1", "VPS tab opens over ssh with the HOST ROOT badge")
c.delete(f"/p/sessions/{v['id']}")

# headless Claude Code sessions (Oct 26 2026): tmux axf-… on the VPS, listed by one ssh tmux ls, attached in a VPS tab
S = mod.sessions
# any plain tmux name attaches since the sessions nav (Brett's own sessions); anything that isn't one is refused
for bad in ("axf-x;rm -rf /", "-oProxyCommand=x", "a b", "../x", "axf-" + "a" * 70):
    check(c.post("/p/sessions", json={"kind": "vps", "attach": bad}).status_code == 400, f"attach refuses {bad[:20]!r}")
a = c.post("/p/sessions", json={"kind": "vps", "attach": "axf-fix-host-mosh"}).json()
check(a["title"] == "Claude: fix-host-mosh" and a["badge"] == "HOST ROOT", "attach opens a VPS tab titled after the session")
c.delete(f"/p/sessions/{a['id']}")
seen_argv = []
class R:
    def __init__(self, out, code=0): self.stdout, self.stderr, self.returncode = out, "boom" if code else "", code
def fake_run(argv, **kw):
    seen_argv.append(argv)
    return R("axf-fix-host-mosh\t1761480000\t0\theadless\tVinnie\tclaude-opus-5-5\t/root/axf-builds/x\nmy-own-session\t1761480001\t0\t\t\t\t\n"
             "axf-pr-feature-x\t1761480002\t1\t\t\t\t\naxt-vps-k3j9\t1761480003\t0\ttab\t\t\t\n")
S.RUNNER = fake_run
S._headless_cache.update(at=0.0, value=None)
h = c.get("/p/headless").json()
check(h["on"] and h["ready"] and [x["name"] for x in h["items"]] == ["axf-fix-host-mosh", "axf-pr-feature-x"], "only axf-… tmux sessions are listed")
check(h["items"][0]["createdAt"] == 1761480000000, "created time in ms")
check(h["items"][0]["agent"] == "Vinnie" and h["items"][0]["model"] == "claude-opus-5-5", "the launcher's agent + model tags come with each session")
check(h["items"][1]["agent"] == "pr-feature-x" and h["items"][1]["attached"] == 1, "untagged (older launcher): the agent is the build name")
check("-T" in seen_argv[0] and "BatchMode=yes" in seen_argv[0] and seen_argv[0][-1].startswith("tmux ls"), "one non-interactive ssh runs tmux ls")
c.get("/p/headless")
check(len(seen_argv) == 1, "cached: a second ask within 8 s doesn't ssh again")
S._headless_cache.update(at=0.0, value=None)
S.RUNNER = lambda argv, **kw: R("", 255)
h = c.get("/p/headless").json()
check(h["ready"] is False and h["items"] == [] and h["why"], "ssh failure: not ready, says why, nothing breaks")
c.put("/p/settings", json={"showHeadless": False})
check(c.get("/p/headless").json()["on"] is False and c.get("/p/settings").json()["showHeadless"] is False, "switched off in Settings: nothing opens")
c.put("/p/settings", json={"showHeadless": True})
# 'When a new session starts' (terminal-no-focus, Nov 4 2026): quiet by default, REST/MCP/CLI route, validated
check(c.get("/p/new-session").json()["newSession"] == "quiet" and c.get("/p/headless").json()["newSession"] == "quiet", "new sessions: quiet by default, and the headless answer carries it")
check(c.put("/p/new-session", json={"newSession": "front"}).json()["newSession"] == "front" and c.get("/p/settings").json()["newSession"] == "front", "new-session PUT saves the setting")
check(c.put("/p/new-session", json={"newSession": "loud"}).status_code == 400 and c.get("/p/new-session").json()["newSession"] == "front", "an unknown mode is refused, the old one stays")
c.put("/p/settings", json={"newSession": "quiet"})

# systems check item "Terminal reaches the VPS host" (Nov 3 2026, build terminal-vps-host)
H = sys.modules["axf_console_plugins.terminal_test.health"]
S.RUNNER = fake_run
check(H.probe()["status"] == "ok" and "2 headless sessions" in H.probe()["summary"], "health: ok with the number of headless sessions")
S.RUNNER = lambda argv, **kw: R("", 255)
check(H.probe()["status"] == "error" and "can't reach" in H.probe()["summary"], "health: red when ssh fails, says why")
routes = Path(tempfile.mkdtemp()) / "route"
routes.write_text("Iface\tDestination\tGateway\tFlags\neth0\t00000000\t010110AC\t0003\neth0\t000110AC\t00000000\t0001\n")
os.environ.pop("AXF_VPS_HOST", None)
check(mod.store.default_host(str(routes), in_docker=True) == "172.16.1.1" and mod.store.default_host(str(routes), in_docker=False) == "",
      "default host: the Docker gateway inside a container, nothing outside")
c.put("/p/settings", json={"vps": {"host": ""}})
check(H.probe()["status"] == "error" and "(no host)" in H.probe()["summary"] and "isn't set up" in H.probe()["summary"], "health: red when the host is missing")
os.environ["AXF_VPS_HOST"] = "10.0.0.9"
sent = []
fx = H.autofix(lambda cmd: sent.append(cmd) or {"state": "started", "message": "veto call sent"})
check(fx["state"] == "started" and c.get("/p/settings").json()["vps"]["host"] == "10.0.0.9", "auto fix fills in the host, then sends the key as a veto call")
check(len(sent) == 1 and k["publicKey"] in sent[0] and 'from="172.16.0.0/12"' in sent[0] and "grep -qF" in sent[0] and "PRIVATE" not in sent[0],
      "the veto call adds only the public key, once, from Docker networks")
check(H.autofix(None)["state"] == "failed", "no VPS route: auto fix says what to do")
S.RUNNER = fake_run
check(H.autofix(lambda cmd: sent.append(cmd))["state"] == "done" and len(sent) == 1, "auto fix: nothing sent when the host already lets the key in")
os.environ.pop("AXF_VPS_HOST", None)
class FakeHealth:
    def __init__(self): self.specs = []
    def register(self, spec, owner=""): self.specs.append((spec, owner))
fh = FakeHealth()
plugin_services.provide("axf.health@1", fh, "fake-systems-check")
H._done = False
check(H.ensure() and fh.specs[0][0]["id"] == "terminal-vps-host" and callable(fh.specs[0][0]["autoFix"]["run"]) and fh.specs[0][1] == "console-terminal",
      "registers its check with an Auto fix on axf.health@1")
plugin_services.withdraw("fake-systems-check")
c.put("/p/settings", json={"vps": {"host": "127.0.0.1", "port": 1, "user": "root"}})
S._headless_cache.update(at=0.0, value=None)
S.RUNNER = __import__("subprocess").run

# Claude Code tab with a fake CLI
fake = Path(tempfile.mkdtemp()) / "claude"
fake.write_text("#!/bin/sh\necho CLAUDE-TAB token=${CLAUDE_CODE_OAUTH_TOKEN:+set} key=${ANTHROPIC_API_KEY:-none} pwd=$(pwd)\nsleep 2\n")
fake.chmod(0o755)
os.environ["CLAUDE_BIN"] = str(fake)
check(c.put("/p/settings", json={"claudeToken": "sk-ant-oat01-" + "x" * 30}).json()["claudeToken"] is True, "Claude Code token saved (write-only)")
check("sk-ant-oat01" not in c.get("/p/settings").text, "…and never returned")
cl = c.post("/p/sessions", json={"kind": "claude", "cwd": str(REPO / "framework")}).json()
with c.websocket_connect(f"/p/sessions/{cl['id']}/ws") as ws:
    json.loads(ws.receive_text())
    out = read_until(ws, b"pwd=")
    out += read_until(ws, b"\n", 2)
check(b"CLAUDE-TAB token=set key=none" in out and str(REPO / "framework").encode() in out, "Claude Code tab gets only its own token, in the chosen folder")

# Persistent tabs (headless-tabs): a console tab inside tmux survives its link closing and replays its scrollback
import secrets as _sec, shutil as _sh, subprocess as _sp
if _sh.which("tmux"):
    name = f"axt-test-{_sec.token_hex(3)}"
    t1 = c.post("/p/sessions", json={"kind": "console", "tmux": name, "cols": 80, "rows": 24}).json()
    check(t1["tmux"] == name and t1["where"] == "console" and "tmux attach -t " + name in t1["attachCmd"]["mosh"], "a console tab runs in its tmux session, with the Moshi attach command")
    with c.websocket_connect(f"/p/sessions/{t1['id']}/ws") as ws:
        json.loads(ws.receive_text())
        time.sleep(0.6)
        ws.send_text("echo PERSIST-$((40+2)); seq 1000 1080\r")
        read_until(ws, b"1080", 6)
    c.delete(f"/p/sessions/{t1['id']}")
    time.sleep(0.4)
    check(_sp.run(["tmux", "has-session", "-t", "=" + name]).returncode == 0, "closing the tab detaches: the tmux session lives on")
    opt = lambda k: _sp.run(["tmux", "show-options", "-t", f"={name}:", "-v", k], capture_output=True, text=True).stdout.strip()
    check(opt("@axf_kind") == "tab" and opt("status") == "off" and opt("history-limit") == "50000", "the tab's tmux session is tagged, quiet and keeps 50000 lines")
    check(any(x["name"] == name and x["kind"] == "tab" for x in c.get("/p/tmux").json()["console"]), "GET tmux lists the detached tab session")
    t2 = c.post("/p/sessions", json={"kind": "console", "tmux": name, "cols": 80, "rows": 24}).json()
    with c.websocket_connect(f"/p/sessions/{t2['id']}/ws") as ws:
        json.loads(ws.receive_text())
        replay = read_until(ws, b"PERSIST-42", 6)
    check(b"PERSIST-42" in replay, "re-opening the tab replays its scrollback, even what scrolled off the screen (nothing lost)")
    check(c.post(f"/p/sessions/{t2['id']}/kill").json()["tmux"] == name, "Kill session answers with the tmux name")
    time.sleep(0.3)
    check(_sp.run(["tmux", "has-session", "-t", "=" + name], capture_output=True).returncode != 0, "…and the tmux session is gone")
for bad in ("bash", "axf-x", "axt-;id", "axt-" + "a" * 70):
    check(c.post("/p/sessions", json={"kind": "console", "tmux": bad}).status_code == 400, f"tmux name refuses {bad[:16]!r}")
check(c.post("/p/tmux/kill", json={"name": "axt-x", "where": "mars"}).status_code == 400, "kill needs vps or console")
sc = S.tmux_script("axt-a", "exec bash -l", "/srv", 90, 30, env_keys=["CLAUDE_CODE_OAUTH_TOKEN"])
check("capture-pane -p -e -J -S -3000" in sc and "exec tmux attach -t =axt-a" in sc and "-c /srv" in sc, "tmux script: replay, create in the folder, attach")
check("env -u CLAUDE_CODE_OAUTH_TOKEN" in sc and '-e CLAUDE_CODE_OAUTH_TOKEN="$CLAUDE_CODE_OAUTH_TOKEN"' in sc and "sk-ant" not in sc, "the token reaches the session from the environment, never the command line or tmux's global env")
check(S.parse_ls("axt-a\t5\t0\ttab\t\t\t\nnope\t1\n") == [{"name": "axt-a", "createdAt": 5000, "attached": 0, "kind": "tab", "agent": "", "model": "", "cwd": "", "login": ""}], "parse_ls keeps only terminal sessions")
check(S.parse_ls("axf-b\t5\t0\theadless\tPaulie\topus\t/w\taccount-2 (a@b.c)\n")[0]["login"] == "account-2 (a@b.c)", "parse_ls: the run's own Claude login (@axf_login)")
# live meters + context chain over one ssh call (fake runner)
c.put("/p/settings", json={"vps": {"host": "vps.example", "port": 22, "user": "root"}})
calls = []
def fake_meter(argv, **kw):
    calls.append(argv[-1])
    if "@axf_meter" in argv[-1]:
        return R('axf-a\t{"$axf":"headless-meter@1","costUsd":1.25,"status":"working","model":"claude-opus-5-5"}\nbad\tnot json\n')
    return R('{"$axf":"context-chain@1","session":"axf-a","version":2,"items":[{"i":0,"rel":"CLAUDE.md","rules":[]}]}')
S.RUNNER = fake_meter
S._meter_cache.update(at=0.0, value=None)
m = c.get("/p/headless/meters?names=axf-a,axf-b,evil;rm").json()
check(m["items"]["axf-a"]["costUsd"] == 1.25 and "axf-b" not in m["items"] and "evil" not in calls[-1], "meters: one ssh call, bad names dropped, bad lines skipped")
c.get("/p/headless/meters?names=axf-a,axf-b")
check(len(calls) == 1, "meters cached 2 s")
ch = c.get("/p/headless/axf-a/chain").json()
check(ch["version"] == 2 and ch["items"][0]["rel"] == "CLAUDE.md", "context chain read from the session's chain file")
check(c.get("/p/headless/axt-a/chain").status_code == 400, "chain only for headless sessions")
check(ch["tree"][0]["rel"] == "CLAUDE.md" and ch["tree"][0]["children"] == [], "chain read returns the nested tree too")
# the tree: parentI first, then parent rel, then (older files) depth; the rest are roots
_items = [
    {"i": 0, "rel": "CLAUDE.md", "depth": 0, "parent": "", "rules": []},
    {"i": 1, "rel": "_claude/rules/RULES.md", "depth": 1, "parent": "CLAUDE.md", "parentI": 0, "reason": "import", "rules": []},
    {"i": 2, "rel": "_claude/shared/rules/RULES.md", "depth": 2, "parent": "_claude/rules/RULES.md", "rules": []},
    {"i": 3, "rel": "old.md", "depth": 1, "parent": "", "rules": []},
    {"i": 4, "rel": "_claude/THREADS.md", "depth": 1, "parent": "CLAUDE.md", "parentI": 0, "reason": "session-start rule", "rules": []},
    {"i": 5, "rel": "x.ts", "depth": 0, "parent": "", "parentI": -1, "reason": "read", "rules": []},
]
_t = sessions.chain_tree(_items)
check([n["rel"] for n in _t] == ["CLAUDE.md", "x.ts"], "tree roots: the session-start file and an unreferenced read")
check([n["rel"] for n in _t[0]["children"]] == ["_claude/rules/RULES.md", "old.md", "_claude/THREADS.md"], "children in load order under the file that pulled them in")
check(_t[0]["children"][0]["children"][0]["rel"] == "_claude/shared/rules/RULES.md", "nested import two levels down")
ac = S.attach_commands("axf-a", "vps")
check(ac["mosh"] == "mosh root@vps.example -- tmux attach -t axf-a" and ac["ssh"] == "ssh -t root@vps.example tmux attach -t axf-a", "Moshi + ssh attach commands")
S.RUNNER = __import__("subprocess").run

# limits + log
check(c.post("/p/sessions", json={"kind": "nope"}).status_code == 400, "unknown kind refused")
check(c.post("/p/sessions", json={"kind": "console", "cwd": "relative/path"}).status_code == 400, "cwd must be absolute")
log = c.get("/p/log").json()["items"]
check(any(e["op"] == "open" and e["kind"] == "container" and e["protected"] for e in log) and any(e["op"] == "close" and e["reason"] == "idle" for e in log),
      "session log: who, where, when, why it closed")
check(all("leak" not in json.dumps(e) for e in log), "the log never holds typed input")
c.post("/p/sessions", json={"kind": "console"})  # one open for sure: earlier ones may have closed on their own by now
before = len(c.get("/p/sessions").json()["items"])
cx.set_context(current_token=lambda: "u" * 32)
for _ in range(30):  # the reaper looks every 5 s; a busy machine can be a tick late
    time.sleep(0.5)
    if not c.get("/p/sessions").json()["items"]:
        break
check(before > 0 and not c.get("/p/sessions").json()["items"], "a console token reset closes every terminal")
# Approved VPS commands open here once they've run (axf.hub-runs@1 from the agent manager)
r = c.get("/p/hub-runs").json()
check(r["available"] is False and r["items"] == [], "no agent manager: no runs, nothing breaks")
class FakeRuns:
    def runs(self, since=0):
        return [x for x in [{"id": "r1", "at": 1000, "tool": "vps.run", "command": "uptime", "output": "$ uptime\nexit 0 · 3 ms\nup 3 days", "exit": 0, "reason": "", "agent": "Mosses"},
                            {"id": "r2", "at": 2000, "tool": "vps.run", "command": "df -h", "output": "exit 0", "exit": 0, "reason": "", "agent": "Mosses"}] if x["at"] > since]
plugin_services.provide("axf.hub-runs@1", FakeRuns(), "fake-agent-manager")
r = c.get("/p/hub-runs?since=1500").json()
check(r["available"] and r["on"] and [x["id"] for x in r["items"]] == ["r2"], "only runs newer than since come back")
c.put("/p/settings", json={"showHubRuns": False})
check(c.get("/p/hub-runs").json()["items"] == [] and c.get("/p/settings").json()["showHubRuns"] is False, "switched off in Settings: nothing opens")
c.put("/p/settings", json={"showHubRuns": True})
plugin_services.withdraw("fake-agent-manager")
# sessions nav (terminal-sessions-nav, Nov 3 2026): Brett's own tmux sessions, read-only mirrors, chat feeds, the model
N = sys.modules["axf_console_plugins.terminal_test.nav"]
S._headless_cache.update(at=0.0, value=None)
S.RUNNER = fake_run
ls = S.parse_ls(fake_run([]).stdout, mine=True)
check([x["kind"] for x in ls] == ["headless", "mine", "headless", "tab"], "parse_ls(mine): Brett's own sessions come too, as kind mine")
check("my-own-session" not in [x["name"] for x in S.parse_ls(fake_run([]).stdout)], "…but only when asked (headless / ∨ menu lists unchanged)")
check("tmux attach -r -t =my-own-session" in S.attach_script("my-own-session", True) and "attach -r" not in S.attach_script("my-own-session"),
      "a mirror attaches read-only (tmux attach -r); Jump in attaches writable")
check(not S.ATTACH_RE.match("bad;name") and not S.ATTACH_RE.match("-x") and S.ATTACH_RE.match("my-own-session"), "only plain tmux names attach")
ro = S.Session("vps", "m", "h", "", types.SimpleNamespace(read=lambda: b"", write=lambda d: (_ for _ in ()).throw(AssertionError("typed into a mirror"))), False, read_only=True)
ro.write(b"rm -rf /\r")
check(ro.info()["readOnly"] is True, "a read-only session drops typed input on the server too")
S._headless_cache.update(at=0.0, value=None)
t = c.get("/p/tmux").json()
check([x["name"] for x in t["mine"] if x["where"] == "vps"] == ["my-own-session"] and "my-own-session" in t["attach"], "GET tmux lists Brett's own sessions apart (mine), with their attach command")
check(N.summarise_args({"command": "uptime", "token": "s3cret", "apiKey": "x", "deep": {"a": 1}}) == 'command=uptime deep={"a":1}', "call lines drop secret-looking keys")
r = c.post("/p/nav/note", json={"session": "Amber - terminal nav", "text": "checking the build", "source": "claude-ai-voice", "agent": "Earl the Ear", "url": "https://claude.ai/chat/abc"}).json()
check(r["ok"] and r["feed"] == "chat:Amber-terminal-nav", "a chat posts a line into its own feed (console_session_note)")
check(c.post("/p/nav/note", json={"session": "x", "text": "hi", "url": "https://evil.example/"}).status_code == 400, "the chat link must be claude.ai")
check(c.post("/p/nav/note", json={"session": "bad;name", "text": "hi"}).status_code == 400, "session names are checked")
plugin_services.get("axf.session-feed@1").record_call("Amber - terminal nav", "console_open", {"screen": "builds", "token": "nope"}, True, "", 12)
plugin_services.get("axf.session-feed@1").record_call("", "plan_search", {"query": "x"}, False, "boom", 3)
fd = c.get("/p/nav/feed?id=chat:Amber-terminal-nav").json()
check([x["kind"] for x in fd["items"]] == ["note", "call"] and fd["items"][1]["tool"] == "console_open" and "nope" not in json.dumps(fd), "console MCP calls land in the caller's feed, no secrets")
check(fd["agent"] == "Earl the Ear" and fd["source"] == "claude-ai-voice" and fd["url"] == "https://claude.ai/chat/abc", "the feed keeps agent, source and link")
check(c.get("/p/nav/feed?id=chat:axHub").json()["items"][0]["ok"] is False, "a call with no session header goes to the axHub feed")
check(c.get("/p/nav/feed?id=chat:nope").status_code == 404, "unknown feed is 404")
m = c.get("/p/nav").json()
check(m["$axf"] == "terminal-nav@1" and m["vps"]["ready"], "GET nav answers terminal-nav@1")
check({x["name"] for x in m["mine"] if x["kind"] == "tmux"} >= {"my-own-session", "axt-vps-k3j9"}, "My sessions: Brett's own tmux and persistent tabs")
check([x["name"] for x in m["agents"]] == ["axf-fix-host-mosh", "axf-pr-feature-x"] and m["agents"][0]["agent"] == "Vinnie", "Agents: the headless builds with their agent")
check(any(x["id"] == "chat:Amber-terminal-nav" and x["kind"] == "chat" for x in m["mine"]), "My sessions: the chat feed")
check([x["name"] for x in m["connections"]][:3] == ["console", "vps", "axhub"], "Connections: where a tab can open")
S._headless_cache.update(at=0.0, value=None)
S.RUNNER = lambda argv, **kw: R("axf-fix-host-mosh\t1761480000\t0\theadless\tVinnie\tclaude-opus-5-5\t/x\n")
m2 = c.get("/p/nav").json()
check("my-own-session" in [x["name"] for x in m2["recent"]] and all(x["endedAt"] for x in m2["recent"]), "an ended session moves to Recent")
S._headless_cache.update(at=0.0, value=None)
S.RUNNER = lambda argv, **kw: R("", 255)
check(len(c.get("/p/nav").json()["recent"]) == len(m2["recent"]), "an ssh failure doesn't move live sessions to Recent")
S.RUNNER = fake_run
check(c.post("/p/nav/stop", json={"name": "bad;name", "where": "vps"}).status_code == 400, "stop: only tmux names")
S._headless_cache.update(at=0.0, value=None)
check(c.post("/p/nav/stop", json={"name": "my-own-session", "where": "vps"}).json()["ok"], "stop ends a tmux session")
with c.websocket_connect("/p/nav/ws") as w:
    first = json.loads(w.receive_text())
    check(first["type"] == "nav" and first["model"]["$axf"] == "terminal-nav@1", "nav websocket sends the model on connect")
    c.post("/p/nav/note", json={"session": "Amber - terminal nav", "text": "second line"})
    nxt = json.loads(w.receive_text())
    check(nxt["type"] == "nav" and any(x.get("lastLine") == "second line" for x in nxt["model"]["mine"]), "…and pushes at once when a feed gets a line")
N._feeds = None
check(N.feed("chat:Amber-terminal-nav")["items"][-1]["text"] == "second line", "feeds survive a restart (feeds.json)")

tmux_calls = []
def fake_tmux(argv, **kw):
    tmux_calls.append(argv)
    return R("axt-console-a1\t1761480000\t0\ttab\t\t\t\n")
_which = S.shutil.which
S.shutil.which = lambda exe: "/usr/bin/" + exe
S.RUNNER = fake_tmux
S.forget_console_tmux()
first_ls = S.console_tmux(mine=True)
S.console_tmux(mine=True)
check(len(tmux_calls) == 1 and first_ls and first_ls[0]["where"] == "console", "console tmux ls is shared between nav sockets (one call per 3 s)")
S.forget_console_tmux()
S.console_tmux(mine=True)
check(len(tmux_calls) == 2, "…and asked again once a tab opens or stops here")
S.shutil.which = _which
S.RUNNER = __import__("subprocess").run
S.forget_console_tmux()

# ---- drive a tab from the API (full-api-control, Nov 7 2026) ----
import subprocess as _sp  # noqa: E402
D = sys.modules["axf_console_plugins.terminal_test.drive"]
S.RUNNER = _sp.run
check(D.key_bytes("ctrl-c") == "\x03" and D.key_bytes("Ctrl+C") == "\x03" and D.key_bytes("^d") == "\x04" and D.key_bytes("up") == "\x1b[A"
      and D.key_bytes("tab") == "\t" and D.key_bytes("alt-b") == "\x1bb" and D.key_bytes("f5") == "\x1b[15~" and D.key_bytes("q") == "q", "key names → bytes")
try:
    D.key_bytes("hyper-x")
    check(False, "an unknown key is refused")
except ValueError:
    check(True, "an unknown key is refused")
check(D.parse_target("vps")["kind"] == "vps" and D.parse_target("vps")["tmux"].startswith("axt-api-"), "vps target: a persistent API tab")
check(D.parse_target("build:fix-x") == {"kind": "vps", "attach": "axf-fix-x"}, "build:<name> attaches to the headless run")
check(D.parse_target("container:db") == {"kind": "container", "container": "db"}, "container:<name>")
for bad in ("nowhere", "build:bad;name", "attach:"):
    try:
        D.parse_target(bad)
        check(False, f"bad target {bad} refused")
    except ValueError:
        check(True, f"bad target {bad!r} refused")
check(D.output_after(["$ echo hi", "hi", "$"], "echo hi") == "hi", "output = the lines after the typed command, without the next prompt")
check(D.strip_ansi("\x1b[1;32mok\x1b[0m\r\n") == "ok\n", "colours stripped")
shows: list = []


class FakeConsole:
    def run(self, command, grants=None, by="", audience="owner"):
        shows.append((command, grants))
        return {"ok": True, "delivery": {"how": "live"}}


plugin_services.provide("console-commands@1", FakeConsole(), "console-commands")
c.put("/p/settings", json={"typeCps": 200})
check(c.get("/p/settings").json()["typeCps"] == 200 and c.put("/p/settings", json={"typeCps": 9999}).json()["typeCps"] == 400, "typing speed is a setting (1-400 a second)")
t = c.post("/p/drive/open", json={"target": "console", "title": "API tab"}).json()
check(t["id"] and t["title"] == "API tab" and t["shown"]["ok"], "drive/open opens a session and shows it in the console")
cmd, grants = shows[-1]
check(cmd["path"].startswith(f"terminal.show:{t['id']}:console:") and grants == ["control.console.navigate"], "the show is a navigation-only console action carrying the session")
c.put("/p/settings", json={"typeCps": 60})
t0 = time.time()
r = c.post("/p/drive/type", json={"id": t["id"], "text": "echo drive-$((40+2))", "timeoutS": 10}).json()
took = time.time() - t0
check(r["typed"] == 20 and r["cps"] == 60 and took >= 20 / 60, "typing goes character by character at the set speed")
check("drive-42" in r["output"] and "drive-42" in r["screen"], "the typed command's output comes back")
k = c.post("/p/drive/keys", json={"id": t["id"], "keys": "e c h o space k e y s enter"}).json()
check(k["sent"][-1] == "enter" and "keys" in c.get(f"/p/drive/screen?id={t['id']}").json()["screen"], "keys are sent and the screen reads back")
check(c.post("/p/drive/keys", json={"id": t["id"], "keys": ["nope-key"]}).status_code == 400, "an unknown key sends nothing")
check(any(x["id"] == t["id"] and x["writable"] for x in c.get("/p/drive/tabs").json()["items"]), "drive/tabs lists it as writable")
cl = c.post("/p/drive/close", json={"id": t["id"]}).json()
check(cl["ok"] and shows[-1][0]["path"] == f"terminal.drop:{t['id']}", "drive/close closes it and takes the tab away in the console")
check(c.get(f"/p/drive/screen?id={t['id']}").status_code == 404, "a closed tab can't be read")
if cl["tmux"]:
    check(_sp.run(["tmux", "has-session", "-t", f"={cl['tmux']}"], capture_output=True).returncode != 0, "an API tab's own tmux session ends with it")
S.RUNNER = fake_run

root = os.environ["AXF_TERMINAL_DIR"]
check(all((p.stat().st_mode & 0o077) == 0 for p in Path(root).rglob("*") if p.is_file() and p.suffix != ".pub" and p.name != "known_hosts")
      and all((p.stat().st_mode & 0o077) == 0 for p in Path(root).rglob("*") if p.is_dir()), "data files and folders private (public key and known_hosts inside a private folder)")
print(f"all {ok} checks passed")
