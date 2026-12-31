"""A red test at the end names the right step (build p-a22af5e9, Dec 31 2026): host/red_blame.py.

    python3 apps/devconsole/plugins/pipeline/host/test_red_blame.py

A scratch repo in a temporary folder and check output written the way this repo's checks print it; no model, no git,
no console, no test is run. Fails when:
- a red test in ci-scope's output (`::group::`, `== <command>`, `FAIL <name>`, `::error::<id> failed`), pytest,
  unittest, node's test runner, Playwright's screen tests or a light check is missed, or a passing one is called red
- what a test reads leaves out itself, its imports one and two levels down (Python, TypeScript, files loaded by path),
  or its plugin folder, or takes in a third level
- a red test does not name the step whose files it reads; one that reads files of two steps does not name both with
  the bigger first; one nobody's files touch does not say so plainly
- the fix brief leaves out the red test, its output, the step's text or its change, or keeps another test's output
"""
from __future__ import annotations

import importlib.util
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("pipeline_host_red_blame", HERE / "red_blame.py")
rb = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rb)

passed = fails = 0


def check(ok: bool, what: str, got=None) -> None:
    global passed, fails
    if ok:
        passed += 1
        print(f"ok   {what}")
    else:
        fails += 1
        print(f"FAIL {what}" + (f": {str(got)[:600]}" if got is not None else ""))


KEPT_WHOLE = "ref"  # the ending reference copies are stored under

FILES = {
    # A plugin with a Python test that loads its code by path, the way the pipeline's own tests do.
    "apps/dc/plugins/alpha/test.py": 'import importlib.util\nfrom pathlib import Path\nHERE = Path(__file__).resolve().parent\n'
                                     '_s = importlib.util.spec_from_file_location("a", HERE / "host" / "core.py")\n',
    "apps/dc/plugins/alpha/host/__init__.py": "",
    "apps/dc/plugins/alpha/host/core.py": "from lib import deep\n",
    "apps/dc/plugins/alpha/README.md": "alpha\n",
    f"apps/dc/plugins/alpha/reference/old.py.{KEPT_WHOLE}": "kept whole\n",
    "lib/__init__.py": "",
    "lib/deep.py": "from lib import deeper\n",
    "lib/deeper.py": "X = 1\n",
    # A plugin whose test reads nothing outside its own folder.
    "apps/dc/plugins/beta/test.py": "print('ok')\n",
    "apps/dc/plugins/beta/beta.py": "Y = 2\n",
    # A server test in TypeScript, outside any plugin.
    "apps/dc/server/host.test.ts": "import { util } from '../shared/util';\nimport type { T } from './types.js';\n",
    "apps/dc/server/types.ts": "export type T = 1;\n",
    "apps/dc/shared/util.ts": "export * from './more.js';\nexport const util = 1;\n",
    "apps/dc/shared/more.ts": "import { far } from './far';\nexport const more = far;\n",
    "apps/dc/shared/far.ts": "export const far = 1;\n",
    # pytest and a screen test
    "services/data/tests/test_rows.py": "from services.data import rows\n",
    "services/data/__init__.py": "",
    "services/data/rows.py": "R = 1\n",
    "apps/dc/skins.clickthrough.test.ts": "import { page } from './page-parts.mjs';\n",
    "apps/dc/page-parts.mjs": "export const page = 1;\n",
}

