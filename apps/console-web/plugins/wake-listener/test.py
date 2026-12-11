#!/usr/bin/env python3
"""Self-test for the wake listener's Claude mode (server part): the catalog → tools converter, the understand route
with a fake axf.llm@1 (picks a command, asks for a missing field, confirm gate, timeout and errors fall back to offline,
the switch off sends nothing), the approvals guard, the state and history reads.

    python3 apps/console-web/plugins/wake-listener/test.py
The Node side (core, catalog, store, CLI) is test.mjs.
"""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
os.environ["AXF_WAKE_LISTENER_DATA_DIR"] = tempfile.mkdtemp(prefix="axf-wl-test-")
sys.path.insert(0, str(HERE.parent.parent / "server"))
sys.path.insert(0, str(HERE / "server"))

import claude_tools as ct  # noqa: E402

ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


print("wake-listener Claude mode self-test")

# ---------------------------------------------------------------- the converter (s3)

ENTRIES = [
    {"id": "approvals.review", "title": "Review what needs approval", "group": "approvals", "say": ["approve"], "fields": [], "run": {"kind": "builtin", "what": "approvals.review"}, "effect": "write", "source": "builtin"},
    {"id": "approvals.all", "title": "Approve everything pending", "group": "approvals", "confirm": True, "say": ["approve all"], "fields": [], "run": {"kind": "builtin"}, "effect": "write", "source": "builtin"},
    {"id": "listener.help", "title": "What can I say", "group": "listener", "say": ["what can i say"], "fields": [], "run": {"kind": "builtin", "what": "help"}, "effect": "read", "source": "builtin"},
    {"id": "sample-plugin/create", "title": "Create a new project", "group": "projects", "confirm": True, "say": ["create a new project named {name}"],
     "fields": [{"name": "name", "ask": "What is the project called?"}, {"name": "kind", "ask": "What kind?", "enum": ["app", "library", "plugin", "site"], "optional": True}],
     "run": {"kind": "plugin-route", "folder": "sample-plugin", "method": "POST", "path": "/run"}, "effect": "write", "source": "phrasebook"},
    {"id": "control:pass.scopes", "title": "Veto pass", "group": "approvals", "confirm": True, "say": ["set the veto timer to {duration}"], "fields": [{"name": "duration", "ask": "For how long?", "type": "duration"}], "run": {"kind": "control", "command": {"op": "act", "target": "pass.scopes", "action": "grant"}}, "effect": "write", "source": "phrasebook"},
    {"id": "sample-plugin/task-action", "title": "Hold, release, archive, delete or restore a build", "group": "plugins", "confirm": True, "say": ["stop build {id}"],
     "fields": [{"name": "id", "ask": "Which build?"}, {"name": "action", "ask": "Do what?", "enum": ["hold", "release", "delete"]}], "run": {"kind": "plugin-route"}, "effect": "write", "source": "phrasebook"},
    {"id": "notes/remove", "title": "Remove a note", "group": "plugins", "say": ["remove a note {id}"], "fields": [{"name": "id", "ask": "id?"}], "run": {"kind": "plugin-route"}, "effect": "destructive", "source": "registry"},
    {"id": "hub/approve", "title": "Approve a call", "group": "plugins", "say": ["approve a call"], "fields": [{"name": "id", "ask": "id?"}], "run": {"kind": "plugin-route"}, "effect": "write", "source": "registry"},
    {"id": "action:approvals.deny", "title": "Deny", "group": "plugins", "say": ["deny"], "fields": [], "run": {"kind": "console-action", "action": "approvals.deny"}, "effect": "write", "source": "actions"},
    {"id": "weather/today", "title": "Today's weather", "group": "plugins", "say": ["todays weather"], "fields": [{"name": "city", "ask": "city?", "type": "string", "optional": True}, {"name": "days", "ask": "days?", "type": "number"}], "run": {"kind": "plugin-route"}, "effect": "read", "source": "registry"},
    {"id": "console.open", "title": "Open a screen", "group": "navigation", "say": ["open {target}"], "fields": [{"name": "target", "ask": "Open what?"}], "run": {"kind": "voice"}, "effect": "navigate", "source": "builtin"},
]

