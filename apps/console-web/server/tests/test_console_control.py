"""console-control@1 server half: REST routes, guards, voice and the MCP tools, against a fake open console.

    python apps/console-web/server/tests/test_console_control.py      (pytest picks up the test_* functions too)

Covers targets / state / do / search / focus / scroll, plugin enable / disable (core refusal, dependency effects),
owner-only and deciding refusals, destructive confirm (the token: a single delete, a list delete, a wrong or expired
token, a token reused for other targets, control_act passing it on), the no-console error with openUrl, the rate limit, the audit
line, the voice route (and its Python twin against spec/fixtures/console-control-voice.json), and the MCP tools.
"""
from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
os.environ["AXF_CONSOLE_CONTROL_DATA_DIR"] = tempfile.mkdtemp(prefix="cc-test-")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import console_control as cc  # noqa: E402
import console_control_api as api  # noqa: E402
import mcp_server  # noqa: E402

ROOT = HERE.parents[3]


class FakeConsole:
    """What the console-commands relay answers when one console is open: the console's own envelope plus its state."""

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.open = True
        self.screen = "home"

    def control(self, cmd: dict[str, Any], by: str = "", audience: str = "owner", to: str = "recent") -> dict[str, Any]:
        self.sent.append({**cmd, "_by": by, "_to": to})
        if not self.open:
            return {"$axf": cc.FRAME, "ok": False, "code": "unavailable", "because": "no console open", "message": "no console open", "openUrl": "https://console.example/"}
        verb = cmd["verb"]
        if verb in ("open", "focus") and str(cmd.get("address", "")).startswith("view:"):
            self.screen = cmd["address"].split("/")[0][5:]
        state = {"screen": self.screen, "screenLabel": self.screen.title(), "tabs": {}, "focused": cmd.get("address") if verb in ("open", "focus") else None, "focusedRow": None, "targets": 3}
        out: dict[str, Any] = {"$axf": cc.FRAME, "ok": True, "verb": verb, "state": state, "client": "cc-test"}
        if cmd.get("address"):
            out["address"] = cmd["address"]
        if verb == "search":
            out["hits"] = [{"address": "row:b1", "kind": "row", "label": "Loaded build", "score": 120, "source": "loaded"}]
        if verb == "list":
            out["targets"] = [{"address": "view:home", "kind": "view", "label": "Home"}, {"address": "view:home/button:refresh", "kind": "button", "label": "Refresh"}]
            out["view"] = self.screen
        if verb == "scroll":
            out["scroll"] = {"container": "main", "top": 400, "fraction": 0.5, "atTop": False, "atBottom": False}
        if verb == "focus":
            out["focused"] = cmd["address"]
        return out


fake = FakeConsole()
api._relay = lambda: fake  # type: ignore[assignment]  # the relay is a capability; the test owns it
enabled: dict[str, bool] = {}


class Ctx:
    """console_context's plugin table (enable / disable without the console server)."""

    @staticmethod
    def plugin_enabled(folder: str) -> bool:
        return enabled.get(folder, True)

    @staticmethod
    def set_plugin_enabled(folder: str, on: bool) -> None:
        enabled[folder] = on


cc._ctx = lambda: Ctx  # type: ignore[assignment]

app = FastAPI()
app.include_router(api.router_for(lambda: None))
client = TestClient(app)
U = "/api/console-control"


def reset() -> None:
    fake.sent.clear()
    fake.open = True
    api._rate.clear()


def test_targets_inventory_and_console() -> None:
    reset()
    r = client.get(f"{U}/targets?source=inventory&kinds=plugin")
    assert r.status_code == 200 and r.json()["source"] == "inventory"
    ts = r.json()["targets"]
    assert ts and all(t["kind"] == "plugin" and t["address"].startswith("plugin:") for t in ts)
    r = client.get(f"{U}/targets")
    assert r.json()["source"] == "console" and r.json()["targets"][0]["address"] == "view:home"
    fake.open = False
    r = client.get(f"{U}/targets")
    assert r.status_code == 200 and r.json()["source"] == "inventory", "no console: the static inventory answers"
    r = client.get(f"{U}/targets?source=console")
    assert r.status_code == 503 and r.json()["openUrl"]


def test_state_and_no_console() -> None:
    reset()
    r = client.get(f"{U}/state")
    assert r.status_code == 200 and r.json()["state"]["screen"] == "home"
    assert r.json()["policy"]["tag"] == "allow" and r.headers["x-axf-policy"] == "allow"
    fake.open = False
    r = client.get(f"{U}/state")
    assert r.status_code == 503 and r.json()["code"] == "unavailable" and r.json()["openUrl"]
    r = client.post(f"{U}/focus", json={"address": "view:settings"})
    assert r.status_code == 503 and "no console" in r.json()["message"]


def test_do_focus_scroll_search() -> None:
    reset()
    r = client.post(f"{U}/focus", json={"address": "view:settings/tab:settings.tabs=plugins", "options": {"expand": True}})
    j = r.json()
    assert r.status_code == 200 and j["focused"] == "view:settings/tab:settings.tabs=plugins" and j["state"]["screen"] == "settings"
    assert fake.sent[-1]["options"] == {"expand": True}
    r = client.post(f"{U}/scroll", json={"dir": "down", "amount": 0.5})
    assert r.status_code == 200 and r.json()["scroll"]["fraction"] == 0.5 and fake.sent[-1]["scroll"] == {"dir": "down", "amount": 0.5}
    assert client.post(f"{U}/scroll", json={"dir": "sideways"}).status_code == 400
    r = client.get(f"{U}/search?q=loaded build")
    assert r.json()["hits"][0]["address"] == "row:b1", "a console open: its search (loaded rows too)"
    fake.open = False
    r = client.get(f"{U}/search?q=build orchestrator&limit=3")
    j = r.json()
    assert r.status_code == 200 and j["source"] == "inventory" and j["console"] is False and len(j["hits"]) <= 3
    assert j["hits"][0]["address"] == "view:build-orchestrator"
    assert client.get(f"{U}/search?q=").status_code == 400
    r = client.post(f"{U}/do", json={"verb": "nope"})
    assert r.status_code == 400 and r.json()["field"] == "verb"
    assert client.post(f"{U}/do", json={"verb": "press"}).json()["field"] == "address"


