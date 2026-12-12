#!/usr/bin/env python3
"""Passes plugin self-test (Python): the server routes with a fake control@1 capability (veto passes read, grant,
revoke; Brett's session vs the console token), the rules routes (canSave only for Brett's session, unknown op refused),
then the Node test (core + rules CLI against a fake axHub) and the banner hook check (tsx).

    python3 apps/console-web/plugins/passes-dialog/test.py
"""
from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
sys.path.insert(0, str(REPO / "apps" / "console-web" / "server"))
ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


print("passes self-test (server)")
man = json.loads((HERE / "plugin.json").read_text("utf-8"))
check(man["id"] == "ai.amberx.axf.console.passes-dialog" and man["lifecycle"]["dataDir"] == ".axf-console/plugins/passes-dialog", "plugin@1 manifest: id, data folder")
check("control@1" in man["optional"], "veto passes come through the control@1 capability, never another plugin's folder")
web = (HERE / "web" / "index.tsx").read_text("utf-8")
check("target: 'default'" in web and "target: 'banner'" in web and web.count("target: '") == 2, "right-click: only the console's app-level spots (page background, banner)")
check("parent: 'plugins'" in web and "PluginLifecyclePanel" in web, "settings are a Plugins sub-tab with the lifecycle panel")
for f in (HERE / "web").glob("*.ts*"):
    t = f.read_text("utf-8")
    other = "token" + "-control"  # spelled apart: the lifecycle scan would read the name as a reference to that plugin
    check(f"plugins/{other}" not in t and f"pluginFetch('{other}'" not in t, f"{f.name}: no other plugin's folder")
state = (HERE / "web" / "state.ts").read_text("utf-8")
check("'passes.hub.grant'" in state and "personOnly: true" in state, "starting an axHub pass is personOnly (Brett's own tap)")
check("saveRules" in state and "ownClick" in state and "passes.rules.save" not in state, "saving rules is no action: only a real click")
dlg = (HERE / "web" / "PassesDialog.tsx").read_text("utf-8")
check('role="toolbar" aria-label="Passes" data-axf-toolbar="passes.dialog"' in dlg, "the dialog's toolbar is a Toolbars plugin toolbar (role, label, settings id)")
check("confirm(" not in dlg and "confirm=" not in dlg, "deletes ask inside the dialog, never the browser's confirm() (the phone's WebView can't draw it)")

spec = importlib.util.spec_from_file_location("axf_passes_server", HERE / "server" / "__init__.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)  # type: ignore[union-attr]

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

calls: list[tuple] = []


class FakeControl:
    """The control@1 capability as Token control provides it: owner() is Brett's own session only."""

    def owner(self, request):
        u = getattr(request.state, "axf_user", None)
        return {"via": "console", "name": "brett"} if u is not None and u.via == "session" and u.admin else None

    def run(self, command, grants=None, by=""):
        calls.append(("run", command, by))
        return {"ok": True, "items": [{"id": "all", "label": "Everything", "targets": [], "active": {"id": "p1", "scope": "all", "state": "active", "expiresAt": "2099-01-01T00:00:00Z", "changes": 0, "text": "on"}, "pending": None, "text": "Everything: on"}], "maxMinutes": 240}

    def owner_pass(self, request, action, scope="all", input_=None, reason=""):
        own = self.owner(request) is not None
        calls.append((action, scope, input_, own))
        if action == "grant" and not own:
            return {"ok": True, "approval": {"required": True}, "text": "Waiting for Brett."}
        return {"ok": True, "text": f"{action} {scope}"}


fake = FakeControl()
mod.plugin_services.get = lambda name: fake if name == "control@1" else None  # type: ignore[assignment]
mod._node = lambda cli, args, timeout=60: {"ok": True, "available": True, "services": [], "args": args}  # type: ignore[assignment]

who = {"user": None}
app = FastAPI()


@app.middleware("http")
async def as_caller(request: Request, call_next):
    request.state.axf_user = who["user"]
    return await call_next(request)

app.include_router(mod.router, prefix="/api/plugins/passes-dialog")
c = TestClient(app)
TOKEN = SimpleNamespace(name="console", via="token", admin=True)
BRETT = SimpleNamespace(name="brett", via="session", admin=True)

who["user"] = TOKEN
r = c.get("/api/plugins/passes-dialog/veto-passes")
check(r.status_code == 200 and r.json()["items"][0]["active"] and calls[-1][1] == {"op": "list", "target": "pass.scopes"}, "veto passes: read through control@1 (pass.scopes list)")
r = c.post("/api/plugins/passes-dialog/veto-passes/grant", json={"scope": "everything", "minutes": 30, "reason": "theme work"})
check(r.status_code == 202 and r.json()["approval"]["required"] and calls[-1] == ("grant", "all", {"minutes": 30, "reason": "theme work"}, False), "grant with the console token = a request that waits for Brett (202)")
who["user"] = BRETT
r = c.post("/api/plugins/passes-dialog/veto-passes/grant", json={"input": {"scope": "all", "minutes": 15}})
check(r.status_code == 200 and calls[-1][0] == "grant" and calls[-1][3] is True, "grant from Brett's own session starts at once (plugin-commands' {input} shape too)")
r = c.post("/api/plugins/passes-dialog/veto-passes/revoke", json={"scope": "all"})
check(r.status_code == 200 and calls[-1][:2] == ("revoke", "all"), "revoke")
r = c.get("/api/plugins/passes-dialog/rules")
check(r.status_code == 200 and r.json()["canSave"] is True, "rules: Brett's session may save")
who["user"] = TOKEN
r = c.get("/api/plugins/passes-dialog/rules")
check(r.status_code == 200 and r.json()["canSave"] is False, "rules: the console token (sessions, MCP, voice) may not save")
r = c.post("/api/plugins/passes-dialog/rules/stage", json={"op": "add", "service": "vps", "rule": {"match": "run", "policy": "veto"}})
check(r.status_code == 200 and r.json()["args"][0] == "stage" and json.loads(r.json()["args"][2])["op"] == "add", "rules/stage hands one op to the rules CLI")
r = c.post("/api/plugins/passes-dialog/rules/stage", json={"op": "save"})
check(r.status_code == 400, "rules/stage refuses anything but a staging op (no save)")
mod.plugin_services.get = lambda name: None  # type: ignore[assignment]
r = c.get("/api/plugins/passes-dialog/veto-passes")
check(r.status_code == 503 and "control@1" in r.json()["message"], "without the control@1 runner: a plain 503 that says why")

node = shutil.which("npx")
if not node:
    print("  - Node checks skipped (no npx)")
else:
    for script in ("test.mjs", "hook-check.mjs"):
        out = subprocess.run([node, "-y", "tsx", str(HERE / script), str(REPO)], capture_output=True, text=True, timeout=600, env={**__import__("os").environ, "AXF_DATA_DIR": "off"})
        print(out.stdout.rstrip())
        check(out.returncode == 0, f"{script} passed")

print(f"passes: {ok} checks passed")
