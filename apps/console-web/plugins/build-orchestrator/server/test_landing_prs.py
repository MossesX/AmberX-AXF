"""A build's PRs as the lander sees them (landing-prs@1, server/landing_prs.py).

  python3 apps/console-web/plugins/build-orchestrator/server/test_landing_prs.py

The fixture is the X Gallery stall (Dec 5 2026): a build landed as two PRs, red CI on the first, fix attempt 1 on main,
the first PR merged on top of it, the second PR open with main merged in.
1. With only the build-level onFix (no per-PR entry) and the second PR's head not the one onFix names, CI is held on
   the second PR, with the lander's own words; the merged first PR is never held.
2. With no onFix at all the second PR is held with "main is not merged into the build yet" (the stall's line).
3. With the second PR's own onFix entry (`landing.prs`, a list or keyed by PR) on its head, CI may run on it, and
   onFixFrom says the entry is the PR's own.
4. The CLI (`landing-line.mjs status <build> --prs`) answers the same, as JSON and as text.
5. An unknown build is a 404, a bad id a 400.
6. plugin commands read the route statically, with its description, as a read (a dashed id).
The builds store is a temp file; the real one is never touched.
"""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
TMP = Path(tempfile.mkdtemp(prefix="axf-landing-prs-"))
STORE = TMP / "store.json"
os.environ.update(AXF_BUILDS_STORE=str(STORE), AXF_DATA_DIR="off", AXF_BUILDS_LIVE="0", AXF_BUILD_HOOKS="off")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

