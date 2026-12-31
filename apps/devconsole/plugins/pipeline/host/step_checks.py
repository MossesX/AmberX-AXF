"""What a build step may test, and the few checks it runs itself (build p-a22af5e9, Brett Dec 31 2026).

Brett: "Run the test all at the end, dude. Why does it have to run the test for each step?" Told that a red check then
does not say which step broke it: "Who cares?" The biggest waste of Dec 31 was finished steps sitting 15 to 40 minutes
on the whole CI set on our own server, which also made it slow for every other build.

So:

1. A step runs no tests. It writes its code and the tests that belong to it, makes sure the files it changed still
   load (seconds), and ends. The whole set is refused inside a step, with a line saying why.
2. The tests run once, at the end, on the finished build, on GitHub.
3. A step gets a quick check only where the splitter gave one (the step's `"quickCheck": null | {"files": [...],
   "why": "..."}`): the tests of just those files, one minute at most.

Pure helpers plus two runners; no store, no model. runner.py calls them (a later step):

- `step_rules_text(step)`      the lines put in a step's brief
- `refuse_whole_set(command)`  None, or the line saying why a shell command is refused
- `hook_decision(command, step)` the same as a hook's answer; `main()` is the Claude Code PreToolUse hook itself:
                                 `python3 host/step_checks.py hook` (reads the hook JSON on stdin, exit 2 = refused;
                                 the step's record may be named by AXF_STEP_FILE, a JSON file)
- `load_check(files)` / `run_load_check(files, cwd)`  the files still load: Python compile + import, TS/JS syntax, JSON parse
- `quick_check(step, cwd, limit_seconds=60)`  the tests of just the quickCheck files, ended at the limit (process group)
- `log_lines(steps)`           the split log's lines: which steps got a quick check and why
"""
from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

QUICK_LIMIT = 60          # seconds: a quick check never runs longer (Brett, Dec 31 2026)
LOAD_LIMIT = 20           # seconds per load command: a load check is seconds, not minutes

RULES = [
    "Tests in this build run once, at the end: a step runs no tests. Write your code and the tests that belong to it, "
    "make sure the files you changed still load (seconds), and end.",
    "The whole test set is refused inside a step (the CI script, `ci-scope.mjs tests --run`, `npm test`, a bare "
    "`pytest`, every plugin's tests at once): it runs once, at the end, on the finished build, on GitHub.",
    "A step gets a quick check only where the splitter gave one: the tests of just those files, one minute at most.",
]


# ---------------------------------------------------------------------------------------------------------------- brief

def quick_of(step: dict[str, Any] | None) -> dict[str, Any] | None:
    """The step's quick check, cleaned: {"files": [non-empty paths], "why": str} or None (no files = none)."""
    q = (step or {}).get("quickCheck") if isinstance(step, dict) else None
    if not isinstance(q, dict):
        return None
    files = [str(f).strip() for f in (q.get("files") or []) if isinstance(f, str) and f.strip()]
    if not files:
        return None
    return {"files": files, "why": str(q.get("why") or "").strip()}


def step_rules_text(step: dict[str, Any] | None) -> str:
    """The lines put in a step's brief: the three rules, then whether this step has a quick check and why."""
    lines = [f"{i}. {r}" for i, r in enumerate(RULES, 1)]
    q = quick_of(step)
    if q:
        why = f" Why: {q['why']}" if q["why"] else ""
        lines.append(f"This step has a quick check: the tests of {', '.join(q['files'])}, one minute at most "
                     f"(the pipeline runs it when you end; it is stopped at its minute).{why}")
    else:
        lines.append("This step has no quick check: run no tests; the load check of your changed files is all.")
    return "\n".join(lines)


# --------------------------------------------------------------------------------------------------------- the refusal

WHY = "refused inside a step: the whole test set runs once, at the end, on the finished build, on GitHub (Brett, Dec 31 2026)"

# one shell command → its simple commands (split on ; && || | and newlines; good enough for a refusal check)
_SPLIT_RE = re.compile(r"\|\||&&|[;|\n]")
_TEST_FILE_RE = re.compile(r"(^|/)(test_[^/]*\.py|[^/]*_test\.py|test\.py|[^/]*\.test\.(m?[jt]s|mts|cts)|test\.mts)(::\S*)?$")

