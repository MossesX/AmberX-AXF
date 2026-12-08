"""One build from a selection, through the server: the body checks, the CLI call and how its answers map to HTTP.

  python3 apps/console-web/plugins/plan-studio-2/server/test_selection_routes.py

The CLI is a fake (AXF_PLAN_SELECTION_CLI) that echoes the arguments it was given, so the argv contract is checked
without the real one: preview|create --plan <id> (--items a,b,c | --whole) [--title ...] --said ... [--force] --json.
"""
from __future__ import annotations

import asyncio
import json
import os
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

n = 0

FAKE_CLI = r"""
const argv = process.argv.slice(2);
const val = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const said = val('--said') || '';
if (process.env.AXF_APPROVER) { console.log(JSON.stringify({ ok: false, error: 'approver leaked' })); process.exit(1); }
if (said === 'refuse') { console.log(JSON.stringify({ ok: false, error: 'Step s9 is already in a build.', field: 'itemIds' })); process.exit(2); }
if (said === 'crash') { console.error('TypeError: boom'); process.exit(1); }
if (said === 'garbage') { console.log('not json'); process.exit(0); }
if (said === 'two-plain') { console.log('nope'); process.exit(2); }
console.log('a log line first');
console.log(JSON.stringify({ ok: true, buildId: 'sel-' + val('--plan'), title: val('--title') || 'Untitled', sources: (val('--items') || 'whole').split(','), argv }));
"""


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1


class Req:
    def __init__(self, body: object = None, raw: bytes | None = None):
        self.state = SimpleNamespace(axf_user=SimpleNamespace(name="Brett", via="token", admin=False))
        self.headers: dict[str, str] = {}
        self._body = raw if raw is not None else json.dumps({} if body is None else body).encode()

    async def body(self) -> bytes:
        return self._body


def call(fn, body: object = None, raw: bytes | None = None) -> tuple[int, dict | str, str]:
    try:
        return 200, asyncio.run(fn(Req(body, raw))), ""
    except HTTPException as e:
        return e.status_code, str(e.detail), (e.headers or {}).get("X-Field", "")


with tempfile.TemporaryDirectory() as d:
    tmp = Path(d)
    (tmp / "fake-cli.mjs").write_text(FAKE_CLI)
    os.environ.update(AXF_PLAN_SELECTION_CLI=str(tmp / "fake-cli.mjs"), AXF_PLAN_TREE_DIR=str(tmp / "tree"), AXF_APPROVER="someone", AXF_APPROVER_VIA="console")
    ps = import_module(f"{HERE.parent.name}.server")
    sel = ps.selection_routes

    paths = {r.path: r.methods for r in ps.router.routes}
    check(paths.get("/selection/preview") == {"POST"} and paths.get("/selection/build") == {"POST"}, "both routes are on the plugin's router, POST only")

    # success: the CLI's JSON comes back as it is, and the arguments follow the contract
    code, res, _ = call(sel.selection_build, {"planId": "p1", "itemIds": ["a", "b", "a", "c"], "title": "Ship; rm -rf $HOME", "said": "build `these` three", "force": True})
    check(code == 200 and res["ok"] and res["buildId"] == "sel-p1" and res["sources"] == ["a", "b", "c"], f"build: the CLI's JSON is returned: {res}")
    check(res["argv"] == ["create", "--plan", "p1", "--items", "a,b,c", "--title", "Ship; rm -rf $HOME", "--said", "build `these` three", "--force", "--json"], f"build: create with an argv list, shell characters untouched: {res['argv']}")
    code, res, _ = call(sel.selection_preview, {"planId": "p1", "whole": True})
    check(code == 200 and res["argv"] == ["preview", "--plan", "p1", "--whole", "--json"], f"preview of the whole plan needs no said: {res}")
    code, res, _ = call(sel.selection_preview, {"planId": "p1", "whole": True, "itemIds": ["a"], "said": "all of it"})
    check(code == 200 and res["argv"] == ["preview", "--plan", "p1", "--whole", "--said", "all of it", "--json"], "whole wins over itemIds; said is passed on when given")

    # the body checks: 422, the field named
    for fn in (sel.selection_preview, sel.selection_build):
        code, why, field = call(fn, {"planId": "p1", "itemIds": [], "said": "x"})
        check(code == 422 and field == "itemIds" and "itemIds" in why, f"an empty selection is a 422 naming itemIds: {code} {why}")
        code, why, field = call(fn, {"planId": "p1", "said": "x"})
        check(code == 422 and field == "itemIds", "no itemIds and no whole is a 422 naming itemIds")
        code, why, field = call(fn, {"itemIds": ["a"], "said": "x"})
        check(code == 422 and field == "planId" and "planId" in why, "a missing planId is a 422 naming planId")
        for bad in (["a,b"], ["--force"], [""], [7], "a"):
            code, why, field = call(fn, {"planId": "p1", "itemIds": bad, "said": "x"})
            check(code == 422 and field == "itemIds", f"itemIds {bad!r} is refused (422)")
        code, why, field = call(fn, {"planId": "--whole", "itemIds": ["a"], "said": "x"})
        check(code == 422 and field == "planId", "a planId that reads as a flag is refused (422)")
        code, why, field = call(fn, {"planId": "p1", "whole": "yes", "said": "x"})
        check(code == 422 and field == "whole", "whole must be a boolean (422)")
        code, why, field = call(fn, {"planId": "p1", "whole": True, "said": "x", "force": 1})
        check(code == 422 and field == "force", "force must be a boolean (422)")
        code, why, field = call(fn, {"planId": "p1", "whole": True, "said": "x", "title": "t" * 201})
        check(code == 422 and field == "title", "a title that is too long is refused (422)")
        code, why, _ = call(fn, raw=b"[1]")
        check(code == 400, "a body that is not a JSON object is a 400")
    for said in (None, "", "   ", 5):
        code, why, field = call(sel.selection_build, {"planId": "p1", "itemIds": ["a"], "said": said})
        check(code == 422 and field == "said" and "said" in why, f"build without said ({said!r}) is a 422 naming said: {code} {why}")

    # the CLI's answers
    code, why, field = call(sel.selection_build, {"planId": "p1", "itemIds": ["s9"], "said": "refuse"})
    check(code == 422 and why == "Step s9 is already in a build." and field == "itemIds", f"exit 2 is a 422 with the CLI's error and field: {code} {why} {field}")
    code, why, _ = call(sel.selection_build, {"planId": "p1", "itemIds": ["a"], "said": "crash"})
    check(code == 502 and "exit 1" in why and "boom" in why, f"a CLI crash is a 502: {code} {why}")
    code, why, _ = call(sel.selection_build, {"planId": "p1", "itemIds": ["a"], "said": "garbage"})
    check(code == 502, "exit 0 without the CLI's JSON is a 502")
    code, why, _ = call(sel.selection_build, {"planId": "p1", "itemIds": ["a"], "said": "two-plain"})
    check(code == 502, "exit 2 without the CLI's refusal JSON is a 502")
    os.environ["AXF_PLAN_SELECTION_CLI"] = str(tmp / "missing.mjs")
    code, why, _ = call(sel.selection_preview, {"planId": "p1", "whole": True})
    check(code == 502, "a CLI that is not there is a 502")

print(f"plan-studio-2 selection routes: {n} checks passed")