spec = importlib.util.spec_from_file_location("landing_prs", HERE / "landing_prs.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)  # type: ignore[union-attr]

n = 0
H1 = "a" * 40   # PR #1103's head, main merged in (CI ran there, the fix landed under it)
H2 = "b" * 40   # PR #1105's head with main merged in
STALL = "fix attempt 1 is on main, and main is not merged into the build yet"


def check(ok: bool, name: str) -> None:
    global n
    if not ok:
        raise SystemExit(f"FAIL: {name}")
    n += 1


def build(landing: dict) -> dict:
    steps = [{"id": f"s{i}", "status": "in-pr", "prNumber": 1103} for i in range(1, 21)] + [{"id": "s21", "status": "in-pr", "prNumber": 1105}, {"id": "s22", "status": "in-pr", "prNumber": 1105}]
    return {"id": "x-gallery", "title": "X Gallery", "status": "running-ci", "pipeline": {"version": 2}, "steps": steps,
            "fixPrs": [{"build": "fix-x-gallery-1", "pr": 1104, "branch": "fix/x-gallery-1", "attempt": 1, "state": "fix-landed", "at": "2026-12-05T22:00:00Z"}],
            "landing": {"split": True, "merged": [1103], "mainPull": {"head": H2, "at": "2026-12-06T01:10:00Z"}, **landing}}


def seed(landing: dict) -> None:
    STORE.write_text(json.dumps({"$axf": "builds@1", "rev": 1, "builds": [build(landing)]}))


def main() -> None:
    app = FastAPI()
    app.include_router(mod.router_for(), prefix="/api/plugins/build-orchestrator")
    c = TestClient(app)
    url = "/api/plugins/build-orchestrator/landing/x-gallery/prs"

    # 1. the build-level onFix only: it names #1103's head, so #1105 on its own head is held
    seed({"onFix": {"attempt": 1, "pr": 1104, "head": H1, "at": "2026-12-05T23:00:00Z"}})
    r = c.get(url)
    check(r.status_code == 200, f"the route answers ({r.status_code} {r.text[:300]})")
    a = r.json()
    check(a["build"] == "x-gallery" and a["fixOnMain"] is True and a["lastFix"]["attempt"] == 1 and a["lastFix"]["pr"] == 1104, "the last fix attempt and that it is on main")
    prs = {p["number"]: p for p in a["prs"]}
    check(sorted(prs) == [1103, 1105], "both PRs of the build")
    check(prs[1103]["state"] == "merged" and prs[1103]["steps"][:2] == ["s1", "s2"] and prs[1103]["ciHeld"]["held"] is False, "the merged PR is never held")
    p = prs[1105]
    check(p["state"] == "open" and p["steps"] == ["s21", "s22"] and p["head"] == H2, "the open PR: its steps and the head main was merged into")
    check(p["onFix"] == {"attempt": 1, "head": H1, "at": "2026-12-05T23:00:00Z"} and p["onFixFrom"] == "build", "onFix falls back to the build's, and says so")
    check(p["ciHeld"]["held"] is True and p["ciHeld"]["why"] and p["lastFixAttempt"] == 1 and p["fixOnMain"] is True, f"CI is held on it, in the lander's words ({p['ciHeld']})")

    # 2. no onFix anywhere: the stall's own line
    seed({})
    p = {x["number"]: x for x in c.get(url).json()["prs"]}[1105]
    check(p["onFix"] is None and p["onFixFrom"] is None and p["ciHeld"]["held"] is True and p["ciHeld"]["why"].startswith(STALL), f"no onFix: held with the stall's line ({p['ciHeld']})")

    # 3. the second PR's own entry on its head: CI may run. The builds store keeps only the landing fields it knows
    # (framework/core/pipeline-status.mjs normLanding), so the per-PR entry is read here by the CLI's pure reader.
    js = ("import { prsStatus } from './framework/cli/landing-line.mjs';"
          f"const b = {json.dumps(build({'onFix': {'attempt': 1, 'pr': 1104, 'head': H1, 'at': '2026-12-05T23:00:00Z'}}))};"
          f"const own = {{ attempt: 1, head: {json.dumps(H2)}, at: '2026-12-06T01:10:00Z' }};"
          "const asList = prsStatus('x-gallery', [{ ...b, landing: { ...b.landing, prs: [{ pr: 1105, head: own.head, onFix: own }] } }]);"
          "const asMap = prsStatus('x-gallery', [{ ...b, landing: { ...b.landing, prs: { 1105: { onFix: own } } } }]);"
          "console.log(JSON.stringify([asList, asMap].map((s) => s.prs.find((p) => p.number === 1105))));")
    pure = subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, capture_output=True, text=True, timeout=60)
    check(pure.returncode == 0, f"the pure reader runs ({pure.stderr[-300:]})")
    for p in json.loads(pure.stdout):
        check(p["onFixFrom"] == "pr" and p["onFix"] == {"attempt": 1, "head": H2, "at": "2026-12-06T01:10:00Z"} and p["head"] == H2 and p["ciHeld"] == {"held": False, "why": ""}, f"its own onFix on its head: CI may run ({p})")
    seed({"onFix": {"attempt": 1, "pr": 1104, "head": H1, "at": "2026-12-05T23:00:00Z"}})

    # 4. the CLI answers the same
    env = {**os.environ}
    cli = subprocess.run(["node", "framework/cli/landing-line.mjs", "status", "x-gallery", "--prs", "--json"], cwd=ROOT, capture_output=True, text=True, timeout=60, env=env)
    check(cli.returncode == 0 and json.loads(cli.stdout)["prs"] == c.get(url).json()["prs"], "the CLI's --json is the route's answer")
    seed({})
    txt = subprocess.run(["node", "framework/cli/landing-line.mjs", "status", "x-gallery", "--prs"], cwd=ROOT, capture_output=True, text=True, timeout=60, env=env)
    check(txt.returncode == 0 and "#1105 open" in txt.stdout and "CI held" in txt.stdout and STALL in txt.stdout and "fix attempt 1 is on main" in txt.stdout, f"the CLI's text names the held PR and why ({txt.stdout!r})")
    bad = subprocess.run(["node", "framework/cli/landing-line.mjs", "status", "x-gallery"], cwd=ROOT, capture_output=True, text=True, timeout=60, env=env)
    check(bad.returncode == 2, "a build without --prs is a usage error, not the whole line")

    # 5. unknown and bad ids
    check(c.get("/api/plugins/build-orchestrator/landing/nobody/prs").status_code == 404, "an unknown build is a 404")
    check(c.get("/api/plugins/build-orchestrator/landing/-bad!/prs").status_code == 400, "a bad build id is a 400")

    # 6. plugin commands read the route from this file (framework/core/engines/plugin-commands.mjs)
    js = ("import { readFileSync } from 'node:fs'; import * as P from './framework/core/engines/plugin-commands.mjs';"
          f"const s = P.scanPythonRoutes(readFileSync({json.dumps(str(HERE / 'landing_prs.py'))}, 'utf8'), 'server/landing_prs.py');"
          "const d = P.derivePluginCommands({ folder: 'build-orchestrator', manifest: { commands: { $axf: 'plugin-commands@1', auto: true, items: [] } }, routes: s.routes, actions: [] });"
          "console.log(JSON.stringify({ scan: s, commands: d.commands }));")
    p = subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, capture_output=True, text=True, timeout=60)
    got = json.loads(p.stdout)
    routes = {f"{x['method']} {x['path']}": x for x in got["scan"]["routes"]}
    check(not got["scan"]["unread"] and set(routes) == {"GET /landing/{build}/prs"} and routes["GET /landing/{build}/prs"]["doc"], "plugin commands read the route, with its description")
    cmd = next((x for x in got["commands"] if x.get("run", {}).get("route", {}).get("path") == "/landing/{build}/prs"), None)
    check(bool(cmd) and cmd["id"] == "landing-by-build-prs" and cmd["effect"] == "read", f"a read command with a dashed id ({cmd and cmd['id']})")
    print(f"landing prs: {n} checks passed")


if __name__ == "__main__":
    main()
