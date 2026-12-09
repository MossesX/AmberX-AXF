#!/usr/bin/env python3
"""Self-test for the Claude sessions plugin (agent-pick@1) with the real Agent swarm (axf.crew@1) on scratch data and a fake axHub:
zero tokens (no model anywhere in the plugin), Assign to Claude, settings, ask on / off, the default agent until Brett
answers, headless keeping its brief's agent, only Brett answering (his click or the axHub approval's ticket), the
picker approval round trip through the fake hub, and booking a session's cost and commits on the right card.

    python3 apps/console-web/plugins/claude-session/test.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
import tempfile
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
os.environ.update(AXF_CLAUDE_DIR=tempfile.mkdtemp(prefix="axf-claude-test-"), AXF_SWARM_DIR=tempfile.mkdtemp(prefix="axf-claude-swarm-"),
                  AXF_SWARM_CHATS_DIR="off", AXHUB_TOKEN="test-token")
# a scratch builds store (builds@1): the session-start bundle reads the builds a session already started from it
BUILDS = Path(tempfile.mkdtemp(prefix="axf-claude-builds-")) / "store.json"
BUILDS.write_text(json.dumps({"$axf": "builds@1", "rev": 1, "builds": [
    {"id": "wake-word-fix", "title": "Wake word fix", "status": "building", "origin": {"said": "fix it", "session": "bundle-code-1", "by": ""}, "steps": [{"id": "s1", "text": "a", "done": True}, {"id": "s2", "text": "b"}]},
    {"id": "launched-here", "title": "Launched here", "status": "pending", "origin": {"said": "and this", "session": "", "by": "bundle-code-1"}, "steps": []},
    {"id": "someone-elses", "title": "Someone else's", "status": "pending", "origin": {"said": "no", "session": "other-9", "by": ""}, "steps": []},
    {"id": "brief-build", "title": "The brief's build", "status": "building", "origin": {"said": "build", "session": "", "by": ""}, "steps": []}]}))
os.environ["AXF_BUILDS_STORE"] = str(BUILDS)
sys.path.insert(0, str(HERE.parent.parent / "server"))
import plugin_services  # noqa: E402

sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []


def load(folder: str):
    d = HERE.parent / folder / "server"
    spec = importlib.util.spec_from_file_location(f"axf_console_plugins.{folder.replace('-', '_')}_test", d / "__init__.py", submodule_search_locations=[str(d)])
    m = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = m
    spec.loader.exec_module(m)
    return m


swarm = load("agent-swarm")  # provides axf.crew@1
mod = load("claude-session")

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()


@app.middleware("http")
async def fake_sign_in(request: Request, call_next):  # the console's wall: x-test-brett = Brett signed in in his browser
    if request.headers.get("x-test-brett"):
        request.state.axf_user = types.SimpleNamespace(via="session", admin=True, name="brett")
    return await call_next(request)


app.include_router(mod.router, prefix="/api/plugins/claude-session")
c = TestClient(app)
B = "/api/plugins/claude-session"
BRETT = {"x-test-brett": "1"}
n = failed = 0


def ok(cond: bool, what: str) -> None:
    global n, failed
    n += 1
    if not cond:
        failed += 1
        print(f"FAIL {what}")


# ---- zero tokens: nothing in the plugin can reach a model
LLM = re.compile(r"anthropic|openai|axf\.llm@1|claude\s+-p|['\"]-p['\"]|messages\.create|AXF_CLAUDE_BIN|/v1/messages", re.I)
for f in HERE.rglob("*"):
    if f.is_file() and f.suffix in (".py", ".ts", ".tsx", ".mjs", ".json") and f.name != "test.py":
        hits = [ln for ln in f.read_text().splitlines() if LLM.search(ln) and "No model" not in ln and "no model" not in ln.lower()]
        ok(not hits, f"zero tokens: {f.relative_to(REPO)} has no model call ({hits[:1]})")
ok(plugin_services.get("axf.crew@1") is not None, "the Agent swarm provides axf.crew@1")

# ---- the crew and the picker
p = c.get(f"{B}/picker").json()
ids = [r["id"] for r in p["rows"]]
ok(p["crew"] and "sully" in ids and len(ids) >= 8, f"picker lists the crew ({len(ids)} agents)")
row = next(r for r in p["rows"] if r["id"] == "sully")
ok(all(k in row for k in ("avatar", "working", "currentJob", "todayUsd", "hoursToday", "salary", "rating", "details")), "a row has avatar, status, job, cost, hours, pay, rating, details")
ok(all(k in row["details"] for k in ("stats", "feed", "raises", "writeups", "persona")), "details: stats, runs, raises, write-ups, persona")
ok(p["settings"] == {"defaultAgent": "", "askEverySession": True, "askHeadless": False}, f"defaults: ask every session ON, headless off ({p['settings']})")

# ---- Assign to Claude + settings
ok(c.post(f"{B}/assign", json={"agent": "nobody"}).status_code == 400, "assigning an unknown agent is refused")
r = c.post(f"{B}/assign", json={"agent": "Snap Sully"}).json()
ok(r["defaultAgent"] == "sully", f"Assign to Claude by name sets the default ({r})")
ok(c.get(f"{B}/agent-settings").json()["defaultName"] == "Snap Sully", "settings show the default agent's name")
ok(c.put(f"{B}/agent-settings", json={"askHeadless": "yes"}).status_code == 400, "settings refuse a non-boolean switch")

# ---- persona / voice notes
c.put(f"{B}/persona", json={"agent": "sully", "persona": "Quick and dry; says what he shot.", "voice": "low, Boston"})
me = c.get(f"{B}/agent").json()
ok(me["agent"]["id"] == "sully" and me["agent"]["persona"].startswith("Quick") and me["agent"]["voice"] == "low, Boston", "agent-get with no session = the default agent with persona and voice")
ok(me["agent"]["intro"].startswith("I'm Snap Sully") and me["agent"]["env"] == {"AXF_AGENT": "sully"}, "it says how to introduce itself and AXF_AGENT")

# ---- ask ON: the session works as the default until Brett answers; the fake axHub holds one approval
held: list[dict] = []


def fake_hub(method: str, params: dict, sid):
    if method == "initialize":
        return {}, "hub-session-1"
    if params["arguments"]["tool"].startswith("amberx."):
        return fake_phone(params["arguments"]), sid
    held.append(params["arguments"])
    return {"content": [{"type": "text", "text": json.dumps({"held": True, "job_id": "job-42", "runsAt": "later"})}]}, sid


phone_calls: list[dict] = []
phone_state: dict = {"online": True, "running": False}


def fake_phone(args: dict) -> dict:
    phone_calls.append(args)
    tool = args["tool"]
    if tool == "amberx.recorder_status":
        return {"content": [{"type": "text", "text": json.dumps(phone_state)}]}
    return {"content": [{"type": "text", "text": json.dumps({"held": True, "job_id": "job-rec"})}]}


mod.hub.transport = fake_hub
alerts: list[dict] = []
mod.cx.raise_alert = lambda inp: alerts.append(inp) or {}
mod.cx.resolve_alerts = lambda keys: alerts.append({"resolved": keys})

s = c.post(f"{B}/session-start", json={"client": "voice", "summary": "Fix the wake word"}).json()
sid = s["session"]
ok(s["asking"] and s["status"] == "asking" and s["agent"]["id"] == "sully" and s["source"] == "default", f"ask on: asking, default agent meanwhile ({s['status']}, {s['agent']['id']})")
ok("ticket" not in json.dumps(s), "session-start never shows the ticket")
for _ in range(50):
    if held:
        break
    time.sleep(0.05)
ok(len(held) == 1 and held[0]["tool"] == "axf.claude_session_answer" and held[0]["reason"]["title"].startswith("Claude session: work as Snap Sully"), "one held axHub approval with a reason")
ok(any(a.get("key") == f"claude-ask:{sid}" for a in alerts), "the console bell gets the ask")
ok(c.get(f"{B}/agent", params={"session": sid}).json()["asking"], "agent-get: still asking")

# the session (console token only) can't answer itself, nor read the tickets
ok(c.post(f"{B}/answer", json={"session": sid, "agent": "rio"}).status_code == 403, "a session answering itself is refused")
ok(c.post(f"{B}/answer", json={"session": sid, "agent": "rio", "ticket": "guess"}).status_code == 403, "a wrong ticket is refused")
ok(all("ticket" not in a for a in c.get(f"{B}/asks").json()["asks"]), "asks hide tickets from a session")
asks = c.get(f"{B}/asks", headers=BRETT).json()
ok(asks["brett"] and asks["asks"][0]["session"] == sid and asks["asks"][0]["ticket"], "Brett's console sees the ask with its ticket (the pop-up)")
ok("held on axHub (job-42)" in asks["asks"][0]["hub"], f"the ask records the held hub job ({asks['asks'][0]['hub']})")

# Brett picks Rio in the console pop-up (his signed-in click)
a = c.post(f"{B}/answer", json={"session": sid, "agent": "rio"}, headers=BRETT).json()
ok(a["status"] == "picked" and a["agent"]["id"] == "rio" and a["answeredBy"] == "brett", f"Brett's click picks the agent ({a['agent']['id']})")
ok(c.get(f"{B}/agent", params={"session": sid}).json()["agent"]["name"] == "Rio React", "agent-get: the session is Rio React now")
ok({"resolved": [f"claude-ask:{sid}"]} in alerts, "the bell item is resolved")
# the axHub approval arriving later carries the old ticket: no longer valid
ok(c.post(f"{B}/answer", json={"session": sid, **held[0]["arguments"]["input"]}).status_code == 403, "a stale axHub approval after Brett picked changes nothing")

# ---- picker approval round trip through the fake axHub: Brett approves on his phone, the hub runs axf.claude_answer
held.clear()
s2 = c.post(f"{B}/session-start", json={"client": "chat", "summary": "Plan the week"}).json()
for _ in range(50):
    if held:
        break
    time.sleep(0.05)
hub_input = held[0]["arguments"]["input"]
ok(hub_input["session"] == s2["session"] and hub_input["agent"] == "sully" and hub_input["ticket"], "the held call carries session, default agent and ticket")
r = c.post(f"{B}/answer", json=hub_input)  # what axHub runs after Approve (console token + ticket)
ok(r.status_code == 200 and r.json()["answeredBy"] == "axHub approval" and r.json()["agent"]["id"] == "sully", "the axHub approval answers with the default agent")

# ---- ask OFF: no prompt, default straight away
c.put(f"{B}/agent-settings", json={"askEverySession": False})
held.clear()
s3 = c.post(f"{B}/session-start", json={"client": "code", "summary": "quick fix"}).json()
time.sleep(0.2)
ok(not s3["asking"] and s3["status"] == "set" and s3["agent"]["id"] == "sully" and not held, "ask off: default agent, no prompt, no hub call")
c.put(f"{B}/agent-settings", json={"askEverySession": True})

# ---- headless keeps its brief's agent unless Ask for headless too
s4 = c.post(f"{B}/session-start", json={"client": "headless", "summary": "agent-pick build", "agent": "joey"}).json()
ok(not s4["asking"] and s4["agent"]["id"] == "joey" and s4["source"] == "brief", "headless keeps the brief's named agent, no prompt")
s5 = c.post(f"{B}/session-start", json={"client": "headless", "summary": "no brief agent"}).json()
ok(not s5["asking"] and s5["agent"]["id"] == "sully", "headless without a named agent = the default, no prompt")
c.put(f"{B}/agent-settings", json={"askHeadless": True})
s6 = c.post(f"{B}/session-start", json={"client": "headless", "summary": "asked", "agent": "joey"}).json()
ok(s6["asking"] and s6["agent"]["id"] == "joey", "Ask for headless too: headless asks too (brief agent meanwhile)")
ok(c.post(f"{B}/session-start", json={"client": "fax"}).status_code == 400, "an unknown client is refused")
again = c.post(f"{B}/session-start", json={"client": "headless", "session": s4["session"]}).json()
ok(again["agent"]["id"] == "joey", "a session calling again keeps its agent")

# ---- no answer in time: the ask lapses to the default
with mod.store() as d:
    for x in d["sessions"]:
        if x["id"] == s6["session"]:
            x["startedAt"] = "2026-01-01T00:00:00.000Z"
ok(c.get(f"{B}/agent", params={"session": s6["session"]}).json()["status"] == "default", "an unanswered ask lapses to the default agent")

# ---- booking on the right card
b = c.post(f"{B}/book", json={"session": sid, "usd": 0.75, "commits": ["abc1234"], "summary": "wake word fixed"}).json()
ok(b["agent"] == "rio" and b["status"] == "running", f"booked on the picked agent's card, still running ({b})")
b = c.post(f"{B}/book", json={"session": sid, "usd": 1.5, "commits": ["def5678", "not-a-sha"], "final": True}).json()
ok(b["status"] == "done" and b["usd"] == 1.5, "the final booking closes the run")
crew = {a["id"]: a for a in plugin_services.get("axf.crew@1").crew()}
ok(crew["rio"]["spend"]["today"] == 1.5 and crew["rio"]["stats"]["done"] == 1, "Rio's card: today's cost and one job done")
ok("abc1234, def5678" in crew["rio"]["feed"][0]["summary"], "the commits are on the run")
ok(crew["sully"]["spend"]["today"] == 0, "nothing booked on the default agent")
ok(c.post(f"{B}/book", json={"session": "unknown-1"}).status_code == 400, "booking an unknown session with no agent is refused")
b = c.post(f"{B}/book", json={"session": "hl-1", "agent": "joey", "usd": 0.2}).json()
ok(b["agent"] == "joey", "a session that never started books by AXF_AGENT")
rows = {r["id"]: r for r in c.get(f"{B}/picker").json()["rows"]}
ok(rows["joey"]["working"] and rows["rio"]["todayUsd"] == 1.5, "picker: Joey working (open run), Rio's cost today")

# ---- commands: REST + MCP + CLI from the one declaration
import subprocess  # noqa: E402

CMDS = REPO / "apps/console-web/plugins" / "plugin-commands" / "commands.mjs"  # the control@1 plugins domain, when installed
if CMDS.exists():
    out = subprocess.run(["node", str(CMDS), "tools", "--json"], capture_output=True, text=True, cwd=REPO).stdout
    for t in ("claude_session_start", "claude_session_agent", "claude_session_answer", "claude_session_book", "claude_session_assign", "claude_session_check_in"):
        ok(f'"{t}"' in out, f"MCP tool {t}")

# ---- every session recorded (build ui-review-notify-session-audio)
def recording_of(session_id: str) -> dict:
    for _ in range(100):
        rows = [x for x in mod.read()["sessions"] if x["id"] == session_id and x.get("recording")]
        if rows:
            return rows[0]["recording"]
        time.sleep(0.02)
    return {}


rec = mod.recording
starts = lambda: [a for a in phone_calls if a["tool"] == rec.START]  # noqa: E731
time.sleep(0.2)
phone_calls.clear()
rec._last_ask.update(at=0.0, session="")
s1 = c.post(f"{B}/session-start", json={"client": "voice", "summary": "Fix: the wake/word", "session": "rec-voice-1"}).json()
got = recording_of("rec-voice-1")
ok(got.get("state") == "asked" and got.get("group") == "rec-voice-1", f"a voice session asks the recorder ({got})")
ok(len(starts()) == 1 and starts()[0]["arguments"]["session_name"] == "Fix the wake word", f"named after the session, cleaned ({starts()})")
ok("mic" not in starts()[0]["arguments"], "mic is never sent: the phone's own switch decides")
ok(starts()[0]["reason"]["title"].startswith("Record session:"), "the approval says what it is")
c.post(f"{B}/session-start", json={"client": "chat", "summary": "Another", "session": "rec-chat-2"})
got = recording_of("rec-chat-2")
ok(got.get("state") == "joined" and got.get("group") == "rec-voice-1" and len(starts()) == 1, f"a second session moments later joins, no second approval ({got})")
c.post(f"{B}/session-start", json={"client": "headless", "summary": "A build", "session": "rec-headless-3", "agent": "sully"})
time.sleep(0.2)
ok(not [x for x in mod.read()["sessions"] if x["id"] == "rec-headless-3" and x.get("recording")], "headless builds are never recorded")
phone_state.update(running=True, session="Earlier", group="g-earlier")
c.post(f"{B}/session-start", json={"client": "code", "summary": "Third", "session": "rec-code-4"})
got = recording_of("rec-code-4")
ok(got.get("state") == "joined" and got.get("name") == "Earlier" and got.get("group") == "g-earlier", f"already running: joins it ({got})")
phone_state.update(running=False, online=False)
c.post(f"{B}/session-start", json={"client": "voice", "session": "rec-offline-5"})
got = recording_of("rec-offline-5")
ok(got.get("state") == "phone-offline" and "isn't connected" in got.get("message", ""), f"phone offline: says so, carries on ({got})")
ok(mod.recording.name_of({"client": "voice", "summary": ""}) == "Voice session", "no summary: named after the client")
ok(rec.stop({"id": "a", "recording": {"state": "joined", "group": "g"}}, []) is False, "a session that only joined never stops the recorder")
phone_calls.clear()
ok(rec.stop({"id": "a", "recording": {"state": "asked", "group": "g"}}, [{"id": "b", "status": "set", "recording": {"state": "joined", "group": "g"}}]) is False and not phone_calls, "someone else is on it: keeps recording")
ok(rec.stop({"id": "a", "recording": {"state": "asked", "group": "g"}}, []) is True and phone_calls[-1]["tool"] == rec.STOP, "the owner ending stops it")
plugin_services.provide("axf.claude-settings@1", types.SimpleNamespace(get=lambda: {"settings": [{"key": "recording.autoStart", "value": False}]}), "claude-settings")
phone_calls.clear()
c.post(f"{B}/session-start", json={"client": "voice", "session": "rec-off-6"})
time.sleep(0.2)
ok(not phone_calls, "setting off: the phone is never asked")

# ---- one enforced session start (session-start@1): one bundle, a check-in token, checkedIn per session
import hashlib  # noqa: E402

plugin_services.provide("axf.claude-settings@1", types.SimpleNamespace(get=lambda: {"rev": 7, "settings": [{"key": "recording.autoStart", "value": False}, {"key": "headless.briefOnly", "value": True}]}), "claude-settings")
c.put(f"{B}/agent-settings", json={"askEverySession": False, "askHeadless": False})
phone_calls.clear()
st = c.post(f"{B}/session-start", json={"client": "code", "summary": "Bundle check", "session": "bundle-code-1"}).json()
ok(st["$axf"] == "session-start@1" and all(k in st for k in ("agent", "settings", "builds", "rules", "recording", "banner", "checkIn")), f"session-start answers one bundle ({sorted(st)})")
ok(st["agent"]["id"] == "sully" and st["agent"]["env"] == {"AXF_AGENT": "sully"} and st["session"] == "bundle-code-1", "bundle: the assigned agent, as before")
ok(st["settings"] == {"available": True, "values": {"recording.autoStart": False, "headless.briefOnly": True}, "rev": 7}, f"bundle: the Claude settings in force ({st['settings']})")
got_builds = {b["id"]: b for b in st["builds"]["items"]}
ok(st["builds"]["available"] and set(got_builds) == {"wake-word-fix", "launched-here"}, f"bundle: the builds this session already started, nobody else's ({sorted(got_builds)})")
ok(got_builds["wake-word-fix"]["why"] == "origin" and got_builds["wake-word-fix"]["steps"] == 2 and got_builds["wake-word-fix"]["stepsDone"] == 1 and got_builds["launched-here"]["why"] == "launched", "bundle: each build says why it is the session's, with its steps")
paths = {x["path"]: x for x in st["rules"]["files"]}
ok(st["rules"]["source"] == "files" and list(paths) == ["CLAUDE.md", "_claude/shared/rules/RULES.md", "_claude/rules/RULES.md", "_claude/THREADS.md"], f"bundle: the rules to load, in order ({list(paths)})")
ok(paths["CLAUDE.md"]["exists"] and paths["CLAUDE.md"]["sha256"] == hashlib.sha256((REPO / "CLAUDE.md").read_bytes()).hexdigest() and paths["CLAUDE.md"]["bytes"] > 0, "bundle: each rules file carries its size and hash")
ok(st["rules"]["goPass"]["changed"] is False, "bundle: the go pass stays as it is")
ok(st["recording"]["state"] == "off" and "switched off" in st["recording"]["message"] and not phone_calls, f"bundle: recording off says why ({st['recording']})")
ok(st["banner"] == {"id": "claude:bundle-code-1", "state": "running", "title": "Snap Sully: Bundle check", "shown": False, "reason": st["banner"].get("reason")} and st["banner"]["reason"], f"bundle: the in-progress banner entry ({st['banner']})")
plugin_services.provide("axf.activity@1", types.SimpleNamespace(report=lambda *a, **k: {}), "activity")
ok(c.post(f"{B}/session-start", json={"client": "code", "session": "bundle-code-1"}).json()["banner"]["shown"] is True, "bundle: with a banner feed installed the entry is shown")

# the check-in token and checkedIn
tok = st["checkIn"]["token"]
ok(len(tok) >= 24 and st["checkIn"]["env"] == {"AXF_SESSION_CHECKIN": tok} and st["checkIn"]["$axf"] == "session-checkin@1" and st["checkIn"]["count"] == 1, "session-start returns a check-in token and the env to carry it in")
ok(st["checkedIn"] is True and st["checkedInAt"] == st["checkIn"]["at"] != "", "the session is recorded as checked in")
marker = Path(st["checkIn"]["marker"])
m = json.loads(marker.read_text())
ok(marker.parent == Path(os.environ["AXF_CLAUDE_DIR"]) / "checkins" and m["session"] == "bundle-code-1" and m["tokenSha256"] == hashlib.sha256(tok.encode()).hexdigest() and tok not in marker.read_text(),
   "the check-in marker is in the plugin's data folder with the token's hash, never the token")
ok(oct(marker.stat().st_mode & 0o777) == "0o600", "the marker is private (0600)")
stored = next(x for x in mod.read()["sessions"] if x["id"] == "bundle-code-1")
ok(stored["checkedIn"]["count"] == 2 and stored["checkedIn"]["at"] == st["checkIn"]["at"], f"checkedIn is recorded per session: first time kept, every start counted ({stored['checkedIn']})")
again = c.post(f"{B}/session-start", json={"client": "code", "session": "bundle-code-1"}).json()
ok(again["checkIn"]["token"] == tok and again["checkIn"]["count"] == 3 and again["checkIn"]["at"] == st["checkIn"]["at"], "a session starting again keeps its token")
ci = c.get(f"{B}/check-in", params={"session": "bundle-code-1"}).json()
ok(ci["checkedIn"] is True and ci["at"] == st["checkIn"]["at"] and "valid" not in ci and "token" not in ci, f"check-in: checked in, no token shown ({ci})")
ok(c.get(f"{B}/check-in", params={"session": "bundle-code-1", "token": tok}).json()["valid"] is True, "check-in: the session's own token is valid")
ok(c.get(f"{B}/check-in", params={"session": "bundle-code-1", "token": "guess"}).json()["valid"] is False, "check-in: a wrong token is not")
never = c.get(f"{B}/check-in", params={"session": "never-started-1", "token": tok}).json()
ok(never["checkedIn"] is False and never["valid"] is False, "check-in: a session that never started is not checked in")
ok(c.get(f"{B}/check-in").status_code == 400, "check-in needs a session id")
ok(c.get(f"{B}/agent", params={"session": "bundle-code-1"}).json()["checkedIn"] is True, "agent-get shows checkedIn")
for out in (c.get(f"{B}/agent", params={"session": "bundle-code-1"}).text, c.get(f"{B}/picker").text, c.get(f"{B}/asks", headers=BRETT).text):
    ok(tok not in out, "the check-in token is only ever in the session's own start answer")
svc = plugin_services.get("axf.claude-sessions@1")
ok(svc is not None and svc.checked_in("bundle-code-1", tok)["valid"] is True and svc.checked_in("never-started-1")["checkedIn"] is False, "capability axf.claude-sessions@1 answers checked_in")

# the other shapes of the bundle
hl = c.post(f"{B}/session-start", json={"client": "headless", "summary": "A step", "session": "bundle-headless-2", "agent": "joey", "build": "brief-build"}).json()
ok(hl["rules"]["source"] == "brief" and hl["rules"]["files"] == [], "headless: the rules are the brief's")
ok([(b["id"], b["why"]) for b in hl["builds"]["items"]] == [("brief-build", "named")], f"headless: the brief's build is in the bundle ({hl['builds']})")
ok(hl["recording"]["state"] == "off" and "headless" in hl["recording"]["message"], "headless: never recorded, and it says so")
ok(hl["banner"]["id"] == "claude:bundle-headless-2" and hl["checkIn"]["token"] != tok, "headless: its own banner entry and its own token")
noid = c.post(f"{B}/session-start", json={"client": "chat", "summary": "No id"}).json()
ok(noid["builds"] == {"available": True, "items": []} and noid["checkIn"]["token"], "a new session with no id of its own has no builds yet")
dotted = c.post(f"{B}/session-start", json={"client": "chat", "session": "chat.thread_7"}).json()
ok(dotted["banner"]["id"] == "claude-session:chat.thread_7", "a session id the banner can't fold gets its own entry id")
plugin_services.provide("axf.claude-settings@1", types.SimpleNamespace(get=lambda: {"settings": []}), "claude-settings")
phone_state.update(online=True, running=False)
rec._last_ask.update(at=0.0, session="")
on = c.post(f"{B}/session-start", json={"client": "voice", "summary": "Recorded", "session": "bundle-voice-3"}).json()
ok(on["recording"]["state"] == "starting" and on["recording"]["group"] == "bundle-voice-3", f"recording on: the bundle says it is starting ({on['recording']})")
ok(recording_of("bundle-voice-3").get("state") == "asked", "and the recorder is asked off the request, as before")
ok(c.post(f"{B}/session-start", json={"client": "voice", "session": "bundle-voice-3"}).json()["recording"]["state"] == "asked", "a later start shows the recorder's answer")

# a part that can't be read says so and never fails the start
def broken():
    raise RuntimeError("settings store down")


plugin_services.provide("axf.claude-settings@1", types.SimpleNamespace(get=broken), "claude-settings")
r = c.post(f"{B}/session-start", json={"client": "chat", "session": "bundle-broken-4"})
ok(r.status_code == 200 and r.json()["settings"]["available"] is False and "settings store down" in r.json()["settings"]["reason"] and r.json()["checkIn"]["token"], "settings unreadable: the start still answers, and says so")
plugin_services.withdraw("claude-settings")
r = c.post(f"{B}/session-start", json={"client": "chat", "session": "bundle-broken-4"}).json()
ok(r["settings"]["available"] is False and "off or not installed" in r["settings"]["reason"], "no Claude settings plugin: says so")
mod.bundle.BUILDS_CLI = BUILDS.parent / "no-such.mjs"
r = c.post(f"{B}/session-start", json={"client": "chat", "session": "bundle-broken-4"})
ok(r.status_code == 200 and r.json()["builds"]["available"] is False and r.json()["builds"]["reason"], f"builds unreadable: the start still answers, and says so ({r.json()['builds']})")

# the in-progress banner entry lives from the start until the session ends (the open activity() shape)
rows = {x["id"]: x for x in svc.activity()}
row = rows.get("claude:bundle-code-1") or {}
ok(row.get("state") == "running" and row.get("kind") == "session" and row.get("title") == "Snap Sully: Bundle check" and row.get("by") == "Snap Sully" and row.get("startedAt"), f"activity(): the session is in progress ({row})")
ok(rows["claude:bundle-headless-2"]["title"] == f"{crew['joey']['name']}: A step" and "claude-session:chat.thread_7" in rows, "activity(): every live session, each under its agent")
ok(all("checkIn" not in json.dumps(x) and tok not in json.dumps(x) for x in rows.values()), "activity() never carries a token")
with mod.store() as d:
    for x in d["sessions"]:
        if x["id"] == "bundle-headless-2":
            x["lastSeen"] = "2026-01-01T00:00:00.000Z"
ok({x["id"]: x for x in svc.activity()}["claude:bundle-headless-2"]["state"] == "stale", "a session not heard from goes stale on the banner")
b = c.post(f"{B}/book", json={"session": "bundle-code-1", "usd": 0.1, "final": True}).json()
ok(b["checkedIn"] is True and c.post(f"{B}/book", json={"session": "hl-2", "agent": "joey", "usd": 0.1}).json()["checkedIn"] is False, "a booking says whether its session checked in")
done = {x["id"]: x for x in svc.activity()}["claude:bundle-code-1"]
ok(done["state"] == "done" and done.get("finishedAt"), f"the final booking ends the banner entry ({done['state']})")
ok(not marker.exists(), "and removes the check-in marker")
ci = c.get(f"{B}/check-in", params={"session": "bundle-code-1", "token": tok}).json()
ok(ci["ended"] is True and ci["checkedIn"] is True, "check-in says the session ended")
with mod.store() as d:
    for x in d["sessions"]:
        if x["id"] == "bundle-code-1":
            x["lastSeen"] = "2026-01-01T00:00:00.000Z"
ok("claude:bundle-code-1" not in {x["id"] for x in svc.activity()}, "an ended session leaves the banner after a while")

print(f"claude-session plugin: {n - failed}/{n} passed")
sys.exit(1 if failed else 0)