OUTPUT = """\
::group::devconsole-alpha
== python3 apps/dc/plugins/alpha/test.py
ok   one thing
FAIL the plan keeps its steps: {'a': 1}
FAIL a second thing
::endgroup::
::error::devconsole-alpha failed (3s): python3 apps/dc/plugins/alpha/test.py
::group::devconsole-beta
== python3 apps/dc/plugins/beta/test.py
ok   beta
::endgroup::
ok devconsole-beta (1s)
::group::devconsole-host
== cd apps/dc && npx -y tsx server/host.test.ts
FAIL routes answer
     got 404
::endgroup::
::error::devconsole-host failed (8s): cd apps/dc && npx -y tsx server/host.test.ts
::group::data-rows
== cd services/data && python -m pytest -q tests
FAILED tests/test_rows.py::test_one_row - AssertionError
::endgroup::
::error::data-rows failed (2s): cd services/data && python -m pytest -q tests
::group::devconsole-clickthrough
== npx -y tsx apps/dc/skins.clickthrough.test.ts
  ✘  2 apps/dc/skins.clickthrough.test.ts:14:3 › the gallery opens (1.2s)
::endgroup::
::error::devconsole-clickthrough failed (20s): npx -y tsx apps/dc/skins.clickthrough.test.ts
::group::node-tests
== node --test framework/spec/thing.test.mjs
not ok 2 - keeps order
::endgroup::
::error::node-tests failed (1s): node --test framework/spec/thing.test.mjs
::group::unit
== python3 -m unittest apps/dc/plugins/beta/test.py
FAIL: test_beta (test.BetaTest)
::endgroup::
::error::unit failed (1s): python3 -m unittest apps/dc/plugins/beta/test.py
ci-scope: 1/7 passed; failed: devconsole-alpha, devconsole-host, data-rows, devconsole-clickthrough, node-tests, unit
"""

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    for rel, body in FILES.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(body)

    # ---- red_tests
    red = rb.red_tests(OUTPUT)
    by = {r["file"]: r for r in red}
    check(set(by) == {"apps/dc/plugins/alpha/test.py", "apps/dc/server/host.test.ts", "services/data/tests/test_rows.py",
                      "apps/dc/skins.clickthrough.test.ts", "framework/spec/thing.test.mjs", "apps/dc/plugins/beta/test.py"},
          "red_tests: every red test file is found, a cd in the command is followed", sorted(by))
    a = by.get("apps/dc/plugins/alpha/test.py", {})
    check(a.get("names") == ["the plan keeps its steps: {'a': 1}", "a second thing"] and a.get("check") == "devconsole-alpha",
          "red_tests: the repo's own FAIL lines are the red names, with the check id", a)
    check(by.get("apps/dc/server/host.test.ts", {}).get("names") == ["routes answer"], "red_tests: a TypeScript test's FAIL",
          by.get("apps/dc/server/host.test.ts"))
    check(by.get("services/data/tests/test_rows.py", {}).get("names") == ["test_one_row"], "red_tests: pytest's FAILED line",
          by.get("services/data/tests/test_rows.py"))
    check(by.get("apps/dc/skins.clickthrough.test.ts", {}).get("names") == ["the gallery opens"],
          "red_tests: a screen test's ✘ line", by.get("apps/dc/skins.clickthrough.test.ts"))
    check(by.get("framework/spec/thing.test.mjs", {}).get("names") == ["keeps order"], "red_tests: node's not ok line",
          by.get("framework/spec/thing.test.mjs"))
    check(by.get("apps/dc/plugins/beta/test.py", {}).get("names") == ["test.BetaTest.test_beta"],
          "red_tests: unittest's FAIL: line; the beta check that passed is not red", by.get("apps/dc/plugins/beta/test.py"))
    light = rb.red_tests("== python3 apps/dc/plugins/beta/test.py\nFAIL broke\nlight check failed: python3 apps/dc/plugins/beta/test.py\n")
    check([(r["file"], r["names"]) for r in light] == [("apps/dc/plugins/beta/test.py", ["broke"])],
          "red_tests: a light check's failure", light)
    bare = rb.red_tests("::group::x\n== bash -c true\n::endgroup::\n::error::x failed (1s): bash -c true\n")
    check(len(bare) == 1 and bare[0]["check"] == "x" and bare[0]["file"] == "", "red_tests: a red check with no test file is kept", bare)
    check(rb.red_tests("::group::ok\n== python3 a/test.py\nok   fine\n::endgroup::\nok ok (1s)\n") == [],
          "red_tests: all green is no red tests")

    # ---- reads
    r_alpha = rb.reads("apps/dc/plugins/alpha/test.py", root)
    check({"apps/dc/plugins/alpha/test.py", "apps/dc/plugins/alpha/host/core.py", "lib/deep.py",
           "apps/dc/plugins/alpha/README.md"} <= set(r_alpha), "reads: itself, a file loaded by path, its import, its plugin folder", r_alpha)
    check("lib/deeper.py" not in r_alpha, "reads: a third level of imports is not followed", r_alpha)
    check(not any(f.rsplit(".", 1)[-1] == KEPT_WHOLE for f in r_alpha), "reads: the reference copies (ref ending) are not read", r_alpha)
    check(not any("/beta/" in f for f in r_alpha), "reads: another plugin's folder is not read", r_alpha)
    r_host = rb.reads("apps/dc/server/host.test.ts", root)
    check(set(r_host) == {"apps/dc/server/host.test.ts", "apps/dc/server/types.ts", "apps/dc/shared/util.ts",
                          "apps/dc/shared/more.ts"}, "reads: TypeScript imports two levels deep (.js written for .ts), no more", r_host)
    r_rows = rb.reads("services/data/tests/test_rows.py", root)
    check("services/data/rows.py" in r_rows, "reads: a Python import from the repo root", r_rows)

    # ---- blame
    steps = [{"id": "s1", "title": "Alpha's core"}, {"id": "s2", "title": "The shared lib"}, {"id": "s3", "title": "Docs"}]
    changed = {
        "s1": ["apps/dc/plugins/alpha/host/core.py", "apps/dc/plugins/alpha/README.md"],
        "s2": ["lib/deep.py", "apps/dc/shared/far.ts"],
        "s3": ["docs/notes.md"],
    }
    res = {b["test"]: b for b in rb.blame(red, steps, changed, repo_root=root)}
    a = res.get("apps/dc/plugins/alpha/test.py", {})
    check(a.get("step") == "s1" and a.get("others") == ["s2"], "blame: a test reading two steps' files names both, the bigger first", a)
    check(a.get("overlap", {}).get("s2") == ["lib/deep.py"] and "s1" in a.get("says", "") and "s2" in a.get("says", ""),
          "blame: says which files and names both steps", a)
    single = rb.blame([{"file": "apps/dc/plugins/alpha/test.py", "names": []}], steps,
                      {"s1": ["apps/dc/plugins/alpha/host/core.py"]}, repo_root=root)[0]
    check(single["step"] == "s1" and single["others"] == [], "blame: a red test names the right step", single)
    h = res.get("apps/dc/server/host.test.ts", {})
    check(h.get("step") is None and "no step of this build changed any file it reads" in h.get("says", ""),
          "blame: a red test nobody's files touch says so plainly (a third-level import does not count)", h)
    tie = rb.blame([{"file": "t.py", "reads": ["a.py", "b.py"]}], ["s2", "s1"], {"s1": ["a.py"], "s2": ["b.py"]})[0]
    check(tie["step"] == "s2" and tie["others"] == ["s1"], "blame: equal overlap keeps the steps' order", tie)
    own = rb.blame([{"file": "apps/dc/plugins/beta/test.py"}], ["s9"], {"s9": ["apps/dc/plugins/beta/test.py"]}, repo_root=root)[0]
    check(own["step"] == "s9", "blame: a step that changed the test itself is named", own)

    # ---- fix_brief
    diff = "diff --git a/apps/dc/plugins/alpha/host/core.py b/apps/dc/plugins/alpha/host/core.py\n+from lib import deep\n"
    brief = rb.fix_brief(a, {"id": "s1", "title": "Alpha's core", "text": "Make alpha's core read the shared lib."}, diff, OUTPUT)
    for want, what in (("apps/dc/plugins/alpha/test.py", "the red test"), ("FAIL the plan keeps its steps", "its output"),
                       ("Make alpha's core read the shared lib.", "the step's text"), ("+from lib import deep", "the step's change"),
                       ("s2", "the other step it reads"), ("apps/dc/plugins/alpha/host/core.py", "the step's files it reads")):
        check(want in brief, f"fix_brief: has {what}", brief[:900])
    check("routes answer" not in brief and "test_one_row" not in brief, "fix_brief: keeps only this test's output", brief[:1500])
    nobody = rb.fix_brief(h, None, "", OUTPUT)
    check("No step of this build changed a file it reads" in nobody and "routes answer" in nobody,
          "fix_brief: with no step, says so and still hands the output", nobody[:900])
    big = rb.fix_brief(a, {"id": "s1", "text": "t"}, "+x\n" * 30_000, OUTPUT)
    check("diff cut at" in big and len(big) < rb.DIFF_MAX + rb.OUTPUT_MAX + 5_000, "fix_brief: a huge change is cut, saying so", len(big))

print(f"\n{passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