def test_plugins_enable_disable() -> None:
    reset()
    core = next(p for p in cc.inventory()["plugins"] if p.get("core"))
    r = client.post(f"{U}/plugins/{core['id']}/disable", json={})
    assert r.status_code == 400 and r.json()["reason"] == "core", "core plugins refuse"
    # a plugin someone requires refuses unless forced, and names who needs it
    needed = next((p for p in cc.inventory()["plugins"] if not p.get("core") and any(d["required"] for d in cc.plugin_dependents(p, Ctx.plugin_enabled))), None)
    if needed is not None:
        r = client.post(f"{U}/plugins/{needed['id']}/disable", json={})
        assert r.status_code == 400 and r.json()["reason"] == "needed" and r.json()["neededBy"]
        r = client.post(f"{U}/plugins/{needed['id']}/disable", json={"force": True})
        assert r.status_code == 200 and r.json()["effects"]["stopsWorking"]
        enabled.clear()
    free = next(p for p in cc.inventory()["plugins"] if not p.get("core") and not any(d["required"] for d in cc.plugin_dependents(p, Ctx.plugin_enabled)))
    r = client.post(f"{U}/plugins/{free['folder']}/disable", json={"by": "test"})
    j = r.json()
    assert r.status_code == 200 and j["enabled"] is False and enabled[free["folder"]] is False and j["changed"] == [free["address"]]
    assert j["source"] == "server" and j["policy"]["tag"] == "veto", "a plugin toggle runs server-side and is a write"
    r = client.post(f"{U}/plugins/{free['folder']}/enable", json={})
    assert r.status_code == 200 and enabled[free["folder"]] is True
    assert client.post(f"{U}/plugins/nope-nope/enable", json={}).status_code == 404
    assert not any(s["verb"].startswith("plugin.") for s in fake.sent), "plugin toggles never need the browser"


def test_plugin_settings_state_and_open() -> None:
    """Every plugin screen's gear (build every-plugin-screen-gets-a-settings-gear): REST read, open, set, MCP. The plugins
    are picked from the inventory by shape, never by name, so removing one never breaks this test."""
    reset()
    inv = cc.inventory()["plugins"]
    screen = next(p for p in inv if p.get("settingsGear") and p.get("settingsTabId") == p["folder"])
    sub = screen["settingsTab"]
    r = client.get(f"{U}/plugins/{screen['folder']}/settings")
    j = r.json()
    assert r.status_code == 200 and j["plugin"] == screen["id"] and j["folder"] == screen["folder"]
    assert j["tab"] == {"address": sub, "id": screen["folder"]} and j["gear"] == f"{screen['view']}/button:settings-gear" and j["enabled"] is True
    assert j["open"] == {"action": f"plugin.settings.open:{screen['folder']}", "address": sub}
    assert not fake.sent, "the state read needs no browser"
    # by name and by id; a library tab a plugin spreads in keeps the library's id; a plugin with no screen has no gear
    assert client.get(f"{U}/plugins/{screen['label']}/settings").json()["folder"] == screen["folder"]
    lib = next((p for p in inv if p.get("settingsTabId") and p["settingsTabId"] != p["folder"]), None)
    if lib is not None:
        assert client.get(f"{U}/plugins/{lib['id']}/settings").json()["tab"]["id"] == lib["settingsTabId"]
    headless = next(p for p in inv if p.get("settingsTab") and not p.get("view"))
    assert "gear" not in client.get(f"{U}/plugins/{headless['folder']}/settings").json(), "no screen, no gear"
    assert client.get(f"{U}/plugins/nope-nope/settings").status_code == 404
    # open = the gear's press: console_open on the sub-tab in the open console
    r = client.post(f"{U}/plugins/{screen['folder']}/settings/open", json={})
    assert r.status_code == 200 and fake.sent[-1]["verb"] == "open" and fake.sent[-1]["address"] == sub
    assert r.json()["policy"]["tag"] == "allow", "opening settings only navigates"
    # set: a setting in a plugin's tab by key; unknown keys name what exists
    withset = next(p for p in inv if cc.plugin_settings_state(p["id"]).get("settings"))
    spec = cc.plugin_settings_state(withset["id"])["settings"][0]
    value = spec["options"][0]["value"] if spec.get("options") else "x"
    client.post(f"{U}/plugins/{withset['folder']}/settings/set", json={"key": spec["key"], "value": value})
    assert fake.sent[-1]["verb"] == "set" and fake.sent[-1]["address"] == spec["address"]
    r = client.post(f"{U}/plugins/{withset['folder']}/settings/set", json={"key": "nope.key", "value": 1})
    assert r.status_code == 404 and spec["key"] in r.json()["nearest"]
    # every gear is a static target, and so is every plugin sub-tab (voice finds "open <plugin> settings" with no console open)
    t = {x["address"]: x for x in cc.static_targets()}
    assert t[f"{screen['view']}/button:settings-gear"]["opens"] == sub and t[sub]["kind"] == "subtab"
    fake.open = False
    r = client.post(f"{U}/voice", json={"text": f"open {screen['label']} settings"})
    assert sub in str(r.json()), r.json()


