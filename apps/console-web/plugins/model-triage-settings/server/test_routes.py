"""Model triage settings routes on scratch stores: reads, Brett-only writes, the pins follow the mode.

    python apps/console-web/plugins/model-triage-settings/server/test_routes.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
TMP = Path(tempfile.mkdtemp(prefix="mt-routes-"))
os.environ.update(
    AXF_BUILDS_STORE=str(TMP / "store.json"), AXF_BUILDS_LIVE="0", AXF_BUILD_HOOKS="off", AXF_BUILDS_EXPORT="0", AXF_DATA_DIR="off", AXF_SHIPPED="off",
    AXF_MODEL_TRIAGE_DIR=str(TMP / "gate"), AXF_MODEL_TRIAGE_SETTINGS_DIR=str(TMP / "settings"), AXF_CLAUDE_SETTINGS_FILE=str(TMP / "no-claude-settings.json"),
)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

spec = importlib.util.spec_from_file_location("model_triage_plugin", HERE / "__init__.py", submodule_search_locations=[str(HERE)])
plugin = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
sys.modules["model_triage_plugin"] = plugin
spec.loader.exec_module(plugin)  # type: ignore[union-attr]

# one build in the scratch store
seed = """
const BS = await import(process.env.MT_BS); const core = await import(process.env.MT_CORE);
BS.withStore((st) => { st.builds.push(core.normBuild({ id: 'mt-build', title: 'Model triage test', status: 'building', steps: [{ id: 's1', title: 'Engine', model: 'Fable' }, { id: 's2', title: 'Button', model: 'Opus' }] })); return st; }, { by: 'test', action: 'seed' });
"""
os.environ.update(MT_BS=str(ROOT / "framework/cli/builds-store.mjs"), MT_CORE=str(ROOT / "framework/plan/builds-store-core.mjs"))
subprocess.run(["node", "--input-type=module", "-e", seed], check=True, cwd=ROOT)

USER: dict[str, object] = {"user": None}
app = FastAPI()


@app.middleware("http")
async def as_user(request, call_next):  # type: ignore[no-untyped-def]
    request.state.axf_user = USER["user"]
    return await call_next(request)


app.include_router(plugin.router, prefix="/api/plugins/model-triage-settings")
c = TestClient(app)
B = "/api/plugins/model-triage-settings"
BRETT = SimpleNamespace(name="brett", admin=True)
passed = 0


def ok(cond: bool, what: str) -> None:
    global passed
    if not cond:
        raise AssertionError(what)
    passed += 1
    print(f"  ✓ {what}")


def pin_of(step: str) -> str:
    out = subprocess.run(["node", "--input-type=module", "-e", "const BS = await import(process.env.MT_BS); console.log(JSON.stringify(BS.readBuild('mt-build')))"],
                         check=True, cwd=ROOT, capture_output=True, text=True).stdout
    return next((s.get("pin") or "") for s in json.loads(out)["steps"] if s["id"] == step)


r = c.get(f"{B}/settings").json()
ok(r["ok"] and r["mode"] == "automatic" and r["canChange"] is False, "GET settings: automatic until changed; the console token cannot change it")
ok(len(r["gate"]["rules"]) >= 10 and [g["id"] for g in r["groups"]][:3] == ["fixes", "shape", "judgement"], "… with the gate's rules and their groups")
t = c.get(f"{B}/tree").json()
ok(any(b["id"] == "mt-build" and b["stepCount"] == 2 for b in t["builds"]), "GET tree: the open build with its step count")
ok(c.get(f"{B}/build/mt-build").json()["rows"][1]["id"] == "s2", "GET build/<id>: its steps")
ok(c.get(f"{B}/build/nope").status_code == 404, "an unknown build is 404")

ok(c.post(f"{B}/settings", json={"mode": "manual"}).status_code == 403, "POST settings: the console token alone is refused (Brett's click only)")
ok(c.post(f"{B}/pick", json={"build": "mt-build", "step": "s2", "model": "fable"}).status_code == 403, "POST pick: the same")
USER["user"] = BRETT
ok(c.get(f"{B}/settings").json()["canChange"] is True, "signed in as Brett: canChange")
ok(c.post(f"{B}/settings", json={"mode": "sideways"}).status_code == 400, "a bad mode is 400")
ok(c.post(f"{B}/pick", json={"build": "mt-build", "step": "s2", "model": "sonnet"}).status_code == 400, "a Sonnet pick is 400 (Opus or Fable only)")
r = c.post(f"{B}/pick", json={"build": "mt-build", "step": "s2", "model": "fable"}).json()
ok(r["ok"] and r["pick"] == "fable" and pin_of("s2") == "", "automatic: the pick is kept, nothing is pinned")
r = c.post(f"{B}/settings", json={"mode": "manual"}).json()
ok(r["ok"] and r["mode"] == "manual" and pin_of("s2") == "Fable", "manual: Brett's pick stands (pinned on the step)")
r = c.post(f"{B}/settings", json={"input": {"mode": "automatic"}, "by": "mcp:test"}).json()
ok(r["ok"] and pin_of("s2") == "", "automatic again: the pin comes off (the plugin-commands body shape works)")
USER["user"] = None
ok(c.post(f"{B}/rule", json={"id": "size", "enabled": False}).json()["rule"]["enabled"] is False, "POST rule: one gate rule edit")
ok(c.post(f"{B}/rule", json={"id": "size", "model": "haiku"}).status_code == 400, "a rule sends work to Opus or Fable only")
ok(c.post(f"{B}/rule", json={"id": "size"}).status_code == 400, "a rule edit with nothing to change is 400")
print(f"\n{passed} passed")