# (pattern on one simple command, what it is): the ways this repo starts the whole set
_WHOLE = [
    (re.compile(r"\bci-scope\.mjs\s+(tests\b.*--run\b|light\b.*--run\b|run\b)"), "the CI selection (framework/cli/ci-scope.mjs)"),
    (re.compile(r"\bframework-rules\.mjs\s+run\b"), "every check of a rule (framework-rules.mjs run)"),
    (re.compile(r"(^|\s)(npm|pnpm|yarn|bun)(\s+--?\S+(\s+\S+)?)*\s+(t|test|run\s+test|run-script\s+test)(\s|$)"), "a package's whole test script (npm test)"),
    (re.compile(r"(^|\s)(npx\s+(-y\s+)?)?(vitest|jest|mocha)(\s|$)(?!.*\.(test|spec)\.)"), "a whole JS test runner"),
    (re.compile(r"--plugins\s+['\"]?\*"), "every plugin's tests (--plugins '*')"),
    (re.compile(r"plugins/\*/(\S*/)?(test[^/\s]*|[^/\s]*\.test\.\S+)"), "every plugin's tests (a glob over plugins/*/)"),
    (re.compile(r"(^|\s)(gh\s+workflow\s+run|act)(\s|$)"), "the CI workflow"),
    (re.compile(r"\.github/workflows/"), "the CI workflow"),
]
_PYTEST_RE = re.compile(r"(^|\s)(python3?\s+-m\s+pytest|pytest|py\.test)(\s|$)")
_UNITTEST_RE = re.compile(r"(^|\s)python3?\s+-m\s+unittest(\s|$)")


def _names_test_files(cmd: str, after: re.Pattern) -> bool:
    """Whether the words after the runner name at least one single test file (path, or path::test)."""
    m = after.search(cmd)
    rest = cmd[m.end():] if m else cmd
    try:
        words = shlex.split(rest)
    except ValueError:
        words = rest.split()
    return any(_TEST_FILE_RE.search(w) for w in words if not w.startswith("-"))


def refuse_whole_set(command: str) -> str | None:
    """None, or the line saying why `command` is refused: it starts the whole test set. A command that names single
    test files (`python3 host/test_x.py`, `pytest a/test_b.py`, `npx tsx a.test.ts`) is let through."""
    if not isinstance(command, str) or not command.strip():
        return None
    for part in _SPLIT_RE.split(command):
        cmd = part.strip()
        if not cmd:
            continue
        for pat, what in _WHOLE:
            if pat.search(cmd):
                return f"{what}: {WHY}"
        if _PYTEST_RE.search(cmd) and not _names_test_files(cmd, _PYTEST_RE):
            return f"pytest with no single test file named: {WHY}"
        if _UNITTEST_RE.search(cmd) and (" discover" in f" {cmd}" or not re.search(r"unittest\s+\S*\w", cmd)):
            return f"unittest discovery: {WHY}"
    return None