def test_person_only_and_confirm() -> None:
    reset()
    r = client.post(f"{U}/do", json={"verb": "press", "address": "function:approvals.approve"})
    assert r.status_code == 403 and r.json()["personOnly"] is True and r.json()["policy"]["tag"] == "person"
    r = client.post(f"{U}/do", json={"verb": "press", "address": "function:snapshots.delete"})
    assert r.status_code == 409 and r.json()["code"] == "confirmation_required" and r.json()["policy"]["tag"] == "confirm"
    token = r.json()["confirm"]
    r = client.post(f"{U}/do", json={"verb": "press", "address": "function:snapshots.delete", "confirm": True})
    assert r.status_code == 409, "a bare true is not a yes: the press needs the token (tests/test_confirm_tokens.py)"
    r = client.post(f"{U}/do", json={"verb": "press", "address": "function:snapshots.delete", "confirm": token})
    assert r.status_code == 200 and fake.sent[-1]["confirm"] == token
    owner = next((s for s in cc.inventory().get("settings", []) if s.get("personOnly")), None)
    if owner is not None:
        r = client.post(f"{U}/do", json={"verb": "set", "address": owner["address"], "value": True})
        assert r.status_code == 403 and r.json()["personOnly"] is True, "owner-only settings are refused"
    assert not any(s["verb"] == "press" and "approve" in s.get("address", "") for s in fake.sent), "a deciding press never reaches the console"


def test_rate_limit_and_audit() -> None:
    reset()
    codes = [client.post(f"{U}/do", json={"verb": "press", "address": "button:x"}).status_code for _ in range(api.RATE_MAX_WRITE + 2)]
    assert codes[: api.RATE_MAX_WRITE] == [200] * api.RATE_MAX_WRITE and codes[-1] == 429
    r = client.post(f"{U}/do", json={"verb": "press", "address": "button:x"})
    assert r.headers.get("retry-after") and r.json()["because"] == "rate limit"
    assert client.get(f"{U}/state").status_code == 200, "reads have their own, larger allowance"
    lines = [json.loads(x) for x in api.AUDIT_FILE.read_text().splitlines()]
    assert lines and {"at", "by", "verb", "policy", "ok"} <= set(lines[-1])


def test_voice() -> None:
    reset()
    fx = json.loads((ROOT / "framework/spec/fixtures/console-control-voice.json").read_text())
    for phrase, intent in fx["intents"].items():
        assert cc.voice_intent(phrase) == intent, phrase
    for phrase, cmd in fx["commands"].items():
        i = cc.voice_intent(phrase)
        assert cc.intent_command(i, "view:build-orchestrator/grid:builds/row:b1" if i.get("find") else None) == cmd, phrase
    driver_replies = {
        "driverClick": ({"verb": "driver", "driver": {"verb": "click", "query": {"name": "save"}}}, {"ok": True, "element": {"name": "Save"}, "changes": {"screen": "view:home"}}),
        "driverDialog": ({"verb": "driver", "driver": {"verb": "click", "query": {"name": "remove step"}}}, {"ok": True, "element": {"name": "Remove step"}, "awaiting": "confirm-dialog", "changes": {"screen": "view:home", "dialogOpened": "Remove step?"}}),
        "driverScreen": ({"verb": "driver", "driver": {"verb": "click", "query": {"name": "builds"}}}, {"ok": True, "element": {"name": "Builds"}, "changes": {"screen": "view:builds", "screenChanged": True}}),
        "driverType": ({"verb": "driver", "driver": {"verb": "type", "query": {"name": "search"}, "value": "x"}}, {"ok": True, "element": {"name": "Search builds"}}),
        "driverToggle": ({"verb": "driver", "driver": {"verb": "toggle", "query": {"name": "dark mode"}, "value": True}}, {"ok": True, "element": {"name": "Dark mode"}, "changes": {"state": {"checked": True}}}),
        "driverAlready": ({"verb": "driver", "driver": {"verb": "toggle", "query": {"name": "dark mode"}, "value": False}}, {"ok": True, "element": {"name": "Dark mode"}, "changed": False}),
        "driverPick": ({"verb": "driver", "driver": {"verb": "pick", "query": {"name": "model"}, "value": "opus"}}, {"ok": True, "element": {"name": "Model"}}),
        "driverMenu": ({"verb": "driver", "driver": {"verb": "open-menu", "query": {"name": "builds"}}}, {"ok": True, "element": {"name": "Builds"}, "menu": {"items": ["Settings…", "Change…", "Move"]}}),
        "driverElements": ({"verb": "driver", "driver": {"verb": "elements"}}, {"ok": True, "count": 2, "elements": {"elements": [{"text": "Save"}, {"label": "Build name"}]}}),
        "driverDenied": ({"verb": "driver", "driver": {"verb": "click", "query": {"name": "approve"}}}, {"$axf": "ui-driver@1", "ok": False, "code": "denied", "message": "x"}),
        "driverNotFound": ({"verb": "driver", "driver": {"verb": "click", "query": {"name": "sav"}}}, {"$axf": "ui-driver@1", "ok": False, "code": "not_found", "message": "x", "nearest": [{"name": "Save"}]}),
        "driverAmbiguous": ({"verb": "driver", "driver": {"verb": "click", "query": {"name": "save"}}}, {"$axf": "ui-driver@1", "ok": False, "code": "ambiguous", "message": "x", "candidates": [{}, {}]}),
        "driverOptions": ({"verb": "driver", "driver": {"verb": "pick", "query": {"name": "model"}, "value": "x"}}, {"$axf": "ui-driver@1", "ok": False, "code": "validation", "message": "x", "options": ["Opus", "Sonnet"]}),
    }
    for key, (intent, ans) in driver_replies.items():
        assert cc.voice_reply(intent, ans) == fx["replies"][key], (key, cc.voice_reply(intent, ans), fx["replies"][key])
    # driver phrases go to the UI driver; a press whose words match no registered target falls back to it
    r = client.post(f"{U}/voice", json={"text": "type nightly into build name"})
    assert fake.sent[-1]["$axf"] == "ui-driver@1" and fake.sent[-1]["verb"] == "type" and fake.sent[-1]["value"] == "nightly" and r.json()["command"]["verb"] == "driver"
    client.post(f"{U}/voice", json={"text": "open the builds menu"})
    assert fake.sent[-1]["verb"] == "open-menu"
    client.post(f"{U}/voice", json={"text": "what can i press here"})
    assert fake.sent[-1]["verb"] == "elements"
    n = len(fake.sent)
    d = cc.voice_intent("click approve")["driver"]
    out = api.driver(d["verb"], {"query": d["query"]}, "voice")
    assert out["ok"] is False and out["code"] == "denied" and len(fake.sent) == n, "approve never by voice, even through the driver fallback"
    r = client.post(f"{U}/voice", json={"text": "scroll down"})
    assert r.status_code == 200 and r.json()["command"] == {"verb": "scroll", "scroll": {"dir": "down"}} and r.json()["say"].startswith("Scrolled")
    r = client.post(f"{U}/voice", json={"text": "what time is it"})
    assert r.status_code == 400 and r.json()["intent"] is None and r.json()["say"]
    r = client.post(f"{U}/voice", json={"text": "show step 3 of loaded build"})
    assert r.json()["command"]["address"] == "row:b1/step:s3", "a build's step: search the build, then its step"


