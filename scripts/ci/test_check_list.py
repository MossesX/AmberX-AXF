#!/usr/bin/env python3
"""Tests of the CI workflow's parts (build p-a22af5e9): the checks before and after the split are the same; a red part
is red for the whole; a fix that touches only notes runs only the notes' checks; and the workflow is wired that way.

  python3 scripts/ci/test_check_list.py
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import check_list as cl  # noqa: E402

WORKFLOW = cl.WORKFLOW.read_text()


def job_block(key):
    at = WORKFLOW.index(f"\n  {key}:\n")
    m = re.search(r"\n  [a-z][\w-]*:\n", WORKFLOW[at + 1:])
    return WORKFLOW[at:at + 1 + m.start()] if m else WORKFLOW[at:]


def done(code=0, out="", err=""):
    return SimpleNamespace(returncode=code, stdout=out, stderr=err)


class BeforeAndAfter(unittest.TestCase):
    def test_every_check_from_before_is_still_run_with_its_flags(self):
        before = json.loads(cl.BEFORE.read_text())["commands"]
        self.assertGreater(len(before), 40)
        self.assertEqual(cl.compare(before, cl.commands(WORKFLOW)), [])

    def test_the_before_list_holds_the_slow_job_checks(self):
        before = set(json.loads(cl.BEFORE.read_text())["commands"])
        for c in [
            "apps/console-web :: node scripts/theme-swap.mjs",
            "apps/console-web :: node ../../framework/cli/check-console-reach.mjs --require",
            "apps/console-web :: npx tsx scripts/interface-scope-check.mts",
            "apps/console-web :: npx tsx scripts/window-handles-check.mts",
            "apps/console-web :: npx tsx scripts/fetch-share-check.mts",
            "apps/console-web :: npm run build",
            ". :: node framework/cli/ci-scope.mjs run --job console --ids <value>",
            ". :: node framework/cli/ci-scope.mjs run --job plugins --plugins <value>",
            ". :: node apps/console-web/scripts/control-inventory.mjs --check",
        ]:
            self.assertIn(c, before)
        self.assertTrue(any(c.startswith("apps/console-web/server :: python - <<heredoc:") for c in before), "the API + MCP smoke")

    def test_a_dropped_check_or_a_changed_flag_is_caught(self):
        before = cl.commands(WORKFLOW)
        dropped = WORKFLOW.replace("node framework/cli/tracker.mjs --check", "true")
        self.assertIn(". :: node framework/cli/tracker.mjs --check", cl.compare(before, cl.commands(dropped)))
        weaker = WORKFLOW.replace("check-console-reach.mjs --require", "check-console-reach.mjs")
        self.assertIn("apps/console-web :: node ../../framework/cli/check-console-reach.mjs --require", cl.compare(before, cl.commands(weaker)))
        smoke = WORKFLOW.replace("assert c.get('/api/libraries').json()['items']", "pass")
        self.assertTrue(any("heredoc" in c for c in cl.compare(before, cl.commands(smoke))), "a weaker smoke body is caught")

    def test_values_from_outputs_or_variables_compare_the_same(self):
        a = cl.commands("jobs:\n  x:\n    steps:\n      - run: node a.mjs --ids \"${{ needs.s.outputs.ids }}\"\n")
        b = cl.commands("jobs:\n  y:\n    steps:\n      - run: |\n          IDS=1\n          if [ -n \"$IDS\" ]; then node a.mjs --ids \"$IDS\"; fi\n")
        self.assertEqual(a, [". :: node a.mjs --ids <value>"])
        self.assertEqual(cl.compare(a, b), [])

    def test_an_uninstalled_plugins_command_is_not_owed(self):
        c = f". :: python {cl.PLUGINS_TAG}/no-such-plugin-xyz/test.py"
        self.assertEqual(cl.compare([c], []), [])
        self.assertEqual(cl.compare([f". :: python {cl.PLUGINS_TAG}/host-services/test.py"], []), [f". :: python {cl.PLUGINS_TAG}/host-services/test.py"])

    def test_the_cli_compare_passes_here(self):
        r = subprocess.run([sys.executable, str(HERE / "check_list.py"), "compare"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


class RedPartRedWhole(unittest.TestCase):
    def test_gather(self):
        ok = {"theme-swap": {"result": "success"}, "plugins": {"result": "skipped"}}
        self.assertTrue(cl.gather(ok)[0])
        for bad in ("failure", "cancelled", ""):
            self.assertFalse(cl.gather({**ok, "web-python": {"result": bad}})[0], bad)
        self.assertFalse(cl.gather({})[0], "no parts named is not green")

    def test_gather_cli_exit_code(self):
        for needs, code in [({"a": {"result": "success"}}, 0), ({"a": {"result": "success"}, "b": {"result": "failure"}}, 1), ({"a": {"result": "cancelled"}}, 1)]:
            r = subprocess.run([sys.executable, str(HERE / "check_list.py"), "gather"], capture_output=True, text=True, env={"NEEDS": json.dumps(needs), "PATH": "/usr/bin:/bin"})
            self.assertEqual(r.returncode, code, r.stdout)

    def test_the_gathering_job_needs_every_part_and_keeps_the_required_name(self):
        head = job_block("console")
        self.assertIn("    name: Web Dev Console (React/TS) + Python API\n", head)
        needs = re.search(r"\n    needs: \[([^\]]+)\]", head).group(1).split(", ")
        parts = sorted(set(re.findall(r"\n  ([a-z][\w-]*):\n    name: [^\n]*\(([a-z-]+)\)\n", WORKFLOW)), key=str)
        parts = [(k, c) for k, c in parts if k != "checks-select"]   # the selector itself, not a part
        self.assertTrue(parts)
        for key, check in parts:
            self.assertIn(key, needs, f"the gathering job waits on {key}")
            self.assertIn(check, cl.GATED)
        self.assertEqual(sorted(c for _, c in parts), sorted(cl.GATED))
        self.assertIn("if: ${{ !cancelled() && ", head, "runs when a part failed, so it can say red")
        self.assertIn("python3 scripts/ci/check_list.py gather", head)

    def test_every_suite_matrix_reports_every_part(self):
        for suite, n in cl.SUITES.items():
            b = job_block(suite)
            self.assertIn(f"index: [{', '.join(str(i) for i in range(n))}]", b)
            self.assertIn("fail-fast: false", b)
            self.assertIn(f"--suite {suite} --parts {n} --index \"$PART\"", b)
        self.assertGreaterEqual(cl.SUITES["theme-swap"], 4)
        self.assertGreaterEqual(cl.SUITES["web-python"], 2)
        self.assertGreaterEqual(cl.SUITES["plugins"], 3)


class RunOrKeep(unittest.TestCase):
    def test_pick(self):
        self.assertTrue(cl.pick("theme-swap", '["*"]'))
        self.assertTrue(cl.pick("theme-swap", '["theme-swap"]'))
        self.assertFalse(cl.pick("theme-swap", '["plugins"]'))
        self.assertFalse(cl.pick("theme-swap", "[]"))
        for doubt in ("", "not json", '{"run": 1}'):
            self.assertTrue(cl.pick("theme-swap", doubt), f"doubt runs: {doubt!r}")

    def test_red_checks_from_an_earlier_run(self):
        jobs = [("Theme swap — part 0 of 4 (theme-swap)", "success"), ("Theme swap — part 1 of 4 (theme-swap)", "failure"),
                ("Web + Python checks — part 0 of 2 (web-python)", "success"), ("Web + Python checks — part 1 of 2 (web-python)", "success"),
                ("Console plugins' tests — part 0 of 3 (plugins)", "skipped"), ("Console build — re-bake (console-build)", "success")]
        self.assertEqual(cl.red_checks(jobs), ["theme-swap", "plugins", "console-api"])

    def _select(self, changed, selector, runs=None, jobs=None):
        runs = runs if runs is not None else [{"databaseId": 7, "headSha": "a" * 40, "status": "completed"}]
        jobs = jobs if jobs is not None else [{"name": f"x ({c})", "conclusion": "success"} for c in cl.GATED]
        def gh(args):
            return done(out=json.dumps(runs)) if args[:2] == ["run", "list"] else done(out=json.dumps({"jobs": jobs}))
        def git(args):
            return done(out="\n".join(changed) + "\n") if args[0] == "diff" else done()
        return cl.select("claude/x", "99", gh=gh, git=git, selector=selector)

    def test_a_fix_that_touches_only_notes_runs_only_the_notes_checks(self):
        seen = {}
        def selector(args):   # stands in for checks_select.py: notes are read only by the notes check
            files = Path(args[args.index("--changed") + 1]).read_text().split()
            seen["files"], seen["red"] = files, args[args.index("--red") + 1] if "--red" in args else ""
            notes = all(f.startswith("_claude/") for f in files)
            return done(out=json.dumps({"run": ["notes"] if notes else ["*"], "keep": list(cl.GATED) if notes else [], "why": {}}))
        run, _why = self._select(["_claude/builds/notes/p-1/s-1.md"], selector)
        self.assertEqual(run, ["notes"])
        self.assertEqual(seen["files"], ["_claude/builds/notes/p-1/s-1.md"])
        self.assertEqual(seen["red"], "", "nothing was red, so nothing is named red")
        for c in cl.GATED:
            self.assertFalse(cl.pick(c, json.dumps(run)), f"{c} keeps its result")

    def test_the_real_selector_on_a_notes_only_change(self):
        if not (HERE / "checks_select.py").exists():
            self.skipTest("scripts/ci/checks_select.py comes from another step of this build")
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
            f.write("_claude/builds/notes/p-1/s-1.md\n")
        r = subprocess.run([sys.executable, str(HERE / "checks_select.py"), "--changed", f.name], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        run = json.loads(r.stdout)["run"]
        for c in cl.GATED:
            self.assertFalse(cl.pick(c, json.dumps(run)), f"a notes-only fix does not run {c} again")

    def test_red_parts_are_named_to_the_selector(self):
        seen = {}
        def selector(args):
            seen["red"] = args[args.index("--red") + 1] if "--red" in args else ""
            return done(out=json.dumps({"run": seen["red"].split(","), "keep": [], "why": {}}))
        jobs = [{"name": f"x ({c})", "conclusion": "failure" if c == "plugins" else "success"} for c in cl.GATED]
        run, _ = self._select(["README.md"], selector, jobs=jobs)
        self.assertEqual(seen["red"], "plugins")
        self.assertTrue(cl.pick("plugins", json.dumps(run)))

    def test_every_doubt_runs_everything(self):
        never = lambda args: self.fail("the selector is not asked")  # noqa: E731
        self.assertEqual(cl.select("main", "1", selector=never)[0], ["*"])
        self.assertEqual(self._select([], never, runs=[])[0], ["*"])
        self.assertEqual(self._select([], lambda a: done(out="no json"))[0], ["*"])
        self.assertEqual(cl.select("claude/x", "1", gh=lambda a: done(1, err="down"), git=lambda a: done(), selector=never)[0], ["*"])


class Parts(unittest.TestCase):
    def test_share_leaves_nothing_out(self):
        picked = ["a", "b", "c", "new"]
        parts = [["a"], ["b", "zzz"], ["c"]]
        got = [cl.share(picked, i, parts) for i in range(3)]
        self.assertEqual(got, [["a", "new"], ["b"], ["c"]])
        self.assertEqual(sorted(x for g in got for x in g), sorted(picked))
        self.assertEqual([cl.share(picked, i, None) for i in range(3)], [picked, [], []], "no divider: part 0 runs everything")

    def test_part_with_nothing_picked_is_empty(self):
        self.assertEqual(cl.part("plugins", 3, 0, ""), [])
        self.assertEqual(cl.part("plugins", 3, 0, "   "), [])


class Workflow(unittest.TestCase):
    def test_every_kept_part_skips_its_steps_and_still_reports(self):
        for check in cl.GATED:
            key = check
            b = job_block(key)
            self.assertIn(f"python3 scripts/ci/check_list.py pick {check} >> \"$GITHUB_OUTPUT\"", b)
            after = b[b.index("id: pick"):]
            steps = re.split(r"\n      - ", after)[1:]
            self.assertTrue(steps)
            for s in steps:
                self.assertIn("steps.pick.outputs.run == 'true'", s.split("\n        run:")[0].split("\n        with:")[0], f"{key}: a step that runs when kept: {s[:80]}")

    def test_overtaken_runs_stop_but_never_on_main(self):
        self.assertRegex(WORKFLOW, r"\nconcurrency:\n  group: ci-\$\{\{ github\.ref \}\}\n  cancel-in-progress: \$\{\{ github\.ref != 'refs/heads/main' \}\}\n")

    def test_caches(self):
        self.assertIn("hashFiles('apps/console-web/package-lock.json')", WORKFLOW)          # node packages by the lock file
        self.assertIn("cache: pip", WORKFLOW)                                                # Python packages by the requirements
        self.assertIn("console-baked-${{ hashFiles('framework/core/**'", WORKFLOW)          # the baked framework by its sources
        self.assertIn("path: ~/.cache/ms-playwright", WORKFLOW)                              # the browser by Playwright's version
        self.assertIn("key: playwright-1.56.0-chromium-", WORKFLOW)
        self.assertIn("playwright@1.56.0", WORKFLOW)


if __name__ == "__main__":
    unittest.main(verbosity=1)
