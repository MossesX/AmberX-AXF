"""Rejected builds (build-id@1): the list is a read; un-reject is Brett's own signed-in console only.

  python3 apps/console-web/plugins/build-orchestrator/server/test_rejected.py

GET /rejected answers the builds the intake gate refused, each with its reason. POST /rejected/unreject {key, confirm}
takes the request only from a signed-in hub admin's session with no agent header: the console token (what REST commands,
MCP, the CLI, voice and every session hold), a non-admin and a request naming an agent get 403 and the build stays
rejected. Runs the real CLIs against a scratch builds store and records folder.
"""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import tempfile
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
sys.path.insert(0, str(ROOT / "apps/console-web/server"))
sys.path.insert(0, str(HERE.parent.parent))

from fastapi import HTTPException  # noqa: E402

AGENT_ENV = ("CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "AI_AGENT", "AXF_SURFACE", "AXF_SESSION", "AXF_APPROVER", "AXF_APPROVER_VIA", "AXF_BUILD_ID", "AXF_ACTOR")
n = 0


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1


class Req:
    def __init__(self, via: str, body: dict | None = None, admin: bool = True, headers: dict[str, str] | None = None):
        self.state = SimpleNamespace(axf_user=SimpleNamespace(name="Brett", via=via, admin=admin))
        self.headers = {k.lower(): v for k, v in (headers or {}).items()}
        self._body = json.dumps(body or {}).encode()

    async def body(self) -> bytes:
        return self._body

    async def json(self) -> dict:
        return json.loads(self._body)


def call(fn, req: Req) -> tuple[int, dict | str]:
    try:
        r = fn(req)
        return 200, asyncio.run(r) if asyncio.iscoroutine(r) else r
    except HTTPException as e:
        return e.status_code, str(e.detail)


SEED = """
import * as io from './framework/cli/builds-store.mjs'; import * as c from './framework/plan/builds-store-core.mjs'; import * as g from './framework/cli/build-gate.mjs';
io.withStore((s) => { s.builds.push(c.normBuild({ id: 'older', title: 'Older', steps: [] })); return s; }, { by: 'test' });
io.migrateBuildIdNow('test');
io.withStore((s) => { s.builds.push(c.normBuild({ id: 'made-up', title: 'Made up', steps: [] })); return s; }, { by: 'test' });
console.log(JSON.stringify(g.runGate()));
"""

with tempfile.TemporaryDirectory() as d:
    for k in AGENT_ENV:
        os.environ.pop(k, None)
    store = Path(d) / "store.json"
    os.environ.update(AXF_BUILDS_STORE=str(store), AXF_BUILDS_LIVE="0", AXF_BUILD_HOOKS="off", AXF_BUILDS_EXPORT="0", AXF_DATA_DIR="off", AXF_SHIPPED="off",
                      AXF_CREW_SAY="off", AXF_PIPELINE_DIR=str(Path(d) / "pipeline"), AXF_PIPELINE_CONSOLE="off")
    seeded = subprocess.run(["node", "--input-type=module", "-e", SEED], cwd=ROOT, capture_output=True, text=True, timeout=120)
    check(seeded.returncode == 0 and '"made-up"' in seeded.stdout, f"the gate rejected the build nobody made: {seeded.stderr[-300:]}")
    srv = import_module("build-orchestrator.server")

    def status(bid: str) -> str:
        return next(b for b in json.loads(store.read_text())["builds"] if b["id"] == bid)["status"]

    # the list: a read for anyone holding the console token; it says whether THIS request may un-reject
    code, res = call(srv.rejected_list, Req("token"))
    check(code == 200 and [r["key"] for r in res["rejected"]] == ["made-up"] and res["canUnreject"] is False, "GET /rejected: the rejected build, canUnreject false for the token")
    r0 = res["rejected"][0]
    check(r0["reason"] == "not-from-plan-studio" and r0["line"].startswith("Rejected: Its build ID was not made by Plan Studio"), "each row carries its reason and plain line")
    check(call(srv.rejected_list, Req("session"))[1]["canUnreject"] is True, "canUnreject true for Brett's own session")

    # un-reject: everything but Brett's own click is 403 and changes nothing
    body = {"key": "made-up", "confirm": True}
    for name, req in (("the console token", Req("token", body)), ("a non-admin session", Req("session", body, admin=False)),
                      ("a request naming a session", Req("session", body, headers={"X-Axhub-Session": "claude-123"}))):
        code, res = call(srv.rejected_unreject, req)
        check(code == 403 and "own decision" in str(res), f"un-reject is refused for {name}")
        check(status("made-up") == "rejected", f"still rejected after {name} tried")
    code, res = call(srv.rejected_unreject, Req("session", {"key": "made-up"}))
    check(code == 400 and "confirm" in str(res) and status("made-up") == "rejected", "un-reject needs confirm: true")
    code, res = call(srv.rejected_unreject, Req("session", {"key": "no-such-build", "confirm": True}))
    check(code == 404, f"an unknown key is 404 ({code}: {res})")
    code, res = call(srv.rejected_unreject, Req("session", body))
    check(code == 200 and res["ok"] and res["id"] == "made-up" and res["to"] == "pending", f"Brett's own click un-rejects it ({code}: {res})")
    check(status("made-up") == "pending", "the build is back in pending")
    rec = json.loads((Path(d) / "build-ids" / "made-up.json").read_text())
    check(rec["origin"] == "approved" and rec["by"] == "Brett", "his word is the record: origin approved, by Brett")
    check(call(srv.rejected_list, Req("token"))[1]["rejected"] == [], "nothing is rejected any more")

print(f"rejected builds api: {n} checks passed")