def test_mcp_tools() -> None:
    reset()

    def run(body: dict[str, Any]) -> dict[str, Any]:
        if body.get("verb") == "targets":
            return api.targets(str(body.get("under") or ""), None, str(body.get("source") or "auto"), "mcp")
        if body.get("verb") == "voice":
            return api.voice(str(body["text"]), "voice")
        return api.command(body, "mcp")

    srv = mcp_server.build_server(lambda op, **a: {}, console=lambda c: {"ok": True}, console_control=run)
    tools = {t.name: t for t in asyncio.run(srv.list_tools())}
    for name in mcp_server.CONSOLE_CONTROL_TOOLS:
        assert name in tools, name
    for name in ("console_control_targets", "console_control_state", "console_control_search", "console_control_focus", "console_control_scroll"):
        assert tools[name].annotations.read_only_hint is True, f"{name} reads or navigates"
    for name in ("console_control_do", "console_control_plugin", "console_control_voice"):
        assert tools[name].annotations.read_only_hint is not True, f"{name} writes"

    def call(name: str, args: dict[str, Any]) -> dict[str, Any]:
        res = asyncio.run(srv.call_tool(name, args))
        if isinstance(res, tuple):  # (content, structured) on older SDKs
            res = res[1]
        if isinstance(res, dict):
            return res.get("result", res)
        assert not getattr(res, "is_error", False), f"{name} failed: {res.content[0].text if res.content else ''}"
        if getattr(res, "structured_content", None):
            sc = res.structured_content
            return sc.get("result", sc)
        return json.loads(res.content[0].text)

    assert call("console_control_state", {})["state"]["screen"]
    assert call("console_control_focus", {"address": "view:settings"})["focused"] == "view:settings"
    assert call("console_control_search", {"q": "loaded"})["hits"][0]["address"] == "row:b1"
    assert call("console_control_targets", {"source": "inventory"})["source"] == "inventory"
    r = call("console_control_do", {"verb": "press", "address": "function:snapshots.delete"})
    assert r["code"] == "confirmation_required", "returned, not raised: the caller sees what to confirm"
    free = next(p for p in cc.inventory()["plugins"] if not p.get("core") and not any(d["required"] for d in cc.plugin_dependents(p, Ctx.plugin_enabled)))
    assert call("console_control_plugin", {"plugin": free["folder"], "enabled": False})["enabled"] is False
    call("console_control_plugin", {"plugin": free["folder"], "enabled": True})
    assert call("console_control_voice", {"text": "scroll down"})["say"]
    call("console_open", {"screen": "view:settings/tab:settings.tabs=plugins"})
    assert fake.sent[-1]["verb"] == "focus" and fake.sent[-1]["address"] == "view:settings/tab:settings.tabs=plugins", "console_open takes an address"
    fake.open = False
    r = call("console_control_state", {})
    assert r["code"] == "unavailable" and r["openUrl"], "no console: unavailable with the link, not an exception"


def test_mcp_plugin_settings() -> None:
    reset()
    srv = mcp_server.build_server(lambda op, **a: {}, console=lambda c: {"ok": True}, console_control=lambda body: api.command(body, "mcp"))
    tools = {t.name: t for t in asyncio.run(srv.list_tools())}
    assert tools["console_control_plugin_settings"].annotations.read_only_hint is not True
    screen = next(p for p in cc.inventory()["plugins"] if p.get("settingsGear"))
    res = asyncio.run(srv.call_tool("console_control_plugin_settings", {"plugin": screen["id"], "open": True}))
    if isinstance(res, tuple):  # (content, structured) on older SDKs
        res = res[1]
    if isinstance(res, dict):
        data = res.get("result", res)
    else:
        assert not getattr(res, "is_error", False), res.content[0].text if res.content else ""
        sc = getattr(res, "structured_content", None)
        data = sc.get("result", sc) if sc else json.loads(res.content[0].text)
    assert data["gear"] == screen["settingsGear"] and data["done"][0]["verb"] == "open"
    assert fake.sent[-1]["address"] == screen["settingsTab"]


