"""A step runs no tests; the whole set is refused; a quick check stops at its minute (build p-a22af5e9, Dec 31 2026).

    python3 apps/devconsole/plugins/pipeline/host/test_step_checks.py      (exit 1 on a failure)

Loads host/step_checks.py on its own (no model, no console, a scratch folder). Fails when:
- a step that asks for the whole set (the CI selection, npm test, a bare pytest, every plugin's tests) is let through,
  inside the step's session (the hook exits 2 with the line) or by refuse_whole_set
- a single test file is refused
- a step with a quick check runs past its limit, or its process group lives on after the stop
- a step without quickCheck runs one
- a broken Python file (or JSON file) passes the load check, or a good one fails it
- the brief's lines or the split log do not say who got a quick check and why
"""
from __future__ import annotations

import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

HERE = pathlib.Path(__file__).resolve().parent


def load():
    spec = importlib.util.spec_from_file_location("step_checks", HERE / "step_checks.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    bad: list[str] = []

    def check(ok, what, detail=None):
        print(("ok   " if ok else "FAIL ") + what + ("" if ok or detail is None else f"  [{detail}]"))
        if not ok:
            bad.append(what)

    sc = load()

    # the whole set is refused, with a line saying why
    whole = [
        "node framework/cli/ci-scope.mjs tests --run",
        "cd /x && node framework/cli/ci-scope.mjs tests --json --run",
        "node framework/cli/ci-scope.mjs run --job plugins --plugins '*'",
        "node framework/cli/ci-scope.mjs light --run",
        "node framework/cli/framework-rules.mjs run --all",
        "npm test",
        "cd apps/devconsole && npm run test",
        "npm --prefix apps/devconsole test",
        "pytest",
        "python3 -m pytest -q tests",
        "python -m unittest discover",
        "for p in apps/devconsole/plugins/*/test.py; do python3 $p; done",
        "gh workflow run android.yml",
    ]
    for c in whole:
        why = sc.refuse_whole_set(c)
        check(bool(why) and "at the end" in why, f"the whole set is refused: {c!r}", why)

    # single test files (and ordinary commands) are let through
    single = [
        "python3 apps/devconsole/plugins/pipeline/host/test_split_brief.py",
        "python3 -m pytest apps/x/tests/test_one.py -q",
        "pytest a/test_b.py::test_c",
        "npx -y tsx apps/devconsole/server/host.test.ts",
        "node framework/cli/ci-scope.mjs tests",
        "npm ci && npm run build",
        "python3 -m py_compile host/step_checks.py",
        "git status",
        "",
    ]
    for c in single:
        check(sc.refuse_whole_set(c) is None, f"not refused: {c!r}", sc.refuse_whole_set(c))

    # the hook: a decision, and the script itself inside the session (exit 2 + the line on stderr)
    d = sc.hook_decision("npm test", {"quickCheck": {"files": ["a.py"], "why": "shared shape"}})
    check(d and d["decision"] == "block" and "a.py" in d["reason"], "hook_decision blocks the whole set and names the step's quick check", d)
    check(sc.hook_decision("python3 host/test_x.py", None) is None, "hook_decision lets a single test file run")
    hook = lambda cmd: subprocess.run([sys.executable, str(HERE / "step_checks.py"), "hook"], input=json.dumps(
        {"tool_name": "Bash", "tool_input": {"command": cmd}}), capture_output=True, text=True, timeout=30)
    r = hook("node framework/cli/ci-scope.mjs tests --run")
    check(r.returncode == 2 and "at the end" in r.stderr, "the hook script refuses the whole set inside the session (exit 2, why on stderr)", (r.returncode, r.stderr))
    r = hook("python3 host/test_step_checks.py")
    check(r.returncode == 0, "the hook script lets a single test file run", (r.returncode, r.stderr))

    # the brief's lines
    t_none = sc.step_rules_text({"id": "s1", "quickCheck": None})
    t_q = sc.step_rules_text({"id": "s2", "quickCheck": {"files": ["host/shape.py"], "why": "steps behind build on its shape"}})
    check("runs no tests" in t_none and "no quick check" in t_none and "on GitHub" in t_none, "brief: the three rules, and no quick check", t_none)
    check("host/shape.py" in t_q and "steps behind build on its shape" in t_q and "one minute at most" in t_q, "brief: the quick check and why", t_q)

    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        (root / "pkg").mkdir()
        (root / "pkg" / "__init__.py").write_text("")
        (root / "pkg" / "good.py").write_text("from . import other\nX = other.Y\n")
        (root / "pkg" / "other.py").write_text("Y = 1\n")
        (root / "pkg" / "broken.py").write_text("def f(:\n    pass\n")
        (root / "pkg" / "bad_import.py").write_text("import no_such_module_axf_xyz\n")
        (root / "ok.json").write_text('{"a": 1}')
        (root / "bad.json").write_text('{"a": ')
        (root / "a.mjs").write_text("export const a = 1;\n")

        # load check: seconds, by kind
        t0 = time.monotonic()
        r = sc.run_load_check(["pkg/good.py", "ok.json", "a.mjs", "gone.py"], root)
        check(r["ok"], "the load check passes good Python (with a relative import), JSON and JS", r["out"])
        check(time.monotonic() - t0 < 15, "the load check is done in seconds")
        r = sc.run_load_check(["pkg/broken.py"], root)
        check(not r["ok"] and "FAIL" in r["out"], "a broken Python file fails the load check", r["out"])
        r = sc.run_load_check(["pkg/bad_import.py"], root)
        check(not r["ok"] and "python-import" in r["out"], "a Python file that cannot import fails the load check", r["out"])
        r = sc.run_load_check(["bad.json"], root)
        check(not r["ok"], "a broken JSON file fails the load check", r["out"])
        kinds = {c["kind"] for c in sc.load_check(["pkg/good.py", "ok.json", "a.mjs"], root)}
        check({"python-compile", "python-import", "json-parse", "js-syntax"} <= kinds, "load_check names a command per kind", kinds)
        (root / "test_runs.py").write_text("raise SystemExit(3)\n")
        check([c["kind"] for c in sc.load_check(["test_runs.py"], root)] == ["python-compile"], "a test file is compiled, never imported (that would run it)")

        # a step without quickCheck runs none
        for s in ({"id": "s1"}, {"id": "s1", "quickCheck": None}, {"id": "s1", "quickCheck": {"files": [], "why": "x"}}):
            q = sc.quick_check(s, root, limit_seconds=5)
            check(q["ran"] is False and q["stopped"] is False, f"no quick check runs for {s.get('quickCheck')!r}", q)

        # a quick check of a test file runs just that file
        (root / "test_fast.py").write_text("print('fast ok')\n")
        q = sc.quick_check({"quickCheck": {"files": ["test_fast.py"], "why": "x"}}, root, limit_seconds=20)
        check(q["ran"] and q["ok"] and not q["stopped"], "a quick check runs the named test file", q)
        (root / "shape.py").write_text("X = 1\n")
        (root / "test_shape.py").write_text("raise SystemExit(1)\n")
        q = sc.quick_check({"quickCheck": {"files": ["shape.py"], "why": "x"}}, root, limit_seconds=20)
        check(q["ran"] and q["ok"] is False and "test_shape.py" in q["out"], "a quick check of a source file runs its own test beside it (and a red one fails)", q)

        # a quick check stops at its minute: the whole process group is ended
        pidfile = root / "child.pid"
        sleeper = [sys.executable, "-c",
                   "import subprocess, sys, time; p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']);"
                   f"open({str(pidfile)!r}, 'w').write(str(p.pid)); time.sleep(60)"]
        t0 = time.monotonic()
        q = sc.quick_check({"quickCheck": {"files": ["test_fast.py"], "why": "x"}}, root, limit_seconds=1.5, commands=[sleeper])
        took = time.monotonic() - t0
        check(q["ran"] and q["stopped"] is True and q["ok"] is False, "a quick check that runs too long is stopped (stopped true)", q)
        check(took < 8, f"it stops at its limit (took {took:.1f} s for a 1.5 s limit)")
        child_alive = False
        try:
            pid = int(pidfile.read_text())
            time.sleep(0.3)
            os.kill(pid, 0)
            child_alive = pathlib.Path(f"/proc/{pid}").exists() and "Z" not in (pathlib.Path(f"/proc/{pid}/stat").read_text().split()[2])
        except (OSError, ValueError):
            child_alive = False
        check(not child_alive, "the whole process group is ended (the test's own child is gone too)")
        q = sc.quick_check({"quickCheck": {"files": ["test_fast.py"], "why": "x"}}, root, limit_seconds=600, commands=[[sys.executable, "-c", "pass"]])
        check(q["ok"], "a longer limit than a minute is cut to a minute and still runs")

    # the split log
    lines = sc.log_lines([
        {"id": "s1", "title": "Shape", "quickCheck": {"files": ["host/shape.py"], "why": "three steps build on it"}},
        {"id": "s2", "title": "Screen", "quickCheck": None},
        {"id": "s3", "title": "List"},
    ])
    check(len(lines) == 2 and "Shape" in lines[0] and "three steps build on it" in lines[0] and "1 of 3" in lines[1],
          "the split log says which steps got a quick check and why", lines)

    print(f"\n{'FAILED' if bad else 'all passed'}: {len(bad)} failure(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