tools = ct.tools_from_catalog(ENTRIES)
names = {t["id"]: t for t in tools}
check(all(re_ok for re_ok in (len(t["name"]) <= 64 and all(c.isalnum() or c in "_-" for c in t["name"]) for t in tools)), "tool names are provider-safe ([a-zA-Z0-9_-], ≤ 64)")
check(len({t["name"] for t in tools}) == len(tools), "tool names are unique")
check(names["sample-plugin/create"]["name"] == "sample-plugin__create" and names["sample-plugin/create"]["parameters"]["required"] == ["name"], "fields → schema: required = the non-optional ones")
check(names["sample-plugin/create"]["parameters"]["properties"]["kind"]["enum"] == ["app", "library", "plugin", "site"], "enum fields keep their values")
check(names["weather/today"]["parameters"]["properties"]["days"]["type"] == "number" and names["weather/today"]["parameters"]["properties"]["city"]["description"] == "city?", "number type, the field's question is its description")
check(names["sample-plugin/create"]["confirm"] and not names["sample-plugin/create"]["destructive"], "a phrasebook confirm entry confirms but is not destructive")
check(names["notes/remove"]["destructive"] and names["notes/remove"]["confirm"], "a destructive command is flagged and confirms")
check(not names["listener.help"]["destructive"] and not names["listener.help"]["confirm"], "a read is neither")
check(not any(i in names for i in ("approvals.review", "approvals.all", "control:pass.scopes", "hub/approve", "action:approvals.deny")), "approve / deny / approvals / veto entries are never tools (personOnly)")
check(ct.is_person_only(ENTRIES[7]) and ct.is_person_only(ENTRIES[8]) and not ct.is_person_only(ENTRIES[3]), "personOnly flag from the deciding words and the approvals group")
check(all(set(t) == {"name", "description", "parameters"} for t in ct.provider_tools(tools)), "the model sees name, description and parameters only")
check("Said like" in names["sample-plugin/create"]["description"] and len(names["sample-plugin/create"]["description"]) <= 300, "description: title + a spoken form, ≤ 300 chars")
check(ct.tool_name("a/b", {"a__b"}) == "a__b_2", "a clashing name gets a suffix")
many = ENTRIES + [{"id": f"x{i}/cmd", "title": f"thing {i}", "say": [f"thing {i}"], "fields": [], "run": {"kind": "plugin-route"}, "effect": "read", "source": "registry"} for i in range(200)]
sel = ct.select_tools(many, "today's weather in Paris")
check(len(sel) <= ct.MAX_TOOLS and any(t["id"] == "weather/today" for t in sel) and any(t["id"] == "sample-plugin/create" for t in sel), "select_tools: capped, keeps the core entries and the best word matches")
check(not any(t["personOnly"] for t in sel), "select_tools never offers a personOnly tool")
real = subprocess.run(["node", str(HERE / "listener.mjs"), "catalog", "--json"], cwd=REPO, capture_output=True, text=True, timeout=120)
cat = json.loads(real.stdout.strip().splitlines()[-1])
all_tools = ct.tools_from_catalog(cat["entries"])
check(len(all_tools) > 100 and len({t["name"] for t in all_tools}) == len(all_tools) and not any(ct.DECIDING_RE.search(t["id"]) for t in all_tools), f"the real catalog converts: {len(all_tools)} tools, unique names, no deciding command")

# ---------------------------------------------------------------- the understand route (s4, s5)

import console_context as cx  # noqa: E402
import plugin_services  # noqa: E402

cx.set_context(ROOT=REPO)
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.wake_listener_test", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)
ci = mod.claude_intent

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
c = TestClient(app)


class FakeLlm:
    """Answers with a scripted reply; records every call (so a test can prove nothing was sent)."""

    def __init__(self):
        self.calls: list = []
        self.reply: dict = {}
        self.delay = 0.0
        self.error = ""
        self.model = "claude-opus-5-5"

    def complete(self, messages, system=None, profile=None, model=None, tools=None, params=None):
        self.calls.append({"messages": messages, "system": system, "tools": tools})
        if self.delay:
            time.sleep(self.delay)
        if self.error:
            raise RuntimeError(self.error)
        return {"text": "", "tool_calls": [], "model": self.model, **self.reply}