def test_place() -> None:
    """The saved place: REST, MCP and voice send the console the same command; a restore is navigation (no veto)."""
    reset()
    sent = lambda: {k: v for k, v in fake.sent[-1].items() if not k.startswith("_") and k not in ("$axf", "reason")}  # noqa: E731
    read, restore = {"verb": "state", "address": cc.PLACE_ADDRESS}, {"verb": "press", "address": cc.PLACE_ADDRESS}

    r = client.get(f"{U}/place")
    assert r.status_code == 200 and r.json()["address"] == cc.PLACE_ADDRESS and sent() == read
    assert r.json()["policy"]["tag"] == "allow" and r.json()["policy"]["readOnly"] is True
    r = client.post(f"{U}/place/restore", json={"reason": "put Brett back"})
    assert r.status_code == 200 and sent() == restore
    assert r.json()["policy"] == {"tag": "allow", "effect": "navigate", "readOnly": True, "destructive": False}, "moving the screen back is never a veto"
    r = client.post(f"{U}/place/restore", json={"from": "saved"})
    assert sent() == {**restore, "value": "saved"}
    r = client.post(f"{U}/place/restore", json={"from": "yesterday"})
    assert r.status_code == 400 and r.json()["field"] == "from"
    r = client.post(f"{U}/do", json=restore)
    assert r.json()["policy"]["tag"] == "allow" and sent() == restore, "/do with the address is the same command"

    r = client.post(f"{U}/voice", json={"text": "Amber, put me back"})
    assert r.status_code == 200 and r.json()["command"] == restore and sent() == restore and r.json()["say"] == "Back where you were."
    for phrase in ("back to where I was", "take me back to where I left off", "restore my place", "where was I"):
        assert cc.voice_intent(phrase) == restore, phrase
    assert cc.voice_intent("go back") != restore and cc.voice_intent("go to the top")["verb"] == "scroll"

    srv = mcp_server.build_server(lambda op, **a: {}, console=lambda c: {"ok": True}, console_control=lambda body: api.command(body, "mcp"))
    tools = {t.name: t for t in asyncio.run(srv.list_tools())}
    assert tools["console_control_place"].annotations.read_only_hint is True, "reads or navigates"

    def call(args: dict[str, Any]) -> dict[str, Any]:
        res = asyncio.run(srv.call_tool("console_control_place", args))
        if isinstance(res, tuple):  # (content, structured) on older SDKs
            res = res[1]
        if isinstance(res, dict):
            return res.get("result", res)
        sc = getattr(res, "structured_content", None)
        return sc.get("result", sc) if sc else json.loads(res.content[0].text)

    assert call({})["address"] == cc.PLACE_ADDRESS and sent() == read
    assert call({"restore": True})["ok"] and sent() == restore
    assert call({"restore": True, "source": "loaded"})["ok"] and sent() == {**restore, "value": "loaded"}

    fake.open = False
    r = client.post(f"{U}/place/restore", json={})
    assert r.status_code == 503 and r.json()["openUrl"], "no console open: nothing to put back, with the link"
    assert client.get(f"{U}/place").status_code == 503


def test_driver_routes() -> None:
    """ui-driver@1 over REST: every verb relays the driver frame; approvals and owner-only refused server-side; no console;
    timeout."""
    reset()
    for verb, body, want in [
        ("find", {"query": "save"}, {"verb": "find", "query": {"name": "save"}}),
        ("click", {"name": "Save", "in": "dialog"}, {"verb": "click", "query": {"name": "Save", "in": "dialog"}}),
        ("type", {"query": {"label": "Build name"}, "value": "nightly"}, {"verb": "type", "value": "nightly"}),
        ("toggle", {"name": "Dark mode", "value": "on"}, {"verb": "toggle", "value": True}),
        ("pick", {"name": "Model", "value": "Opus"}, {"verb": "pick", "value": "Opus"}),
        ("scroll", {"dir": "down"}, {"verb": "scroll", "scroll": {"dir": "down"}}),
        ("menu", {"name": "Builds", "menu": "context"}, {"verb": "open-menu", "options": {"menu": "context"}}),
    ]:
        r = client.post(f"{U}/driver/{verb}", json=body)
        assert r.status_code == 200, (verb, r.json())
        sent_cmd = fake.sent[-1]
        assert sent_cmd["$axf"] == "ui-driver@1", verb
        for k, v in want.items():
            assert sent_cmd.get(k) == v, (verb, k, sent_cmd)
    r = client.get(f"{U}/driver/elements?in=dialog&role=button")
    assert r.status_code == 200 and fake.sent[-1]["verb"] == "elements" and fake.sent[-1]["in"] == "dialog"
    r = client.post(f"{U}/ui", json={"verb": "click", "query": "Save"})
    assert r.status_code == 200 and fake.sent[-1]["query"] == {"name": "Save"}, "POST /ui takes the verb in the body"
    # shape errors
    assert client.post(f"{U}/driver/click", json={}).status_code == 400
    assert client.post(f"{U}/driver/type", json={"name": "x"}).status_code == 400
    assert client.post(f"{U}/driver/fly", json={"name": "x"}).status_code == 400
    # person-only and owner-only: refused before the console sees anything
    n = len(fake.sent)
    for body in ({"name": "Approve"}, {"name": "deny build"}, {"name": "OK", "in": "approvals"}, {"target": "view:approvals/button:approve"}):
        r = client.post(f"{U}/driver/click", json=body)
        assert r.status_code == 403 and r.json()["personOnly"] is True, body
    assert len(fake.sent) == n, "refusals never reach the console"
    owner = next((s for s in cc.inventory().get("settings", []) or [] if s.get("personOnly")), None)
    if owner:
        r = client.post(f"{U}/driver/toggle", json={"target": owner["address"]})
        assert r.status_code == 403 and r.json()["guard"] == "owner"
    # find on an approval still reads (drivable false comes from the console)
    assert client.post(f"{U}/driver/find", json={"name": "Approve"}).status_code == 200
    # destructive with confirm is tagged confirm
    r = client.post(f"{U}/driver/click", json={"name": "Delete build", "confirm": "ui-driver:button:delete-build"})
    assert r.json()["policy"]["tag"] == "confirm"
    # no console open
    fake.open = False
    r = client.post(f"{U}/driver/click", json={"name": "Save"})
    assert r.status_code == 503 and r.json()["because"] == "no console open" and r.json()["openUrl"]
    fake.open = True
    # a console that never answers: timeout
    import time as _t
    slow = fake.control
    fake.control = lambda *a, **k: (_t.sleep(3), slow(*a, **k))[1]  # type: ignore[method-assign]
    try:
        r = client.post(f"{U}/driver/click", json={"name": "Save", "timeoutS": 1})
        assert r.status_code == 503 and r.json()["because"] == "timeout"
    finally:
        fake.control = slow  # type: ignore[method-assign]


