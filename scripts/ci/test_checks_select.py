#!/usr/bin/env python3
"""Tests of scripts/ci/checks_select.py (build p-a22af5e9, step 6: nothing done twice after a fix).

    python3 scripts/ci/test_checks_select.py
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import checks_select as cs  # noqa: E402

WORKFLOW = ROOT / ".github" / "workflows" / "android.yml"
NOTES = "_claude/builds/notes/p-a22af5e9/s-c408212d.md"
SMOKE = "Python API + MCP smoke (health, libraries, init + install, MCP tools)"
THEME = "Theme swap — every colour and transparency follows the active colour and style themes"
SWEEP = "Build engine sweep — the checks in scope (framework/cli/ci-checks.mjs, job engine)"
KERNEL = "Kernel unit + conformance tests"


def cli(*args: str) -> dict:
    out = subprocess.run([sys.executable, str(HERE / "checks_select.py"), *args], capture_output=True, text=True,
                         check=True, cwd=ROOT).stdout
    return json.loads(out)


def changed_file(*paths: str) -> str:
    f = tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False)
    f.write("\n".join(paths) + "\n")
    f.close()
    return f.name


class Table(unittest.TestCase):
    def test_table_has_every_workflow_check(self):
        # read the workflow here, independently of the module: every step with `run:` is a check, except failure
        # reports and the close-ci-errors job. A step added later without a table line fails here.
        text = WORKFLOW.read_text(encoding="utf-8")
        raw_runs = len(re.findall(r"^\s{8}run:|^\s{6}- run:", text, flags=re.M))
        reports = len(re.findall(r"^\s{8}if: failure\(\)", text, flags=re.M))
        close_job = text[text.index("\n  close-ci-errors:"):]
        close_runs = len(re.findall(r"^\s{8}run:|^\s{6}- run:", close_job, flags=re.M))
        names = cs.workflow_checks(WORKFLOW)
        self.assertEqual(len(names), raw_runs - reports - close_runs, "workflow_checks must see every check step")
        self.assertEqual(len(names), len(set(names)), "check names are unique")
        table = cs.load_table()
        missing = [n for n in names if n not in table]
        self.assertEqual(missing, [], "checks of the workflow with no line in scripts/ci/checks.json")
        stale = [n for n in table if n not in names]
        self.assertEqual(stale, [], "lines in scripts/ci/checks.json for checks the workflow no longer has")
        for must in (SWEEP, THEME, SMOKE, KERNEL, "Re-bake the framework into the console and build it",
                     "Web + Python checks in scope (framework/cli/ci-checks.mjs, job console) — engines vs fixtures (TS, Python), console server, MCP",
                     "Console plugins' own tests in scope (each plugin's test.py, toolbar.test.mjs, test.mts; the changed plugins and every plugin that needs them, or all)",
                     "cheap: node framework/cli/tracker.mjs --check"):
            self.assertIn(must, table)

    def test_same_checks_before_and_after(self):
        # the list of checks is the same whatever the change: every check is either run or kept, none dropped
        names = set(cs.workflow_checks(WORKFLOW))
        for changed in ([NOTES], ["apps/console-web/plugins/notes-tasks/test.mjs"], ["framework/android/x.kt"], []):
            d = cs.select(changed)
            self.assertEqual(set(d["run"]) | set(d["keep"]), names)
            self.assertFalse(set(d["run"]) & set(d["keep"]))
            self.assertEqual(set(d["why"]), names)


class Select(unittest.TestCase):
    def test_notes_only_fix_runs_only_the_notes_checks(self):
        d = cli("--changed", changed_file(NOTES))
        table = cs.load_table()
        notes_checks = {n for n, pats in table.items() if pats is None or cs.reads_path(NOTES, pats)}
        self.assertEqual(set(d["run"]), notes_checks)
        self.assertIn(SWEEP, d["run"])
        for heavy in (THEME, SMOKE, KERNEL, "Re-bake the framework into the console and build it"):
            self.assertIn(heavy, d["keep"])

    def test_red_check_runs_even_when_nothing_it_reads_changed(self):
        d = cli("--changed", changed_file(NOTES), "--red", f"{SMOKE},{KERNEL}")
        self.assertIn(SMOKE, d["run"])
        self.assertIn(KERNEL, d["run"])
        self.assertEqual(d["why"][SMOKE], "was red: runs again")
        self.assertIn(THEME, d["keep"])

    def test_unknown_check_always_runs(self):
        table = {"known": ["framework/android/"], "no patterns": None}
        d = cs.select(["docs/x.md"], table=table, checks=["known", "no patterns", "not in table"])
        self.assertEqual(d["run"], ["no patterns", "not in table"])
        self.assertEqual(d["keep"], ["known"])
        # a red name nobody knows still runs
        d = cs.select(["docs/x.md"], red=["brand new"], table=table, checks=["known"])
        self.assertIn("brand new", d["run"])

    def test_lock_file_workflow_or_scripts_ci_runs_all(self):
        names = set(cs.workflow_checks(WORKFLOW))
        for p in ("apps/console-web/package-lock.json", ".github/workflows/android.yml", "scripts/ci/checks.json",
                  "apps/devconsole/package-lock.json"):
            d = cli("--changed", changed_file(NOTES, p))
            self.assertEqual(set(d["run"]), names, p)
            self.assertEqual(d["keep"], [], p)

    def test_all_or_no_changed_runs_all(self):
        names = set(cs.workflow_checks(WORKFLOW))
        self.assertEqual(set(cli("--all", "--changed", changed_file(NOTES))["run"]), names)
        self.assertEqual(set(cli()["run"]), names)

    def test_android_change_keeps_theme_swap(self):
        d = cs.select(["framework/android/axf-kernel/src/main/kotlin/A.kt"])
        self.assertIn(KERNEL, d["run"])
        self.assertIn(THEME, d["keep"])
        d = cs.select(["apps/console-web/plugins/notes-tasks/test.mjs"])
        self.assertIn("Notes & tasks plugin (notes-tasks@1 schema — one item type nested to any depth, 10+ and 1 000 levels; amberx-notes@1 and first-design documents stay valid)", d["run"])
        self.assertIn(KERNEL, d["keep"])

    def test_patterns(self):
        self.assertTrue(cs.matches("a/b/c.py", "a/"))
        self.assertTrue(cs.matches("x/y/package-lock.json", "**/package-lock.json"))
        self.assertTrue(cs.matches("package-lock.json", "**/package-lock.json"))
        self.assertTrue(cs.matches("README.md", "*.md"))
        self.assertFalse(cs.matches("docs/README.md", "*.md"))
        self.assertEqual(cs.reads_path("_claude/x.md", ["**", "!_claude/**"]), None)
        self.assertEqual(cs.reads_path("_claude/x.md", ["**", "!_claude/**", "_claude/"]), "_claude/")

    def test_red_names_with_commas(self):
        known = [SMOKE, KERNEL]
        self.assertEqual(cs.split_names(f"{SMOKE},{KERNEL}", known), [SMOKE, KERNEL])
        self.assertEqual(cs.split_names("a, b", known), ["a", "b"])


class NeededGreen(unittest.TestCase):
    ALL = ["a", "b", "c"]

    def test_red_part_is_red_for_the_whole(self):
        self.assertFalse(cs.needed_green(self.ALL, {"a": "pass", "b": "pass"}, {"c": "fail"}))
        self.assertFalse(cs.needed_green(self.ALL, {"a": "pass", "b": "fail"}, {"c": "pass"}))  # a kept red stays red
        self.assertFalse(cs.needed_green(["a"], {"a": "pass"}, {"x": "fail"}))  # any red in the run
        self.assertFalse(cs.needed_green(self.ALL, {"a": "pass"}, {"c": "pass"}))  # b has no result at all

    def test_green_by_kept_or_new(self):
        self.assertTrue(cs.needed_green(self.ALL, {"a": "pass", "b": "pass", "c": "fail"}, {"c": "pass"}))
        self.assertTrue(cs.needed_green(self.ALL, {}, {"a": True, "b": "success", "c": {"state": "pass"}}))
        self.assertFalse(cs.needed_green(self.ALL, {}, {"a": True, "b": "timeout", "c": "pass"}))


if __name__ == "__main__":
    unittest.main(verbosity=1)