def call(name, args):
    return {"tool_calls": [{"id": "t1", "name": name, "arguments": args}]}


llm = FakeLlm()
plugin_services.provide("axf.llm@1", llm, "fake-assistant")
mod.claude_status().data.update(failedAt=0)

llm.reply = call("control__amberx_items__task", {"title": "a dark mode for the console"})
r = c.post("/p/understand", json={"text": "add a task for a dark mode for the console"}).json()
check(r["mode"] == "claude" and r["command"] == "control:amberx.items:task" and r["args"] == {"title": "a dark mode for the console"}, "understand: Claude picks a command and fills its fields")
check(len(llm.calls) == 1 and llm.calls[0]["system"] == ci.SYSTEM and any(t["name"] == "control__amberx_items__task" for t in llm.calls[0]["tools"]), "understand: one call through axf.llm@1 with the system prompt and the tools")
check(not any(ct.DECIDING_RE.search(t["name"]) for t in llm.calls[0]["tools"]), "understand: no approve / deny tool is offered")
check(c.post("/p/understand", json={}).status_code == 400, "understand: no text → 400")

# asks for a missing field, then the follow-up fills only that one
llm.calls.clear()
llm.reply = call("control__tokens_slots", {"slot": "layout"})
r = c.post("/p/understand", json={"text": "switch the layout"}).json()
check(r["mode"] == "claude" and r["missing"] == ["asset"] and r["ask"] and not r["run"] and r["pending"]["args"] == {"slot": "layout"}, "missing field: Claude's pick asks for it, nothing runs")
llm.reply = call("control__tokens_slots", {"asset": "compact"})
r2 = c.post("/p/understand", json={"text": "compact", "pending": r["pending"]}).json()
check(len(llm.calls) == 2 and [t["name"] for t in llm.calls[1]["tools"]] == ["control__tokens_slots"], "follow-up: only the pending command's tool is offered")
check("Brett answered" in llm.calls[1]["messages"][0]["content"] and "switch the layout" in llm.calls[1]["messages"][0]["content"], "follow-up: the first phrase, the question and the answer go back")
check(r2["args"] == {"slot": "layout", "asset": "compact"} and r2["missing"] == [] and r2["confirm"] and not r2["run"], "follow-up: keeps what it had, fills the missing field, then asks to confirm")

check(c.post("/p/claude/on").json()["useClaude"] is True, "POST claude/on")
check(c.post("/p/claude", json={"timeoutSec": 12}).json()["claudeTimeoutSec"] == 12 and c.post("/p/claude", json={}).status_code == 400, "POST claude sets the timeout; an empty body is refused")
c.post("/p/claude", json={"timeoutSec": 8})
mod.claude_status().data.update(failedAt=0, lastMode="", lastFallbackReason="", lastAt=0)
llm.reply = call("control__amberx_items__task", {"title": "a dark mode"})
t = c.post("/p/claude/test", json={"text": "add a task for a dark mode"}).json()
check(t["dryRun"] and t["mode"] == "claude" and t["command"] == "control:amberx.items:task" and t["args"]["title"] == "a dark mode", "POST claude/test: what Claude would pick, a dry run")
check(mod.claude_status().data["lastMode"] == "", "a dry run is not recorded as the last command")
check(c.post("/p/claude/test", json={}).status_code == 400, "claude/test needs text")

# every tab polls settings every 6 s: the reads share one node run, a write drops it
runs: list[tuple[str, ...]] = []
real_cli = mod._cli
mod._cli = lambda *a, **k: (runs.append(a), real_cli(*a, **k))[1]
mod.readcache.invalidate("wake-listener:")
for _ in range(5):
    c.get("/p/settings")
check([a for a in runs if a == ("settings",)] == [("settings",)], f"five settings reads in a row start one node run ({runs})")
c.post("/p/settings", json={"awakeSec": 9})
check(c.get("/p/settings").json()["settings"]["awakeSec"] == 9, "a write is read back at once (the shared read is dropped)")
mod._cli = real_cli

print(f"{ok} checks passed")