def test_mcp_driver_tools() -> None:
    """console_find / click / type / toggle / pick / scroll / menu / elements: same names and frame as REST."""
    reset()

    def run(body: dict[str, Any]) -> dict[str, Any]:
        if body.get("verb") == "driver":
            return api.driver(str(body["driverVerb"]), {k: v for k, v in body.items() if k not in ("verb", "driverVerb")}, "mcp")
        return api.command(body, "mcp")

    srv = mcp_server.build_server(lambda op, **a: {}, console=lambda c: {"ok": True}, console_control=run)
    tools = {t.name: t for t in asyncio.run(srv.list_tools())}
    for name in ("console_find", "console_click", "console_type", "console_toggle", "console_pick", "console_scroll", "console_menu", "console_elements"):
        assert name in tools and name in mcp_server.CONSOLE_CONTROL_TOOLS, name
    assert tools["console_find"].annotations.read_only_hint is True and tools["console_click"].annotations.read_only_hint is not True

    def call(name: str, args: dict[str, Any]) -> Any:
        return asyncio.run(srv.call_tool(name, args))

    for name, args, want in [
        ("console_find", {"query": "save", "within": "dialog"}, {"verb": "find", "query": {"name": "save", "in": "dialog"}}),
        ("console_click", {"query": "Save", "nth": 2}, {"verb": "click", "query": {"name": "Save", "nth": 2}}),
        ("console_type", {"query": "Build name", "value": "x", "submit": True}, {"verb": "type", "value": "x", "options": {"clear": True, "submit": True}}),
        ("console_toggle", {"query": "Dark mode", "value": "off"}, {"verb": "toggle", "value": False}),
        ("console_pick", {"query": "Model", "value": "Opus"}, {"verb": "pick", "value": "Opus"}),
        ("console_scroll", {"dir": "bottom"}, {"verb": "scroll", "scroll": {"dir": "bottom"}}),
        ("console_menu", {"query": "Builds", "menu": "context"}, {"verb": "open-menu", "options": {"menu": "context"}}),
        ("console_elements", {"within": "toolbar"}, {"verb": "elements", "in": "toolbar"}),
    ]:
        call(name, args)
        got = fake.sent[-1]
        assert got["$axf"] == "ui-driver@1", name
        for k, v in want.items():
            assert got.get(k) == v, (name, k, got)
    n = len(fake.sent)
    res = call("console_click", {"query": "Approve"})
    assert len(fake.sent) == n, "approve never reaches the console over MCP either"
    del res


def test_open_by_name() -> None:
    """Any plugin or screen by display name or alias: exact wins, a plugin's own screen beats a namesake, ambiguity is
    reported with candidates, nothing gives nearest; REST /resolve + /open-by-name and voice "open <name>" agree."""
    reset()
    r = cc.resolve_name("Pipeline Autofixer")
    assert r["ok"] and r["address"] == "view:pipeline-autofixer" and r["matchedBy"] == "exact", r
    assert cc.resolve_name("autofixer")["address"] == "view:pipeline-autofixer", "a keyword alias"
    assert cc.resolve_name("the build orchestrator screen")["address"] == "view:build-orchestrator", "noise words; the plugin's own screen"
    assert cc.resolve_name("plugins")["address"] == "view:settings/tab:settings.tabs=plugins", "an exact name beats words in a higher tier"
    amb = cc.resolve_name("approval")
    assert amb["ok"] is False and amb["code"] == "ambiguous" and len(amb["candidates"]) >= 2, amb
    assert cc.resolve_name("zzqqxx")["code"] == "not_found"
    j = client.get(f"{U}/resolve", params={"name": "fixer watch"}).json()
    assert j["ok"] and j["address"] == "view:fixer-watch"
    assert client.get(f"{U}/resolve", params={"name": "approval"}).status_code == 409
    r2 = client.post(f"{U}/open-by-name", json={"name": "pipeline autofixer"})
    assert r2.status_code == 200 and fake.sent[-1] == {**fake.sent[-1], "verb": "focus", "address": "view:pipeline-autofixer"} and r2.json()["resolved"]["label"] == "Pipeline Autofixer"
    n = len(fake.sent)
    assert client.post(f"{U}/open-by-name", json={"name": "approval"}).status_code == 409 and len(fake.sent) == n, "ambiguous: nothing opened"
    v = client.post(f"{U}/voice", json={"text": "open the pipeline autofixer"}).json()
    assert v["ok"] and fake.sent[-1]["address"] == "view:pipeline-autofixer" and v["say"].startswith("Opened"), v
    v = client.post(f"{U}/voice", json={"text": "open approval"}).json()
    assert v["code"] == "ambiguous" and v["say"].startswith("Which one"), v


# ---------------------------------------------------------------------- confirm tokens: one yes deletes one item or a whole list

DELETE = "function:snapshots.delete"


def press_do(address: str = DELETE, **more: Any) -> Any:
    return client.post(f"{U}/do", json={"verb": "press", "address": address, **more})


def ran(n: int) -> list[dict[str, Any]]:
    """The presses that reached the console since `n` commands were sent."""
    return [c for c in fake.sent[n:] if c["verb"] == "press"]


