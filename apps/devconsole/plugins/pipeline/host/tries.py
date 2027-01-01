"""A step's tries, as a module of their own (build p-7955f404, Jan 1 2027): finished work counts, a run that died for a
reason that is not the step's is no failed try, and every try goes a different way from the ones before it.

Brett (Dec 31 2026): "when it tries the second and third try, it's gonna do different things, right?"

Five pieces, each taking what host/jam.py and `collect` (host/__init__.py) already hold: the step, its worktree and
branch, the commit it started from (`since`), the run's name, the end of its log and how the run ended (the launcher's
session-end line, or the `hung` / `missing` end `collect` makes).

- `left(wt, since, files, tests)`: what a stopped or ended run left. **Done** only when the work is committed in the
  step's worktree (at least one commit since `since`, nothing uncommitted that matters: a run's own log, raw stream and
  try notes do not) and its own tests pass: the tests among the files the step changed (or the ones the caller names),
  each run in the foreground with a time limit. Dec 31 2026: step 5 of desktop part 2 was finished and its tests were
  passing when it was stopped and called failed; with this it is taken as done and nothing is built again.
- `sort_end(wt, name, end, result)`: how a run ended. The step's own failure, or a reason that is not the step's: a
  sign-in or a usage limit (jam.account_out, the router's own recognition, unchanged), a server restart (the run was
  stopped by a signal the pipeline did not send: the launcher's `stopped` end, exit 129 / 130 / 143), or a launch that
  never started (jam's `missing` end, jam.MISSING_EXIT, a `launch failed (try n of 3)` result). Nothing else is let
  off: a hung run, a crash and a failed exit stay the step's own, as in jam.py.
- `record(n, did, stopped, next)`: one try, exactly {"n", "did", "stopped", "next"} (other steps of the build read
  these four names).
- `next_brief(brief, n, records, since, ...)`: the brief of try n. It starts with why the last try failed; if the way
  it was done was wrong it must pick another way, if the work was fine and only the run died it keeps the work and
  finishes it. It holds every failure so far with what each try did, and tells the run to name what it does
  differently in its try file (`try_file`), which `read_try` reads back into that try's "next".
- `step_lines(records)`: the step's lines, one per try: what it did, why it stopped, what the next one does differently.

No data file: the try file is the run's own note in its worktree, next to its log (never committed; `left` does not
count it), and the records are rebuilt from the try files and the failures each time (`records`).
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from . import jam

FIELDS = ("n", "did", "stopped", "next")   # a try's record: exactly these four names
TEST_TIMEOUT_S = 10 * 60    # one test file's time limit (it runs in the foreground, never left running)
TESTS_MAX = 12              # never more test files than this for one check
STOP_EXITS = {129, 130, 143}   # SIGHUP, SIGINT, SIGTERM: a run stopped from outside (the launcher reads 130/143 as `stopped`)
NOT_STEPS = {"sign-in", "usage", "restart", "never-started"}   # the reasons that are not the step's
SAY = {
    "sign-in": "its account's sign-in had ended",
    "usage": "its account hit its usage limit",
    "restart": "the run was stopped from outside (a server or service restart)",
    "never-started": "the run was never started",
}
# what a run leaves in its worktree that is never its work: its log, raw stream, try notes, byte caches
LEFT_ALONE = re.compile(r"(^[^/]+\.(log|jsonl)$|\.try\.md$|(^|/)__pycache__/|\.pyc$)")
TEST_FILE = re.compile(r"(^|/)(test_[^/]+\.py|test\.py|[^/]+\.test\.(mjs|js))$")
DID_RE = re.compile(r"^\s*DID:\s*(.+)$", re.M)
DIFF_RE = re.compile(r"^\s*DIFFERENT:\s*(.+)$", re.M)
CAUSE_RE = re.compile(r"^\s*CAUSE:\s*(.+)$", re.M)
WORDS = 300   # the longest a did / stopped / next line gets


def _git(wt: Path, *args: str) -> list[str]:
    out = subprocess.run(["git", "-C", str(wt), *args], capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(f"git {' '.join(args[:2])} failed: {out.stderr.strip()[:200]}")
    return [x for x in out.stdout.splitlines() if x.strip()]


def _one(text: Any, n: int = WORDS) -> str:
    """One plain line: whitespace folded, cut to n characters."""
    s = " ".join(str(text or "").split())
    return s if len(s) <= n else s[:n - 1].rstrip() + "…"


# ── what a run left ───────────────────────────────────────────────────────────────────────────────────────────────

def uncommitted(wt: Path, files: list[str] | None = None) -> list[str]:
    """Uncommitted changes that matter (changed, staged or untracked; not git-ignored), sorted. A run's own log, raw
    stream, try notes and byte caches never matter. With `files` (the step's list) only those count: a side-by-side
    step's file in a shared worktree is not this step's."""
    out = set()
    for line in _git(wt, "status", "--porcelain=v1", "--untracked-files=all"):
        path = line[3:].split(" -> ")[-1].strip().strip('"')
        if path and not LEFT_ALONE.search(path):
            out.add(path)
    if files:
        mine = {f.rstrip("/") for f in files}
        out = {p for p in out if p in mine or any(p.startswith(m + "/") for m in mine)}
    return sorted(out)


def committed(wt: Path, since: str) -> list[str]:
    """Files the commits since `since` changed (what the step committed), sorted; [] when nothing was committed."""
    return sorted(set(_git(wt, "diff", "--name-only", f"{since}..HEAD")))


def own_tests(changed: list[str], wt: Path) -> list[str]:
    """The step's own tests: the test files among the files it changed that are still there."""
    return [f for f in changed if TEST_FILE.search(f) and (wt / f).is_file()][:TESTS_MAX]


def _command(test: str) -> list[str]:
    if test.endswith(".py"):
        return [sys.executable or "python3", test]
    return ["node", test]


def run_tests(wt: Path, tests: list[str], timeout_s: int = TEST_TIMEOUT_S) -> dict[str, Any]:
    """Run each test in the worktree, in the foreground, each with a time limit. {ok, ran: [{test, ok, exit, tail}],
    why}: ok only when every one passed; a test over its time limit is stopped and fails."""
    ran = []
    for t in tests:
        cmd = t.split() if " " in t else _command(t)
        try:
            p = subprocess.run(cmd, cwd=str(wt), capture_output=True, text=True, timeout=timeout_s,
                               env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
            ran.append({"test": t, "ok": p.returncode == 0, "exit": p.returncode, "tail": (p.stdout + p.stderr)[-600:]})
        except subprocess.TimeoutExpired:
            ran.append({"test": t, "ok": False, "exit": None, "tail": f"stopped after {timeout_s // 60} min"})
        except OSError as e:
            ran.append({"test": t, "ok": False, "exit": None, "tail": str(e)[:300]})
    bad = [r for r in ran if not r["ok"]]
    why = "" if not bad else "its own tests fail: " + ", ".join(
        f"{r['test']} ({'over its time limit' if r['exit'] is None and 'stopped after' in r['tail'] else 'exit ' + str(r['exit'])})" for r in bad)
    return {"ok": not bad, "ran": ran, "why": why}


def left(wt: Path, since: str, files: list[str] | None = None, tests: list[str] | None = None,
         timeout_s: int = TEST_TIMEOUT_S) -> dict[str, Any]:
    """What a stopped or ended run left in the step's worktree: {done, why, committed, uncommitted, tests}. Done only
    when there are commits since `since`, nothing uncommitted that matters, and its own tests (`tests`, else the test
    files among what it committed) ran and passed. With no test of its own there is nothing to prove it: not done."""
    wt = Path(wt)
    base = {"done": False, "committed": [], "uncommitted": [], "tests": []}
    if not jam.launcher.SHA_RE.match(since or ""):
        return {**base, "why": "the step's start commit is not known"}
    try:
        got, loose = committed(wt, since), uncommitted(wt, files)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return {**base, "why": f"its worktree could not be read: {_one(e, 200)}"}
    base.update(committed=got, uncommitted=loose)
    if not got:
        return {**base, "why": "nothing was committed"}
    if loose:
        return {**base, "why": f"work is left uncommitted: {', '.join(loose[:8])}{' …' if len(loose) > 8 else ''}"}
    mine = list(tests) if tests else own_tests(got, wt)
    if not mine:
        return {**base, "why": "it committed no test of its own, so nothing proves the work"}
    r = run_tests(wt, mine, timeout_s)
    base["tests"] = r["ran"]
    if not r["ok"]:
        return {**base, "why": r["why"]}
    return {**base, "done": True, "why": f"the work is committed and its own tests pass ({', '.join(mine)})"}


# ── how a run ended ───────────────────────────────────────────────────────────────────────────────────────────────

def sort_end(wt: Path, name: str, end: dict[str, Any] | None, result: str = "") -> dict[str, Any]:
    """How a run ended: {own: True, kind: "step", why} for the step's own failure, or {own: False, kind: sign-in |
    usage | restart | never-started, why, account?} for a reason that is not the step's (such a run is started again
    and is no failed try). Sign-in and usage are jam.account_out's recognition as it is; a hung run, a crash and a
    failed exit stay the step's own."""
    end = end or {}
    kind, code = str(end.get("kind") or ""), end.get("exit")
    if jam.LAUNCH_RE.match(result or "") or kind == "missing" or code == jam.MISSING_EXIT:
        return {"own": False, "kind": "never-started", "why": end.get("note") or SAY["never-started"]}
    if kind == "hung" or code == jam.HUNG_EXIT:
        return {"own": True, "kind": "step", "why": end.get("note") or "the run wrote nothing for too long and was stopped"}
    if code:
        out = jam.account_out(Path(wt), name, end)
        if out:
            k = "sign-in" if out["kind"] == "auth" else "usage"
            return {"own": False, "kind": k, "account": out["account"], "why": f"{SAY[k]} ({out['account']})"}
    if kind in ("stopped", "restart") or code in STOP_EXITS:
        return {"own": False, "kind": "restart", "why": SAY["restart"] + (f" (exit {code})" if code else "")}
    if code == 0:
        return {"own": True, "kind": "step", "why": end.get("note") or "the run ended without finishing the step"}
    return {"own": True, "kind": "step", "why": end.get("note") or f"the run ended with exit {code} ({kind or 'crash'})"}


# ── one record per try ────────────────────────────────────────────────────────────────────────────────────────────

def record(n: int, did: str, stopped: str, next: str = "") -> dict[str, Any]:  # noqa: A002 — the field's own name
    """One try: {"n", "did", "stopped", "next"} (exactly these four names)."""
    return {"n": int(n), "did": _one(did), "stopped": _one(stopped), "next": _one(next)}


def try_file(wt: Path, name: str) -> Path:
    """Where a try writes what it does: `<run name>.try.md` in its worktree, next to its log (never committed)."""
    return Path(wt) / f"{name}.try.md"


def read_try(wt: Path, name: str) -> dict[str, str]:
    """What a try wrote in its try file: {cause: why it says the last one failed, different: what it does differently,
    did: what it did}; '' for a line it did not write."""
    try:
        text = try_file(wt, name).read_text(errors="replace")[:20000]
    except OSError:
        text = ""
    pick = lambda rx: _one(rx.findall(text)[-1]) if rx.findall(text) else ""  # noqa: E731 — the last one it wrote
    return {"cause": pick(CAUSE_RE), "different": pick(DIFF_RE), "did": pick(DID_RE)}


def _did_from_log(wt: Path, name: str) -> str:
    tail = [x for x in jam.log_tail(wt, name).splitlines() if x.strip() and not x.lstrip().startswith(("#", "──", "```"))]
    return _one(tail[-1], 200) if tail else ""


def records(wt: Path, base: str, stopped: list[str]) -> list[dict[str, Any]]:
    """The records of the tries so far, rebuilt from their try files: `stopped` holds why each try stopped, in order
    (try 1 first). "did" is what the try wrote (else its log's last line), "next" what the try after it wrote it does
    differently ('' when there is none yet)."""
    out = []
    for i, why in enumerate(stopped):
        name = jam.run_name(base, f"t{i + 1}")
        nxt = jam.run_name(base, f"t{i + 2}")
        did = read_try(wt, name)["did"] or _did_from_log(wt, name) or "it left no word of what it did"
        out.append(record(i + 1, did, why, read_try(wt, nxt)["different"]))
    return out


# ── the next try's brief ──────────────────────────────────────────────────────────────────────────────────────────

def next_brief(brief: str, n: int, tries: list[dict[str, Any]], since: str, try_path: str | Path,
               last: dict[str, Any] | None = None, work: dict[str, Any] | None = None, log: str = "") -> str:
    """The brief of try n (n >= 2). `tries` = the records of every try so far (try 1 first), `last` = sort_end of the
    last run, `work` = left() of what it left, `log` = the end of its log. It starts with why the last try failed,
    says which way to go (another way, or keep the work and finish it), holds every failure so far with what each try
    did, and tells the run to name what it does differently in `try_path`."""
    prev = tries[-1] if tries else record(n - 1, "", (last or {}).get("why") or "it did not finish the step")
    died = bool(last) and not last.get("own", True)
    fine = died or bool(work and work.get("committed") and not work.get("uncommitted"))
    head = f"Try {n}. Why the last try (try {prev['n']}) failed: {prev['stopped'] or 'it did not finish the step'}."
    if work and work.get("why"):
        head += f" What it left: {work['why']}."
    if died:
        way = ("The work was not the problem: the run died for a reason that is not the step's. Keep the work it left "
               "and finish it; do not start over and do not redo what is already right.")
    elif fine:
        way = ("Look at the work it left first. Where it is right, keep it and finish it; where the way it was done is "
               "what failed, drop that part and do it another way.")
    else:
        way = ("The way it was done was wrong. Pick another way: not the approach any earlier try took (listed below), "
               "and say why the new one avoids what made them fail.")
    lines = [f"- Try {t['n']}: did {t['did'] or '(no word)'}; stopped: {t['stopped'] or '(no reason)'}"
             + (f"; the next one said it would do differently: {t['next']}" if t.get("next") else "") for t in tries]
    parts = [
        head + " " + way,
        "Every try so far, what it did and why it stopped:\n" + ("\n".join(lines) if lines else "- (none recorded)"),
        ("The end of the last try's log:\n```\n" + log.strip()[-jam.LOG_CHARS:] + "\n```") if log.strip() else "",
        (f"Before you change anything, write in {try_path} (one line each, exactly these words at the start):\n"
         "CAUSE: why the last try failed, in your own words\n"
         "DIFFERENT: what you do differently from every try above (required: a try that names nothing different is "
         "the same try again)\n"
         "and at the end, when you stop:\n"
         "DID: what you did, in one line\n"
         "The pipeline reads these lines back into the step's record of tries. The file is not part of the work: do "
         "not commit it."),
        brief.rstrip(),
        (f"The worktree still holds what earlier tries left (the step started from commit {since}: `git status`, "
         f"`git diff {since}`). Put back any file outside this step's list exactly as it was "
         f"(`git checkout {since} -- <file>`, or delete a file that was not there). Commit your work and run the tests "
         "of the files you changed before you stop. Then meet every line of Done means."),
    ]
    return "\n\n".join(p for p in parts if p)


# ── the step's lines ──────────────────────────────────────────────────────────────────────────────────────────────

def step_lines(tries: list[dict[str, Any]]) -> list[str]:
    """One line per try: what it did, why it stopped, what the next one does differently."""
    out = []
    for t in tries:
        line = f"Try {t['n']}: {t.get('did') or 'no word of what it did'}. Stopped: {t.get('stopped') or 'no reason given'}."
        if t.get("next"):
            line += f" Next: {t['next']}."
        out.append(line.replace("..", "."))
    return out
