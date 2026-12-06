"""The rules list and step pre-flight routes (server/preflight_api.py) with the CLIs stubbed.

  python3 apps/console-web/plugins/build-orchestrator/server/test_preflight_api.py

check-rules.mjs and preflight.mjs are replaced by stubs that print what they were asked (argv) inside the answer the
real ones give, so the routes are shown to shell out with the right arguments and to pass the CLIs' answers through:
GET /check-rules (the whole list, ?paths= → `for <paths>`), GET /preflight/{build}/{step} (status read in the step's
worktree), GET /preflight/{build} (every step; no CLI for a step with nothing to read), POST …/run (202 for a
building step, 409 otherwise or while one runs). Every route has its plugin command. A temp builds store and folders.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
sys.path.insert(0, str(ROOT / "apps/console-web/server"))
TMP = Path(tempfile.mkdtemp(prefix="axf-preflight-api-"))
WT = TMP / "worktrees"
os.environ.update({"AXF_BUILDS_STORE": str(TMP / "store.json"), "AXF_DATA_DIR": "off", "AXF_DATA_URL": "off", "AXF_BUILDS_LIVE": "0", "AXF_BUILDS_EXPORT": "0",
                   "AXF_BUILD_HOOKS": "off", "AXF_PIPELINE_WORKTREES": str(WT), "AXF_PREFLIGHT_LOG_DIR": str(TMP / "logs")})
GREEN = {"state": "green", "at": "2026-12-05T22:00:00.000Z", "head": "abc123", "changed": 2, "checks": [{"id": "check-theme", "command": "node framework/cli/check-theme.mjs", "ok": True, "ms": 10}], "generators": []}
(WT / "rb--s1").mkdir(parents=True)
(WT / "rb--s2").mkdir(parents=True)
(TMP / "store.json").write_text(json.dumps({"$axf": "builds@1", "rev": 1, "builds": [
    {"id": "rb", "title": "Rules", "flow": "pipeline-2", "status": "building", "createdAt": "2026-12-05T10:00:00.000Z", "steps": [
        {"id": "s1", "text": "a", "model": "Opus", "status": "building", "worktree": str(WT / "rb--s1"), "preflight": GREEN},
        {"id": "s2", "text": "b", "model": "Opus", "status": "completed"},
        {"id": "s3", "text": "c", "model": "Opus", "status": "pending"},
        {"id": "s4", "text": "d", "model": "Opus", "status": "building", "worktree": str(TMP / "gone")}]}]}))

STUB = r"""
const argv = process.argv.slice(2);
const at = (k) => { const i = argv.indexOf(k); return i < 0 ? null : argv[i + 1]; };
const KIND = %s;
if (KIND === 'rules') {
  if (argv[0] === 'list') console.log(JSON.stringify({ $axf: 'check-rules@1', argv, checks: [{ id: 'check-plugin-pages', command: 'node framework/cli/check-plugin-pages.mjs', applies: ['apps/console-web/plugins/**'], rules: [{ text: 'A plugin page lives under web/' }] }], generators: [] }, null, 2));
  else if (argv[0] === 'for') console.log(JSON.stringify({ argv, paths: argv.slice(1, -1), checks: [{ id: 'check-plugin-pages' }], generators: [], rules: [] }, null, 2));
  else { console.error('usage'); process.exit(2); }
} else if (argv[0] === 'status') {
  const rec = at('--step') === 's1' ? %s : null;
  console.log(JSON.stringify({ $axf: 'preflight@1', argv, build: at('--build'), step: at('--step'), head: 'abc123', status: rec ? 'green' : 'none', preflight: rec }, null, 2));
  process.exit(rec ? 0 : 1);
} else if (argv[0] === 'run') {
  require('fs').writeFileSync(process.env.STUB_MARK, JSON.stringify({ argv, cwd: process.cwd() }));
  setTimeout(() => console.log(JSON.stringify({ state: 'green' })), Number(process.env.STUB_RUN_MS || 0));
}
"""

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

n = 0


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"✗ {name}")
    n += 1
    print(f"  ✓ {name}")


def load():
    """server/preflight_api.py as part of a stand-in package (its `from . import paging` is the real paging.py)."""
    import types

    pkg = types.ModuleType("orch_srv")
    pkg.__path__ = [str(HERE)]
    sys.modules["orch_srv"] = pkg
    spec = importlib.util.spec_from_file_location("orch_srv.preflight_api", HERE / "preflight_api.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["orch_srv.preflight_api"] = mod
    spec.loader.exec_module(mod)
    return mod


def main() -> None:
    mod = load()
    rules, pf = TMP / "check-rules.cjs", TMP / "preflight.cjs"
    rules.write_text(STUB % ("'rules'", "null"))
    pf.write_text(STUB % ("'preflight'", json.dumps(GREEN)))
    mod.CHECK_RULES_CLI, mod.PREFLIGHT_CLI = rules, pf
    app = FastAPI()
    app.include_router(mod.router_for(lambda r: ""), prefix="/api/plugins/build-orchestrator")
    c = TestClient(app)
    P = "/api/plugins/build-orchestrator"

    # ---- the rules list
    r = c.get(f"{P}/check-rules")
    d = r.json()
    check(r.status_code == 200 and d["ok"] and d["argv"] == ["list", "--json"], "GET /check-rules runs `check-rules.mjs list --json`")
    check(d["$axf"] == "check-rules@1" and d["checks"][0]["id"] == "check-plugin-pages" and d["paths"] == [], "and passes the CLI's whole list through (a pretty-printed answer is read whole)")
    d = c.get(f"{P}/check-rules", params={"paths": "apps/console-web/plugins/x/page.tsx, apps/console-web/plugins/x/plugin.json"}).json()
    check(d["argv"] == ["for", "apps/console-web/plugins/x/page.tsx", "apps/console-web/plugins/x/plugin.json", "--json"], "?paths=a,b runs `check-rules.mjs for a b --json` (selectFor)")
    d = c.get(f"{P}/check-rules?paths=a&paths=b&paths=a").json()
    check(d["paths"] == ["a", "b"], "repeated ?paths= are joined, each path once")
    check(c.get(f"{P}/check-rules", params={"paths": "--root=/etc"}).status_code == 400, "a path that looks like an option is a 400 (never handed to the CLI as a flag)")
    rules.write_text("console.error('header broken'); process.exit(2);")
    r = c.get(f"{P}/check-rules")
    check(r.status_code == 502 and "header broken" in r.json()["detail"], "a CLI that answers no JSON is a 502 with its words")
    rules.write_text(STUB % ("'rules'", "null"))

    # ---- one step's record
    r = c.get(f"{P}/preflight/rb/s1")
    d = r.json()
    check(r.status_code == 200 and d["status"] == "green" and d["preflight"]["checks"][0]["id"] == "check-theme", "GET /preflight/{build}/{step}: the recorded preflight@1 with its status")
    check(d["argv"][:5] == ["status", "--build", "rb", "--step", "s1"] and d["argv"][-3:] == ["--root", str(WT / "rb--s1"), "--json"], "read with `preflight.mjs status --json` in the step's worktree (HEAD is the step's)")
    check(d["worktree"] is True and d["stepStatus"] == "building", "with the step's status and whether its worktree was read")
    d = c.get(f"{P}/preflight/rb/s2").json()
    check(d["status"] == "none" and "--root" in d["argv"] and d["argv"][d["argv"].index("--root") + 1] == str(WT / "rb--s2"), "a step with no worktree recorded is read at <worktrees>/<build>--<step>")
    d = c.get(f"{P}/preflight/rb/s4").json()
    check(d["worktree"] is False and "--root" not in d["argv"] and d["head"] is None and d["status"] == "none", "a worktree that is gone: the record as recorded, HEAD not claimed")
    check(c.get(f"{P}/preflight/rb/s9").status_code == 404, "no such step: 404")
    check(c.get(f"{P}/preflight/nope/s1").status_code == 404, "no such build: 404")
    check(c.get(f"{P}/preflight/rb/..bad").status_code == 400, "a bad id: 400")

    # ---- every step
    d = c.get(f"{P}/preflight/rb").json()
    check([s["step"] for s in d["steps"]] == ["s1", "s2", "s3", "s4"], "GET /preflight/{build}: every step, in step order")
    check(d["counts"] == {"green": 1, "none": 3}, "with counts by status")
    s3 = d["steps"][2]
    check(s3["status"] == "none" and "argv" not in s3, "a step with no record and no worktree costs no CLI run")

    # ---- run
    mark = TMP / "mark.json"
    os.environ.update(STUB_MARK=str(mark), STUB_RUN_MS="1500")
    for step, why in (("s2", "completed"), ("s3", "pending")):
        r = c.post(f"{P}/preflight/rb/{step}/run")
        check(r.status_code == 409 and "not running" in r.json()["detail"], f"POST …/run on a {why} step is refused (409)")
    r = c.post(f"{P}/preflight/rb/s4/run")
    check(r.status_code == 409 and "worktree" in r.json()["detail"], "a running step whose worktree is not on the host is refused (409)")
    check(not mark.exists(), "and nothing was started for any of them")
    r = c.post(f"{P}/preflight/rb/s1/run")
    d = r.json()
    check(r.status_code == 202 and d["started"] and d["pid"] > 0 and d["worktree"] == str(WT / "rb--s1"), "POST …/run on a building step starts it (202)")
    r2 = c.post(f"{P}/preflight/rb/s1/run")
    check(r2.status_code == 409 and "already running" in r2.json()["detail"], "a second run while one is going is refused (409)")
    for _ in range(100):
        if mark.exists():
            break
        time.sleep(0.05)
    m = json.loads(mark.read_text())
    check(m["argv"] == ["run", "--build", "rb", "--step", "s1", "--root", str(WT / "rb--s1"), "--json"] and m["cwd"] == str(WT / "rb--s1"), "it runs `preflight.mjs run --build rb --step s1` for the step's worktree, from it")
    mod._runs["rb--s1"].wait(10)
    check('{"state":"green"}' in Path(d["log"]).read_text(), "its output goes to the run's log")
    check(c.post(f"{P}/preflight/rb/s1/run").status_code == 202, "once it ended, a new run may start")
    mod._runs["rb--s1"].wait(10)

    # ---- every route has its plugin command (MCP, axf)
    man = json.loads((HERE.parent / "plugin.json").read_text())
    routes = {c_["route"]: c_ for c_ in man["commands"]["items"]}
    for rt in ("GET /check-rules", "GET /preflight/{build}/{step}", "GET /preflight/{build}", "POST /preflight/{build}/{step}/run"):
        check(rt in routes and len(routes[rt].get("description", "")) > 40, f"{rt} is a plugin command with a description")
    check(routes["POST /preflight/{build}/{step}/run"]["readOnly"] is False and routes["GET /check-rules"]["readOnly"] is True, "the run is not read-only; the reads are")
    src = (HERE / "preflight_api.py").read_text()
    for lit in ('@r.get("/check-rules")', '@r.get("/preflight/{build}/{step}")', '@r.get("/preflight/{build}")', '@r.post("/preflight/{build}/{step}/run")'):
        check(lit in src, f"route path is literal: {lit}")
    print(f"preflight api: {n} checks passed")


if __name__ == "__main__":
    main()