def test_single_delete_runs_after_one_yes() -> None:
    reset()
    r = press_do()
    j = r.json()
    assert r.status_code == 409 and j["code"] == "confirmation_required" and j["policy"]["tag"] == "confirm"
    assert isinstance(j["confirm"], str) and j["confirm"].startswith("cc1.") and j["targets"] == [{"address": DELETE}] and j["expiresInS"] == cc.CONFIRM_TTL_S
    assert not ran(0), "nothing is pressed before the yes"
    r = press_do(confirm=j["confirm"])
    assert r.status_code == 200 and r.json()["ok"] and len(ran(0)) == 1 and fake.sent[-1]["address"] == DELETE
    assert press_do(confirm=j["confirm"]).status_code == 200, "the same press again inside the ten minutes needs no second yes"


def test_a_bare_true_is_not_a_yes() -> None:
    reset()
    for bad in (True, "true", "required", "yes"):
        r = press_do(confirm=bad)
        assert r.status_code == 409 and r.json()["code"] == "confirmation_required" and r.json()["confirm"].startswith("cc1."), bad
    assert not ran(0)


def test_wrong_token() -> None:
    reset()
    good = press_do().json()["confirm"]
    head, body, sig = good.split(".")
    forged = f"{head}.{body}.{'0' * len(sig)}"
    for bad in (forged, good[:-1], "cc1.e30.abc", "not-a-token"):
        r = press_do(confirm=bad)
        j = r.json()
        assert r.status_code == 409 and j["code"] == "confirmation_required" and j["confirmRefused"] == "wrong", bad
        assert j["confirm"] != bad and "not valid" in j["message"]
    assert not ran(0), "a wrong token presses nothing"


def test_expired_token() -> None:
    reset()
    now = time.time()
    old = cc.confirm_token([cc.confirm_key(DELETE)], now - cc.CONFIRM_TTL_S - 1)
    assert cc.confirm_check(old, cc.confirm_key(DELETE)) == "expired"
    r = press_do(confirm=old)
    j = r.json()
    assert r.status_code == 409 and j["confirmRefused"] == "expired" and "expired" in j["message"] and not ran(0)
    assert press_do(confirm=j["confirm"]).status_code == 200, "the fresh token it answers with works"
    fresh = cc.confirm_token([cc.confirm_key(DELETE)], now)
    assert cc.confirm_check(fresh, cc.confirm_key(DELETE), now + cc.CONFIRM_TTL_S - 1) == ""
    assert cc.confirm_check(fresh, cc.confirm_key(DELETE), now + cc.CONFIRM_TTL_S) == "expired"


def test_list_delete_in_one_press_do() -> None:
    """A delete button pressed with a list of records: one token for exactly that list."""
    reset()
    ids = ["snap-1", "snap-2", "snap-3"]
    j = press_do(value=ids).json()
    assert j["code"] == "confirmation_required" and j["targets"] == [{"address": DELETE, "value": ids}]
    r = press_do(value=ids, confirm=j["confirm"])
    assert r.status_code == 200 and fake.sent[-1]["value"] == ids and len(ran(0)) == 1
    n = len(fake.sent)
    for other in (["snap-1", "snap-2"], ["snap-1", "snap-2", "snap-3", "snap-4"], "snap-9", None):
        r = press_do(confirm=j["confirm"], **({"value": other} if other is not None else {}))
        assert r.status_code == 409 and r.json()["confirmRefused"] == "other-target", other
    assert not ran(n), "the token deletes no other list"


def test_list_delete_over_several_presses() -> None:
    """Several delete presses named up front: one token, one yes, each press runs with it."""
    reset()
    rows = [f"grid:snapshots/row:s{i}/button:delete" for i in (1, 2, 3)]
    j = press_do(rows[0], options={"targets": rows}).json()
    assert j["code"] == "confirmation_required" and [t["address"] for t in j["targets"]] == rows
    assert "2 more" in j["message"] and not ran(0)
    for a in rows:
        assert press_do(a, confirm=j["confirm"]).status_code == 200, a
    assert [c["address"] for c in ran(0)] == rows
    # {address, value} entries, and the pressed target is always covered even when the list leaves it out
    j = press_do(DELETE, value="a", options={"targets": [{"address": DELETE, "value": "b"}, rows[0]]}).json()
    assert j["targets"] == [{"address": DELETE, "value": "a"}, {"address": DELETE, "value": "b"}, {"address": rows[0]}]
    assert press_do(DELETE, value="b", confirm=j["confirm"]).status_code == 200
    assert press_do(DELETE, value="c", confirm=j["confirm"]).json()["confirmRefused"] == "other-target"
    assert press_do(DELETE, options={"targets": "all"}).status_code == 400, "a list that is not a list is invalid"
    assert press_do(DELETE, options={"targets": [f"button:delete-{i}" for i in range(cc.CONFIRM_MAX_TARGETS + 1)]}).status_code == 400


def test_token_reused_for_other_targets() -> None:
    reset()
    rows = [f"grid:snapshots/row:s{i}/button:delete" for i in (1, 2)]
    token = press_do(rows[0], options={"targets": rows}).json()["confirm"]
    n = len(fake.sent)
    for other in ("grid:snapshots/row:s3/button:delete", DELETE, "function:builds.purge", "grid:plans/row:s1/button:delete"):
        r = press_do(other, confirm=token)
        j = r.json()
        assert r.status_code == 409 and j["code"] == "confirmation_required" and j["confirmRefused"] == "other-target", other
        assert j["targets"] == [{"address": other}] and "other targets" in j["message"]
    assert not ran(n), "a token for one list deletes nothing else"
    assert press_do(rows[1], confirm=token).status_code == 200, "and it still covers its own"


def test_decisions_and_owner_settings_stay_non_commands() -> None:
    reset()
    token = press_do().json()["confirm"]
    for a in ("function:approvals.approve", "function:approvals.deny"):
        for confirm in (None, True, token, cc.confirm_token([cc.confirm_key(a)])):
            r = press_do(a, **({"confirm": confirm} if confirm is not None else {}))
            assert r.status_code == 403 and r.json()["personOnly"] is True and r.json()["policy"]["tag"] == "person", (a, confirm)
    r = press_do(DELETE, options={"targets": ["function:approvals.approve"]})
    assert r.status_code == 403 and r.json()["personOnly"] is True, "a decision can't ride in a delete list"
    owner = next((s for s in cc.inventory().get("settings", []) if s.get("personOnly")), None)
    if owner is not None:
        r = client.post(f"{U}/do", json={"verb": "set", "address": owner["address"], "value": True, "confirm": token})
        assert r.status_code == 403 and r.json()["personOnly"] is True, "a confirm token never sets an owner-only setting"
    assert not ran(0)