def hook_decision(command: str, step: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """A command hook's answer for `command` in `step`'s session: None (let it run) or
    {"decision": "block", "reason": "<the line>"}. `step` is kept for the brief's wording (its quick check)."""
    why = refuse_whole_set(command)
    if not why:
        return None
    q = quick_of(step)
    tail = (f" This step's quick check (run by the pipeline when you end): {', '.join(q['files'])}." if q
            else " This step has no quick check: check that your changed files load and end.")
    return {"decision": "block", "reason": why + "." + tail}


def _step_from_env() -> dict[str, Any] | None:
    p = os.environ.get("AXF_STEP_FILE")
    if not p:
        return None
    try:
        return json.loads(Path(p).read_text())
    except (OSError, ValueError):
        return None


def main(argv: list[str] | None = None) -> int:
    """`step_checks.py hook`: the Claude Code PreToolUse hook (matcher Bash). Reads the hook JSON on stdin; a refused
    command exits 2 with the line on stderr (Claude Code then blocks the call and shows the line to the session)."""
    argv = sys.argv[1:] if argv is None else argv
    if not argv or argv[0] != "hook":
        print("usage: step_checks.py hook   (Claude Code PreToolUse hook; JSON on stdin)", file=sys.stderr)
        return 1
    try:
        data = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        return 0
    if data.get("tool_name") not in (None, "Bash"):
        return 0
    command = ((data.get("tool_input") or {}).get("command")) or ""
    d = hook_decision(command, _step_from_env())
    if d:
        print(d["reason"], file=sys.stderr)
        return 2
    return 0


# ---------------------------------------------------------------------------------------------------------- load check

def _py_module(path: Path) -> tuple[Path, str] | None:
    """(sys.path root, dotted module name) for a Python file, climbing through package folders (__init__.py)."""
    if path.name == "__init__.py":
        mod_parts: list[str] = []
        d = path.parent
    else:
        mod_parts = [path.stem]
        d = path.parent
    while (d / "__init__.py").exists():
        mod_parts.insert(0, d.name)
        d = d.parent
    if not mod_parts or not all(p.isidentifier() for p in mod_parts):
        return None
    return d, ".".join(mod_parts)


def _is_test_file(f: str) -> bool:
    return bool(_TEST_FILE_RE.search(f.replace("\\", "/")))


def _find_bin(name: str, cwd: Path) -> str | None:
    for d in [cwd, *cwd.parents]:
        b = d / "node_modules" / ".bin" / name
        if b.exists():
            return str(b)
    return shutil.which(name)


def _node_strips_types() -> bool:
    try:
        v = subprocess.run(["node", "--version"], capture_output=True, text=True, timeout=5).stdout.strip().lstrip("v")
        major, minor = (int(x) for x in v.split(".")[:2])
        return (major, minor) >= (22, 6)
    except (OSError, ValueError, subprocess.SubprocessError):
        return False


def load_check(files: list[str], cwd: str | Path | None = None) -> list[dict[str, Any]]:
    """The commands that make sure the changed files still load, by kind:
    Python: compile, then import (test files only compile: importing one would run it); TypeScript: a syntax pass
    of just those files (node's type stripping, else esbuild; the full type check is CI's, at the end); JS/MJS:
    `node --check`; JSON: parse (in-process, `"argv": None`). Each item: {"file", "kind", "argv"}; files of other
    kinds, and deleted files, get none."""
    root = Path(cwd or ".").resolve()
    out: list[dict[str, Any]] = []
    strip = None
    for f in files or []:
        p = (root / f) if not Path(f).is_absolute() else Path(f)
        if not p.is_file():
            continue
        ext = p.suffix.lower()
        if ext == ".py":
            out.append({"file": f, "kind": "python-compile", "argv": [sys.executable, "-m", "py_compile", str(p)]})
            m = _py_module(p)
            if m and not _is_test_file(f) and p.name != "__main__.py":
                code = f"import sys; sys.path.insert(0, {str(m[0])!r}); import importlib; importlib.import_module({m[1]!r})"
                out.append({"file": f, "kind": "python-import", "argv": [sys.executable, "-c", code], "cwd": str(m[0])})
        elif ext in (".ts", ".tsx", ".mts", ".cts"):
            if strip is None:
                strip = _node_strips_types()
            if strip and ext != ".tsx":
                out.append({"file": f, "kind": "ts-syntax", "argv": ["node", "--experimental-strip-types", "--check", str(p)]})
            else:
                esb = _find_bin("esbuild", root)
                argv = [esb] if esb else ["npx", "-y", "esbuild@0.24.2"]
                out.append({"file": f, "kind": "ts-syntax", "argv": [*argv, str(p), "--log-level=error", "--loader:" + ext + "=" + ("tsx" if ext == ".tsx" else "ts")]})
        elif ext in (".js", ".mjs", ".cjs"):
            out.append({"file": f, "kind": "js-syntax", "argv": ["node", "--check", str(p)]})
        elif ext == ".json":
            out.append({"file": f, "kind": "json-parse", "argv": None, "path": str(p)})
    return out


def run_load_check(files: list[str], cwd: str | Path | None = None) -> dict[str, Any]:
    """Run load_check(files): {"ok": every file loads, "out": one line per check (and the error of a failed one)}."""
    root = Path(cwd or ".").resolve()
    ok = True
    lines: list[str] = []
    for c in load_check(files, root):
        if c["argv"] is None:
            try:
                json.loads(Path(c["path"]).read_text())
                lines.append(f"ok   {c['kind']} {c['file']}")
            except (OSError, ValueError) as e:
                ok = False
                lines.append(f"FAIL {c['kind']} {c['file']}: {e}")
            continue
        try:
            r = subprocess.run(c["argv"], cwd=c.get("cwd") or str(root), capture_output=True, text=True,
                               timeout=LOAD_LIMIT, stdin=subprocess.DEVNULL)
            good, err = r.returncode == 0, (r.stderr or r.stdout).strip()
        except subprocess.TimeoutExpired:
            good, err = False, f"did not load in {LOAD_LIMIT} s"
        except OSError as e:
            good, err = False, str(e)
        ok = ok and good
        lines.append(f"{'ok  ' if good else 'FAIL'} {c['kind']} {c['file']}" + ("" if good else f": {err[-600:]}"))
    if not lines:
        lines.append("no file to check (nothing changed that loads)")
    return {"ok": ok, "out": "\n".join(lines)}


# --------------------------------------------------------------------------------------------------------- quick check

def _tests_for(f: str, root: Path) -> list[str]:
    """The test files of one quickCheck path: itself when it is a test file, else its own tests beside it
    (test_<stem>.py, <stem>.test.ts / .mts / .mjs)."""
    if _is_test_file(f):
        return [f] if (root / f).is_file() else []
    p = Path(f)
    cand = [p.with_name(f"test_{p.stem}.py"), p.with_name(f"{p.stem}_test.py")] if p.suffix == ".py" else \
        [p.with_name(f"{p.stem}.test{e}") for e in (".ts", ".mts", ".mjs", ".js")]
    return [str(c) for c in cand if (root / c).is_file()]


def command_for(f: str) -> list[str]:
    """How one test file runs on its own."""
    if f.endswith(".py"):
        return [sys.executable, f]
    if f.endswith((".mjs", ".js", ".cjs")):
        return ["node", f]
    return ["npx", "-y", "tsx", f]


def _end_group(proc: subprocess.Popen) -> None:
    """End the whole process group of `proc` (TERM, then KILL after a moment)."""
    for sig, wait in ((signal.SIGTERM, 2), (signal.SIGKILL, 2)):
        try:
            os.killpg(proc.pid, sig)
        except (ProcessLookupError, PermissionError):
            return
        try:
            proc.wait(timeout=wait)
            return
        except subprocess.TimeoutExpired:
            continue


def quick_check(step: dict[str, Any] | None, cwd: str | Path, limit_seconds: float = QUICK_LIMIT,
                commands: list[list[str]] | None = None) -> dict[str, Any]:
    """The tests of just the step's quickCheck files, one after another, all within `limit_seconds` (never more
    than one minute). {"ran": bool, "ok": bool | None, "stopped": bool, "out": str}. No quick check = ran False.
    At the limit the running test's whole process group is ended and `stopped` is true (ok False).
    `commands` replaces the worked-out test commands (tests)."""
    q = quick_of(step)
    if not q:
        return {"ran": False, "ok": None, "stopped": False, "out": "no quick check for this step"}
    root = Path(cwd).resolve()
    limit = min(float(limit_seconds), QUICK_LIMIT)
    if commands is None:
        files = list(dict.fromkeys(t for f in q["files"] for t in _tests_for(f, root)))
        commands = [command_for(t) for t in files]
    if not commands:
        return {"ran": False, "ok": None, "stopped": False, "out": f"no test file found for {', '.join(q['files'])}"}
    deadline = time.monotonic() + limit
    ok, out = True, []
    for argv in commands:
        left = deadline - time.monotonic()
        if left <= 0:
            out.append(f"stopped at {limit:g} s before: {' '.join(argv)}")
            return {"ran": True, "ok": False, "stopped": True, "out": "\n".join(out)}
        proc = subprocess.Popen(argv, cwd=str(root), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, text=True, start_new_session=True)
        try:
            text, _ = proc.communicate(timeout=left)
        except subprocess.TimeoutExpired:
            _end_group(proc)
            try:
                text, _ = proc.communicate(timeout=2)
            except (subprocess.TimeoutExpired, ValueError):
                text = ""
            out.append(f"STOPPED at {limit:g} s: {' '.join(argv)}\n{(text or '')[-800:]}".rstrip())
            return {"ran": True, "ok": False, "stopped": True, "out": "\n".join(out)}
        good = proc.returncode == 0
        ok = ok and good
        out.append(f"{'ok  ' if good else 'FAIL'} {' '.join(argv)}" + ("" if good else f"\n{(text or '')[-800:]}"))
    return {"ran": True, "ok": ok, "stopped": False, "out": "\n".join(out)}


# ------------------------------------------------------------------------------------------------------------ split log

def log_lines(steps: list[dict[str, Any]]) -> list[str]:
    """The split log's lines: which steps got a quick check and why, and how many got none."""
    lines: list[str] = []
    none = 0
    for i, s in enumerate(steps or [], 1):
        q = quick_of(s)
        if not q:
            none += 1
            continue
        name = s.get("title") or s.get("id") or f"step {i}"
        lines.append(f"quick check: step {i} ({name}): {', '.join(q['files'])}, one minute at most"
                     + (f"; why: {q['why']}" if q["why"] else "; why: (the splitter gave none)"))
    total = len(steps or [])
    lines.append(f"quick checks: {total - none} of {total} steps; the rest run no tests (the whole set runs once, at the end, on GitHub)")
    return lines


if __name__ == "__main__":
    sys.exit(main())