def test_toolbar_press_route_takes_the_token() -> None:
    reset()
    tb = next((t for t in cc.inventory().get("toolbars", []) or [] if t.get("id")), None)
    if tb is None:
        return
    r = client.post(f"{U}/toolbars/{tb['id']}/press", json={"button": "delete"})
    if r.status_code != 409:
        return  # this inventory has no destructive toolbar button under that id
    j = r.json()
    assert client.post(f"{U}/toolbars/{tb['id']}/press", json={"button": "delete", "confirm": True}).status_code == 409
    assert client.post(f"{U}/toolbars/{tb['id']}/press", json={"button": "delete", "confirm": j["confirm"]}).status_code == 200


def _console_commands() -> Any:
    """The Console commands plugin's server part (the control@1 console domain control_act lands in)."""
    f = HERE.parents[1] / "plugins" / "console-commands" / "server" / "__init__.py"
    spec = importlib.util.spec_from_file_location("console_commands_server_under_test", f)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_mcp_control_act_passes_the_token_on() -> None:
    reset()
    ccs = _console_commands()
    seen: list[dict[str, Any]] = []

    def control(command: dict[str, Any]) -> dict[str, Any]:
        seen.append(command)
        fn = {"console.control": ccs.control_target, "console.toolbars": ccs.toolbars_target}[command["target"]]
        return fn(command, ["*"], str(command.get("by") or "mcp"), api.OWNER)

    def run(body: dict[str, Any]) -> dict[str, Any]:
        return api.command(body, "mcp")

    srv = mcp_server.build_server(lambda op, **a: {}, control=control, console=lambda c: {"ok": True}, console_control=run)
    tools = {t.name: t for t in asyncio.run(srv.list_tools())}
    schema = getattr(tools["control_act"], "input_schema", None) or getattr(tools["control_act"], "inputSchema", None) or {}
    assert "confirm" in schema["properties"], "control_act takes the confirm token"

    def call(name: str, args: dict[str, Any]) -> dict[str, Any]:
        res = asyncio.run(srv.call_tool(name, args))
        if isinstance(res, tuple):  # (content, structured) on older SDKs
            res = res[1]
        if isinstance(res, dict):
            return res.get("result", res)
        if getattr(res, "structured_content", None):
            sc = res.structured_content
            return sc.get("result", sc)
        return json.loads(res.content[0].text)

    act = {"target": "console.control", "path": DELETE, "action": "press"}
    # a single delete: the first call answers the token (returned, not raised), the second runs
    first = call("control_act", {**act, "input": {"value": "snap-1", "confirm": False}})
    assert first["ok"] is False and first["code"] == "confirmation_required" and first["confirm"].startswith("cc1."), first
    assert first["targets"] == [{"address": DELETE, "value": "snap-1"}] and not ran(0)
    done = call("control_act", {**act, "input": {"value": "snap-1", "confirm": False}, "confirm": first["confirm"]})
    assert done["ok"] is True and seen[-1]["confirm"] == first["confirm"] and len(ran(0)) == 1 and fake.sent[-1]["value"] == "snap-1"
    # input.confirm=true is not a yes, and the token does not delete another record
    assert call("control_act", {**act, "input": {"value": "snap-1", "confirm": True}})["code"] == "confirmation_required"
    other = call("control_act", {**act, "input": {"value": "snap-2", "confirm": False}, "confirm": first["confirm"]})
    assert other["code"] == "confirmation_required" and other["data"]["confirmRefused"] == "other-target" and len(ran(0)) == 1
    # a list: every press named on the first call, one token, one yes
    rows = [f"grid:snapshots/row:s{i}/button:delete" for i in (1, 2, 3)]
    n = len(fake.sent)
    ask = call("control_act", {"target": "console.control", "path": rows[0], "action": "press", "input": {"value": None, "confirm": False, "options": {"targets": rows}}})
    assert ask["code"] == "confirmation_required" and [t["address"] for t in ask["targets"]] == rows and not ran(n)
    for a in rows:
        assert call("control_act", {"target": "console.control", "path": a, "action": "press", "input": {"value": None, "confirm": False}, "confirm": ask["confirm"]})["ok"] is True, a
    assert [c["address"] for c in ran(n)] == rows
    # approve / deny stay refused whatever is sent
    try:
        call("control_act", {"target": "console.control", "path": "function:approvals.approve", "action": "press", "input": {"value": None, "confirm": True}, "confirm": ask["confirm"]})
        raise AssertionError("an approve press must be refused")
    except AssertionError:
        raise
    except Exception as e:  # noqa: BLE001 — the SDK's ToolError
        assert "denied" in str(e), e
    # the direct console_control_do tool takes the same token
    d = call("console_control_do", {"verb": "press", "address": DELETE, "targets": [rows[0]]})
    assert d["code"] == "confirmation_required" and len(d["targets"]) == 2
    assert call("console_control_do", {"verb": "press", "address": DELETE, "confirm": d["confirm"]})["ok"] is True
    assert call("console_control_do", {"verb": "press", "address": rows[0], "confirm": d["confirm"]})["ok"] is True
    assert call("console_control_do", {"verb": "press", "address": rows[1], "confirm": d["confirm"]})["code"] == "confirmation_required"


if __name__ == "__main__":
    n = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            n += 1
    print(f"✓ console-control server — {n} tests (REST, guards, plugins, voice, MCP)")
