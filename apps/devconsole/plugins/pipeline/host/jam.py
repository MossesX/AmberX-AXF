"""The pipeline's jam fix (brought over from Pipeline v1): a step whose run crashed or failed re-runs by itself, and is fixed by itself, before the
build is ever reported failed.

The ladder for one step (STAGES, in order):

    t1    the step's first run, on its own model (launcher.launch_plan)
    t2    a fresh session on Fable, its brief = why the last try failed and which way to go now (another way, or keep
          the work and finish it), every try so far, the last log tail, then the step's brief (tries.next_brief)
    t3    the same again, with both earlier tries (TRIES = 3 tries in all)
    fix   a Fable fix run: it reads every failure so far (and the fix library when there is one), finds why the step
          keeps failing and repairs the cause in the build's worktree; it does not do the step
    t4    the step re-runs once more, with what the fix run said

**A dead run is stopped, never waited on; a working one never is** (host/hang.py, Dec 31 2026). A run is dead when
all three signs show nothing for HANG_S (hangMinutes: 5 unless Brett set it, 2 at the least): no output in its log or
raw stream, no file written in its worktree, and no processor time used by it or by anything it started. The time
the pipeline is paused, the run waits for an account or the runs are slowed down because the server is busy never
counts. A dead run is stopped with everything it started (`hang.stop`), the step's line is left as the last line of
its log (`hung_mark`, read back by `hung_note`: the log is the record, so a stop made by the pass's own timer is read
by the next pass) and it is read as a run that ended with exit HUNG_EXIT, so it takes the same ladder as a crash: the
next try starts with how long it was silent, what it was doing last and that it was stopped (`hung_line`). Every brief says how to
run tests so this does not happen (`with_tests`).

**Finished work is done, a death that is not the step's is no failed try, and every try goes another way**
(host/tries.py, Jan 1 2027). Before a run counts as a failed try (it ended badly, the hang check stopped it, it ended
with its tests still going) `collect` looks at what it left (`tries.left`): work that is committed and whose own tests
pass is the step done, and nothing is built again. How a run ended is sorted by `tries.sort_end`: a sign-in or a usage
limit runs the same stage again on another account (below), a run stopped from outside (a server restart) runs the same
stage again (`restarts`, RESTARTS times in a row at the most, never a spin); neither is a failed try. The brief of
every stage past t1 is `tries.next_brief` (`try_brief`): it starts with why the last try failed, says whether to take
another way or to keep the work and finish it, holds every try so far with what it did and why it stopped, and tells
the run to name what it does differently in its try file. The record of a try is kept where the run's own note is, its
try file in the step's worktree (`keep_try`: why it stopped, whether that was the step's own doing, what it left), so
it lasts over a restart with no data file; `try_records` reads the tries back as {"n", "did", "stopped", "next"}, and
`collect` puts them on the step's record (`tries`) with a line for each (`tries.step_lines`).

**One failed try is enough: the step leaves for a sub build, and the rest lands** (host/subbuild.py, Dec 31 2026;
Brett: "if it fails once, it's going to its own build"). After one failed try (as the lines above decide it: finished
work is done, a death that is not the step's is no failed try) `leave` asks host/subbuild.py who leaves. When
something is left to land, the step and every step that needs it, directly or through another one, leave the build
at once: their runs are stopped with everything they started (`stop_whole`), what they changed is taken out of the
build and kept on a branch of its own, no later try starts in this build, and the build goes on with the rest. The
move is written down as the host's own record (`keep_move`: a ref in the repo, `refs/pv1-moved/<build>/<sub id>`, like
every other marker), so it is told to Build Studio again until it has it, also after a restart; a move cut off in the
middle is finished or undone first (`settle`, subbuild's journal). When everything left needs the failed step, or it
was the only one, there is nothing to land: the step keeps its tries in the build it is in, the ladder above, and
only after the last one the build fails, as before.

**A sub build carries the later tries** (a build whose record has `parentId`). It starts from main once the build it
came from has landed, with the unfinished work from `origin.branch` merged into its worktree (`sub_worktree`). The
step that failed starts there on its next try (`sub_stage`: try 2 of 3 on Fable after one failed try), with every
failure so far from `origin.tries` in its brief (`seed_tries` writes them where a try's record is kept, so the brief
and the step's record read them like any other try; `start_sub`). A step that fails in a sub build keeps its tries
there and never makes a sub build of a sub build; after the last one the sub build fails and says why.

Only a failed `t4` is reported as a failed step, and the driver then reports the build failed, which frees the line.
Until then the step stays `running` in Build Studio and its result says which try it is on ("try 2 of 3 on fable: …").

No data file: git is the record. Each stage past the first is a ref in the build's worktree
(`refs/pv1-jam/<step id>/<stage>`), and the step's start commit (`refs/pv1/<step id>`) stays the one of the first try,
so the files check at the end still sees everything every try left behind. Each stage has its own run name (the step's
name + `-<stage>`), brief file and log, so a run's end line is never taken for another's.

A launch that fails before a session starts (git, the launcher script) is counted on the step's result text
(`launch failed (try n of 3)`): it is tried again on the next pass, and reported failed after the third.

**A dead login is not a crash** (Dec 17 2026: an expired login killed a step in 4 seconds and the line was held 21 h).
When a run ends on a sign-in failure (`deploy/claude-workers.mjs hit` says `auth`), `dead_login` names the account:
the account is marked out (`limit <name> --kind auth`, until AUTH_WAIT_S after the run ended, never extended by later
passes), **no try is counted**, and the same stage runs again (`again`) on the account the routing gives next for the
same model (`account_for`: the one build account, else the router's pick, else the console's account, the launcher's
own order). With no account left the step waits: its result says which account needs a sign-in, nothing is failed,
and when the account's time out is over the stage runs again by itself (a dead login costs nothing and ends in
seconds; a live one carries on). No data file here either: the step's result text says what it waits for (NEEDS_RE,
AGAIN_RE) and the launcher's events say when an account works again (`works_again`).

**An account out of usage is not a crash either, and never spins** (Dec 17 2026). When a run ends on a usage limit
(`hit` says `usage`: its 5-hour, weekly or a model's own limit, or out of credit), `account_out` names the account the
same way, kind `usage`: the router benches it until its real reset (`limit <name> --kind usage`, which reads the reset
from the message or the run's rate_limit_event; a weekly limit with none named: a day), **no try is counted**, and the
same stage runs again on another account the routing allows for the model, or waits until the reset. `account_for`
treats every account out for that model (a sign-in or a limit) as out, so nothing is launched on one. Never a spin: a
usage limit is marked only in the first USAGE_MARK_S after its run ended (a later pass never pushes the reset out), and
a run is never started again on the account that just hit its limit within USAGE_BACKOFF_S of that run's end, even when
the router lost the mark; it waits instead. The step's result says which account is out and until when (OUT_RE).
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from . import hang, launcher
from . import tries   # it reads this module too, inside its functions only: neither needs the other while loading

TRIES = 3
MODEL = "fable"
STAGES = [*(f"t{n}" for n in range(1, TRIES + 1)), "fix", f"t{TRIES + 1}"]
LOG_LINES = 80
LOG_CHARS = 6000
LAUNCH_RE = re.compile(r"^launch failed \(try (\d+) of \d+\)")
FIX_LIBRARY = ["_claude/fix-library", "_claude/memory/docs/fix-library.md"]
AUTH_WAIT_S = 10 * 60  # how long a dead login stays out before it gets another try (the router's own auth time out)
USAGE_MARK_S = 15 * 60     # a usage limit is marked out only this soon after its run ended (never pushed out later)
USAGE_BACKOFF_S = 30 * 60  # never start again on the account that just hit its limit sooner than this after the run
PROBE_S = 5 * 60       # a run that is still going this long after its login was dead: the login works again
HANG_S = hang.hang_s(None)   # all three signs of host/hang.py show nothing this long (5 min unless hangMinutes is set): the run is stopped and counts as a failed try
HUNG_MARK = "[pipeline] hang stop: "   # the last line of a stopped run's log: the step's line (hung_mark / hung_note)
HUNG_EXIT = 124        # the exit a stopped hung run is read as (timeout's own code)
RESTARTS = 2           # a run stopped from outside is started again this often in a row; after that it is a failed try
RESTART_RE = re.compile(r"no try was used \(restart (\d+) of \d+\)")
LEFT_TEST_S = 10 * 60  # one test file's time limit when what a run left is checked (tries.left)
TRY_FILES = "/*.try.md"   # a try's own note in its worktree (tries.try_file): kept out of git, so it is never a step's file
KEPT_RE = {k: re.compile(rf"^{k.upper()}:[ \t]*(.+)$", re.M) for k in ("stopped", "own", "left", "fine")}   # the pipeline's lines in a try file
ACCT = r"[a-z0-9][a-z0-9-]{0,31}"
ACCT_RE = re.compile(f"^{ACCT}$")
NEEDS_RE = re.compile(rf"\b({ACCT}) needs a sign-in")
AGAIN_RE = re.compile(rf"\btrying ({ACCT}) again\b")
OUT_RE = re.compile(rf"\b({ACCT}) (?:is out until|hit its usage limit)\b")


def ref(step_id: str, stage: str) -> str:
    return f"refs/pv1-jam/{step_id}/{stage}"


def stage_of(wt: Path, step_id: str) -> str:
    """The stage a step is on in this worktree: the furthest one with a ref, else t1."""
    try:
        have = {r.rsplit("/", 1)[-1] for r in launcher._git(wt, "for-each-ref", "--format=%(refname)", f"refs/pv1-jam/{step_id}/")}
    except RuntimeError:
        have = set()
    return next((s for s in reversed(STAGES) if s in have), STAGES[0])


def markers(step_id: str, start: bool = False) -> list[str]:
    """The marker refs one step has in the repo: its jam stages (`refs/pv1-jam/<step>/…`) and, with `start`, its start
    commit (`refs/pv1/<step>`). Refs belong to the repo, not to a worktree: removing a build's worktree leaves them."""
    if not launcher.ID_RE.match(step_id or ""):
        return []
    try:
        return launcher._git(launcher.root(), "for-each-ref", "--format=%(refname)", f"refs/pv1-jam/{step_id}/",
                             *([launcher.start_ref(step_id)] if start else []))
    except RuntimeError:
        return []


def clear_step(step_id: str, start: bool = False) -> list[str]:
    """Remove one step's retry markers (and, with `start`, its start commit), so its next first try is read as a first
    try. The jam of Dec 25 2026 (build p-c13103b7): a build stopped after a retry left `t2` / `t3` behind; sent again,
    the step was read as being on `t3` and the pipeline waited for a run that was never started. Returns what it removed."""
    gone = []
    for r in markers(step_id, start):
        try:
            launcher._git(launcher.root(), "update-ref", "-d", r)
            gone.append(r)
        except RuntimeError:
            pass
    return gone


def clear_build(item: dict[str, Any]) -> list[str]:
    """Remove every marker a build left in the repo: each step's retry markers and start commit, and its fix runs'
    start commits (`refs/pv1/<build id>/fix<n>`). Called when a build is stopped and when it has landed."""
    gone: list[str] = []
    for st in item.get("steps") or []:
        gone += clear_step(str(st.get("id") or ""), start=True)
    bid = str(item.get("id") or "")
    if launcher.ID_RE.match(bid):
        try:
            # its fix runs' start commits, and what it kept of steps that moved out (the records of the moves, the
            # journal of one cut off, the head its second look saw); the kept branches are the sub builds', not its own
            for r in launcher._git(launcher.root(), "for-each-ref", "--format=%(refname)", f"refs/pv1/{bid}/", f"{MOVED_REFS}/{bid}/",
                                   f"refs/pv1-move/{bid}", look_ref(bid)):
                launcher._git(launcher.root(), "update-ref", "-d", r)
                gone.append(r)
        except RuntimeError:
            pass
    return gone


MISSING_EXIT = 127     # the exit a run that was never started is read as (the shell's "not found")


def session_of(name: str) -> str:
    """The tmux session of a run that is going now (`axf-<name>` / `axf-<name>-HHMMSS`), '' when there is none."""
    import shutil
    if not shutil.which("tmux"):
        return ""
    try:
        out = subprocess.run(["tmux", "list-sessions", "-F", "#S"], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    mine = re.compile(r"^axf-" + re.escape(name) + r"(-\d{6})?$")
    return next((x for x in out.stdout.split() if mine.match(x)), "")


def missing(wt: Path, name: str, brief: Path) -> bool:
    """A run that was never started: it has no brief, no log, no raw stream and no session. Such a run is never waited
    on (it would never end, and with nothing written it is never seen as hung either): `collect` drops the stage's
    marker and reads the stage before it, or reads the step's first run as failed."""
    return not brief.exists() and not (wt / f"{name}.log").exists() and not (wt / f"{name}.jsonl").exists() and not session_of(name)


def drop_stage(wt: Path, step_id: str, stage: str) -> None:
    """Take back one stage's marker (a stage whose run was never started)."""
    try:
        launcher._git(wt, "update-ref", "-d", ref(step_id, stage))
    except RuntimeError:
        pass


def next_stage(stage: str) -> str | None:
    i = STAGES.index(stage) + 1
    return STAGES[i] if i < len(STAGES) else None


def label(stage: str) -> str:
    """'try 2 of 3' | 'fix run after 3 failed tries' | 're-run after the fix run'."""
    if stage == "fix":
        return f"fix run after {TRIES} failed tries"
    n = int(stage[1:])
    return f"try {n} of {TRIES}" if n <= TRIES else "re-run after the fix run"


def run_name(base: str, stage: str) -> str:
    """The run name of a stage: the step's own name for t1, else cut so `-<stage>` survives the launcher's 48."""
    return base if stage == STAGES[0] else f"{base[:launcher.NAME_MAX - len(stage) - 1]}-{stage}"


def brief_file(base: str, stage: str) -> Path:
    p = Path(base)
    return p if stage == STAGES[0] else p.with_name(f"{p.stem}-{stage}.md")


def log_tail(wt: Path, name: str) -> str:
    """The last lines of a run's log in the worktree (the launcher's --log), '' when it left none."""
    f = wt / f"{name}.log"
    try:
        lines = f.read_text(errors="replace").splitlines()
    except OSError:
        return ""
    return "\n".join(lines[-LOG_LINES:])[-LOG_CHARS:]


def quiet_s(wt: Path, name: str, now: float | None = None, start: float = 0.0) -> float:
    """Seconds since a run last wrote to its log or its raw stream. A run that has written neither yet counts from
    `start` (when it was launched: its brief file's time), so one that never says a word is quiet too; 0 without it."""
    times = []
    for f in (wt / f"{name}.log", wt / f"{name}.jsonl"):
        try:
            times.append(f.stat().st_mtime)
        except OSError:
            pass
    last = max(times) if times else start
    return max(0.0, (time.time() if now is None else now) - last) if last else 0.0


def with_tests(brief: str) -> str:
    """A brief with the lines every run gets on its tests (hang.BRIEF_LINES: in the foreground, with a time limit,
    never end on "still running"); a brief that has them is left as it is."""
    if not brief.strip() or hang.BRIEF_LINES in brief:
        return brief
    return brief.rstrip() + "\n\n" + hang.BRIEF_LINES + "\n"


def hung_line(res: dict[str, Any], stopped: dict[str, Any] | None = None) -> str:
    """The step's line for a run the hang check stopped, short enough for a step's result: how long it was silent,
    what it was doing last, and that it was stopped (`res` = hang.check's answer, `stopped` = hang.stop's)."""
    s = int(res.get("silentS") or 0)
    doing = str(res.get("doing") or "").strip()
    return (f"the run was silent for {f'{s // 60} min' if s >= 60 else f'{s} s'} (no output, no file written, no processor time used); "
            f"the last thing it did: {doing[:160] if doing else 'nothing, it never wrote a word'}; "
            f"it was stopped" + (f" ({stopped['text']})" if stopped and stopped.get("text") else ""))


def hung_mark(wt: Path, name: str, line: str) -> bool:
    """Leave the step's line as the last line of a stopped run's log (no data file: the log is the record). The next
    pass, a new process, reads it with `hung_note`, and the next try's brief gets it with the log's tail."""
    try:
        with open(wt / f"{name}.log", "a", encoding="utf-8") as fh:
            fh.write("\n" + HUNG_MARK + " ".join(line.split()) + "\n")
        return True
    except OSError:
        return False


def hung_note(wt: Path, name: str, launched: float = 0.0) -> str:
    """The step's line of a run the hang check stopped ('' when it did not): the last line of its log, when that is
    the hang stop's and was written after this run was launched (a run of the same name sent again is not the old one)."""
    f = wt / f"{name}.log"
    try:
        if f.stat().st_mtime < launched - 1:
            return ""
        with open(f, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            fh.seek(max(0, fh.tell() - 4000))
            lines = [x for x in fh.read().decode("utf-8", "replace").splitlines() if x.strip()]
    except OSError:
        return ""
    return lines[-1][len(HUNG_MARK):].strip() if lines and lines[-1].startswith(HUNG_MARK) else ""


def stop_run(name: str) -> str:
    """Stop a hung run: kill its tmux session (the launcher's `axf-<name>`, or `axf-<name>-HHMMSS` when that name was
    taken), which ends the claude process under it. Never touches another run's session. Returns what it did."""
    import shutil
    if not shutil.which("tmux"):
        return "no tmux here: nothing to stop"
    hit = stop_runs([name])
    return f"stopped {', '.join(hit)}" if hit else "its session was already gone"


def stop_runs(names: list[str]) -> list[str]:
    """Stop every run of these names at once (one tmux read): the sessions `axf-<name>` / `axf-<name>-HHMMSS`, exactly
    those and nothing else. Returns the sessions stopped ([] when none was running or there is no tmux)."""
    import shutil
    if not names or not shutil.which("tmux"):
        return []
    try:
        out = subprocess.run(["tmux", "list-sessions", "-F", "#S"], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return []
    mine = re.compile(r"^axf-(" + "|".join(re.escape(n) for n in sorted(set(names))) + r")(-\d{6})?$")
    hit = [x for x in out.stdout.split() if mine.match(x)]
    for s in hit:
        try:
            subprocess.run(["tmux", "kill-session", "-t", f"={s}"], capture_output=True, timeout=20)
        except (OSError, subprocess.TimeoutExpired):
            pass
    return hit


def fix_library(wt: Path) -> list[str]:
    """Where a fix library is, when there is one: in the checkout (FIX_LIBRARY) or the pipeline's data folder."""
    out = [p for p in FIX_LIBRARY if (wt / p).exists()]
    lib = launcher.data_dir() / "fix-library"
    return out + ([str(lib)] if lib.exists() else [])


def _failures(history: list[dict[str, str]]) -> str:
    parts = []
    for h in history:
        tail = f"\nLog (last lines):\n```\n{h['log']}\n```" if h.get("log") else "\n(it left no log)"
        parts.append(f"{label(h['stage']).capitalize()}: {h['why']}{tail}")
    return "\n\n".join(parts)


def retry_brief(brief: str, stage: str, history: list[dict[str, str]], since: str, records: list[dict[str, Any]] | None = None,
                try_path: str | Path = "", last: dict[str, Any] | None = None, work: dict[str, Any] | None = None) -> str:
    """A re-run's brief (tries.next_brief): it starts with why the last try failed, says whether to take another way
    or to keep the work and finish it, holds every try so far (`records`, else made from `history`) with what it did
    and why it stopped, and tells the run to name what it does differently in `try_path`. Then the step's own brief
    (with what the fix run said when the last run was the fix run) and how the worktree stands."""
    recs = records if records is not None else [tries.record(try_n(h["stage"]), "", h["why"]) for h in history]
    prev = history[-1] if history else {}
    body = with_tests(brief).rstrip()
    if prev.get("stage") == "fix":
        body += ("\n\nThe run before this one was the fix run: it looked at why this step kept failing and repaired what it "
                 "found. It did not do the step; what it said last is at the end of its log, above.")
    return tries.next_brief(body, try_n(stage), recs, since, try_path or "<this run's name>.try.md in the worktree",
                            last=last, work=work, log=prev.get("log") or "")


def fix_brief(item: dict[str, Any], step: dict[str, Any], history: list[dict[str, str]], since: str, library: list[str], known: str = "") -> str:
    """The fix run's brief: the step, every failure with its log tail, the fix library, what it may and may not do."""
    files = ", ".join(step.get("files") or []) or "(no list: it may touch anything)"
    lib = ("Fix library (read it first: a known failure may already have its fix there):\n" + "\n".join(f"- {p}" for p in library)) if library else ""
    return "\n\n".join(x for x in [
        f"Fix run: step {step.get('title') or step['id']!r} of build {item.get('title') or item['id']!r} failed {TRIES} times in a row. "
        "Find out why and repair the cause, so its next run can finish. You do not do the step: it re-runs right after you.",
        "The step's brief:\n```\n" + (step.get("brief") or "").strip() + "\n```",
        f"The step's files: {files}",
        "The failures:\n\n" + _failures(history),
        lib,
        ("Fix Library (failures seen before, each with what fixes it; read it first):\n" + known.strip()) if known.strip() else "",
        f"This worktree holds what the tries left (the step started from commit {since}: `git status`, `git diff {since}`).",
        "Done means:\n"
        "1. You say in two or three lines at the end what made the step fail and what you changed (the re-run reads them).\n"
        "2. The cause is repaired where it can be: a broken or half-set-up environment, a stale lock, leftovers of the tries, "
        f"a file outside the step's list that a try changed (put it back as it was at {since}).\n"
        "3. Nothing outside the step's files is left changed, and no check, test, rule or baseline is weakened, skipped or deleted.\n"
        "4. What you repaired is left in this worktree, committed (where this brief says to commit your work it means your "
        "repair, never the step); never push or open a PR yourself.\n"
        "5. If the step cannot be done as written, say exactly why in your last lines and change nothing else.",
        hang.BRIEF_LINES,
    ] if x)


def try_brief(item: dict[str, Any], step: dict[str, Any], lp: dict[str, Any], stage: str, history: list[dict[str, str]], since: str,
              library: str = "") -> str:
    """The brief of a stage past t1, built by tries.next_brief from the tries kept in the step's worktree: the fix
    run's (its own brief as the body) and every re-run's (the step's brief as the body)."""
    wt = Path(lp["worktree"])
    lp = {**lp, "brief": with_origin(item, lp["brief"])}   # a sub build: where it came from and where the unfinished work is
    prev = STAGES[STAGES.index(stage) - 1]
    recs = try_records(wt, lp["name"], prev, history[-1]["why"] if history else "", told=False)
    hist = [{**h, "why": next((r["stopped"] for r in recs if r["n"] == try_n(h["stage"])), h["why"])} for h in history]
    k = kept(wt, run_name(lp["name"], prev))
    last = {"own": k["own"] != "no", "kind": "step" if k["own"] != "no" else "died", "why": recs[-1]["stopped"]}
    work = {"why": k["left"], "committed": ["the work it left"] if k["fine"] == "yes" else [], "uncommitted": []} if k["left"] or k["fine"] else None
    path = tries.try_file(wt, run_name(lp["name"], stage))
    if stage == "fix":
        body = fix_brief(item, step, hist, since, fix_library(wt), library)
        return tries.next_brief(body, try_n(stage), recs, since, path, last=last, work=work, log=hist[-1].get("log", "") if hist else "")
    return retry_brief(lp["brief"], stage, hist, since, records=recs, try_path=path, last=last, work=work)


def plan(item: dict[str, Any], step_id: str, stage: str, history: list[dict[str, str]], since: str, library: str = "") -> dict[str, Any]:
    """The launch plan of a stage past t1: the step's own plan on Fable, with the stage's run name, brief and log."""
    lp = launcher.launch_plan(item, step_id)
    step = next(s for s in item.get("steps") or [] if s.get("id") == step_id)
    pol = launcher.policy()
    name, bf = run_name(lp["name"], stage), brief_file(lp["briefFile"], stage)
    brief = try_brief(item, step, lp, stage, history, since, library)
    argv = ["bash", str(launcher.headless()), "--name", name, "--brief", str(bf), "--log", f"{name}.log",
            "--", "--model", pol["ids"][MODEL], *launcher.CLAUDE_ARGS]
    return {**lp, "stage": stage, "model": MODEL, "modelId": pol["ids"][MODEL], "name": name, "briefFile": str(bf), "brief": brief,
            "prepare": [], "argv": argv, "since": since}


def history(wt: Path, base_name: str, upto: str, why: str) -> list[dict[str, str]]:
    """Every stage that ran up to `upto`, with its log tail; `why` is the failure of the last one (the earlier ones'
    words are in their logs)."""
    done = STAGES[:STAGES.index(upto) + 1]
    return [{"stage": s, "why": why if s == upto else "it did not finish the step", "log": log_tail(wt, run_name(base_name, s))} for s in done]


def start(item: dict[str, Any], step_id: str, stage: str, why: str, since: str, library: str = "") -> dict[str, Any]:
    """Launch a stage past t1: mark it (its ref), write its brief, start the launcher. Returns the plan + {pid}.
    Raises RuntimeError / OSError when the launch fails (the ref is taken back, so the stage is tried again)."""
    lp = launcher.launch_plan(item, step_id)
    wt = Path(lp["worktree"])
    prev = STAGES[STAGES.index(stage) - 1]
    keep_out(wt)   # the try file this run is told to write is never a file of the step
    try:
        tries.try_file(wt, run_name(lp["name"], stage)).unlink()   # a note an earlier trip of this stage left is not this run's
    except OSError:
        pass
    p = plan(item, step_id, stage, history(wt, lp["name"], prev, why), since, library)
    launcher._git(wt, "update-ref", ref(step_id, stage), since)
    try:
        run = launcher.start_step(p)
    except (RuntimeError, OSError):
        launcher._git(wt, "update-ref", "-d", ref(step_id, stage))
        raise
    return {**p, **run}


# ── the tries: one record each, kept in the run's own try file ─────────────────────────────────────────────────────

def try_n(stage: str) -> int:
    """The number of a stage's try: t1 = 1, t2 = 2, t3 = 3, the fix run = 4, the run after it = 5."""
    return STAGES.index(stage) + 1


def keep_out(wt: Path) -> None:
    """Keep the tries' own notes (TRY_FILES) out of git for every worktree of the repo (its common info/exclude), the
    way the launcher keeps its logs out: a try file is never a file the step changed. Raises RuntimeError / OSError."""
    common = Path(launcher._git(wt, "rev-parse", "--git-common-dir")[0])
    f = (common if common.is_absolute() else wt / common) / "info" / "exclude"
    have = f.read_text().splitlines() if f.is_file() else []
    if TRY_FILES not in have:
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text("\n".join([*have, "# pipeline: a try's own note (host/tries.py)", TRY_FILES]) + "\n")


def kept(wt: Path, name: str) -> dict[str, str]:
    """The pipeline's own lines in a run's try file: {stopped: why the try stopped, own: yes | no (a death that was not
    the step's), left: what it left, fine: yes | no (its work is kept and finished, or another way is taken)}; '' for
    a line that is not there."""
    try:
        text = tries.try_file(wt, name).read_text(errors="replace")[-20000:]
    except OSError:
        text = ""
    out = {}
    for k, rx in KEPT_RE.items():
        got = rx.findall(text)
        v = " ".join(got[-1].split()) if got else ""
        out[k] = "" if v == "-" else v
    return out


def keep_try(wt: Path, base: str, stage: str, stopped: str, last: dict[str, Any] | None = None, work: dict[str, Any] | None = None,
             fine: bool | None = None) -> bool:
    """Write down a try that stopped, in its own try file in the step's worktree (no data file: the run's note is the
    record, and it lasts over a restart): why it stopped, whether that was the step's own doing (`last` = its
    tries.sort_end), what it left (`work` = its tries.left) and whether that work is kept (`fine`; worked out from the
    two when not given). Written once: the same lines are never added twice. False when it could not be written (the
    next brief then has the reason it is handed, and no more)."""
    name = run_name(base, stage)
    died = bool(last) and not last.get("own", True)
    if fine is None:
        fine = died or bool(work and work.get("committed") and not work.get("uncommitted"))
    one = lambda x: " ".join(str(x or "").split())[:tries.WORDS]  # noqa: E731
    lines = {"stopped": one(stopped), "own": "no" if died else "yes", "left": one((work or {}).get("why")), "fine": "yes" if fine else "no"}
    if kept(wt, name) == lines:
        return True
    try:
        keep_out(wt)
        with open(tries.try_file(wt, name), "a", encoding="utf-8") as fh:
            fh.write("\n" + "".join(f"{k.upper()}: {v or '-'}\n" for k, v in lines.items()))
        return True
    except (RuntimeError, OSError, subprocess.TimeoutExpired):
        return False


def _did(wt: Path, name: str) -> str:
    """What a try did: its own DID line, else the last line of its log that is the run's (never the hang stop's)."""
    did = tries.read_try(wt, name)["did"]
    if did:
        return did
    tail = [x for x in log_tail(wt, name).splitlines() if x.strip() and not x.lstrip().startswith(("#", "──", "```", HUNG_MARK))]
    return " ".join(tail[-1].split())[:200] if tail else "it left no word of what it did"


def _way(stage: str, fine: bool) -> str:
    """What the next try does differently, until it has said so itself."""
    if stage == "fix":
        return "a fix run looks for why the step keeps failing and repairs the cause; it does not do the step"
    return f"{label(stage)} on {MODEL}: " + ("it keeps the work and finishes it" if fine else "it takes another way than the tries before it")


def try_records(wt: Path, base: str, upto: str, why: str = "", told: bool = True) -> list[dict[str, Any]]:
    """The records of the tries that stopped, t1 up to `upto`, read back from their try files: each exactly {"n",
    "did", "stopped", "next"} (tries.record). "stopped" is what was kept for the try (`keep_try`), else `why` for the
    last one, else that it did not finish the step; "did" is what the try wrote, else its log's last line; "next" is
    what the try after it wrote it does differently, else (with `told`, for the step's record) what it was told to
    do; '' after the last stage, and in a brief for a try that has not said it (a brief never puts words in its mouth)."""
    out = []
    for s in STAGES[:STAGES.index(upto) + 1]:
        name, k = run_name(base, s), kept(wt, run_name(base, s))
        nxt = next_stage(s)
        nx = (tries.read_try(wt, run_name(base, nxt))["different"] or (_way(nxt, k["fine"] == "yes") if told else "")) if nxt else ""
        out.append(tries.record(try_n(s), _did(wt, name), k["stopped"] or (why if s == upto else "") or "it did not finish the step", nx))
    return out


def clear_tries(wt: Path, base: str) -> None:
    """Remove the try files an earlier trip of a step left in its worktree: its next first try starts with none."""
    for s in STAGES:
        try:
            tries.try_file(wt, run_name(base, s)).unlink()
        except OSError:
            pass


def restarts(result: str) -> int:
    """How often in a row the step's run was started again after a stop from outside, read from its result text."""
    m = RESTART_RE.search(result or "")
    return int(m.group(1)) if m else 0


def launch_try(result: str) -> int:
    """Which launch try a failed launch was, read from the step's last result ('launch failed (try n of 3) …')."""
    m = LAUNCH_RE.match(result or "")
    return int(m.group(1)) + 1 if m else 1


# ── a dead login is not a crash ─────────────────────────────────────────────────────────────────────────────────────

def workers() -> Path | None:
    """The worker accounts router (deploy/claude-workers.mjs; AXF_PIPELINE_WORKERS points at another one, `off` turns
    the account handling off). None when it is not there: a run that died is then a plain crash, as before."""
    w = os.environ.get("AXF_PIPELINE_WORKERS") or str(launcher.root() / "deploy/claude-workers.mjs")
    return Path(w) if w != "off" and Path(w).is_file() else None


def _workers(*args: str) -> str:
    """One call on the router; '' when it is not there, failed or said nothing."""
    w = workers()
    if w is None:
        return ""
    try:
        out = subprocess.run(["node", str(w), *args], capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return out.stdout.strip() if out.returncode == 0 else ""


def _json(*args: str) -> dict[str, Any] | None:
    try:
        v = json.loads(_workers(*args, "--json") or "null")
    except ValueError:
        return None
    return v if isinstance(v, dict) else None


def _at(iso: Any) -> float:
    try:
        return datetime.fromisoformat(str(iso or "").replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def account_out(wt: Path, name: str, end: dict[str, Any]) -> dict[str, str] | None:
    """The account that was out when this run ended, and why: {account, kind: auth (its login was dead) | usage (it hit
    a usage limit: 5-hour, weekly, a model's own, or out of credit)}; None = the run ended on something else. The run
    failed, the router reads the sign-in failure or the limit in its log, and the launcher's end line (or the log's
    login line) names the account."""
    code = end.get("exit")
    if not code or workers() is None:
        return None
    log = wt / f"{name}.log"
    kind = _workers("hit", "--log", str(log), "--exit", str(code))
    if kind not in ("auth", "usage"):
        return None
    acct = str(end.get("account") or "")
    if not ACCT_RE.match(acct):
        try:
            m = re.search(rf"^# login ({ACCT})\b", log.read_text(errors="replace")[:4000], re.M)
        except OSError:
            m = None
        acct = m.group(1) if m else ""
    return {"account": acct, "kind": kind} if acct else None


def dead_login(wt: Path, name: str, end: dict[str, Any]) -> str:
    """The account whose login was dead when this run ended ('' = it ended on something else, a usage limit included)."""
    o = account_out(wt, name, end)
    return o["account"] if o and o["kind"] == "auth" else ""


def _short(model_id: str) -> str:
    """The policy's short name of a model id (fable, opus), the name the router's per-model limits use."""
    try:
        ids = launcher.policy().get("ids") or {}
    except Exception:  # noqa: BLE001 — no policy: the id itself
        ids = {}
    return next((k for k, v in ids.items() if v == model_id), model_id)


def _models() -> list[str]:
    """The policy's short model names (a usage window named after one is that model's own limit)."""
    try:
        return list((launcher.policy().get("ids") or {}).keys())
    except Exception:  # noqa: BLE001
        return []


def _out_for(row: dict[str, Any], model: str) -> dict[str, str] | None:
    """Whether an account is out for this model, the way the router's routing rows read it: its limit (a limit for one
    model only does not hold back another), else a subscription with no usage left in its window. {kind, until, reason}."""
    lim = row.get("limited") or {}
    if lim and not (lim.get("models") and model not in lim["models"]):
        return {"kind": str(lim.get("kind") or "usage"), "until": str(lim.get("until") or ""), "reason": str(lim.get("reason") or "")}
    use = row.get("usage") or {}
    win = str(use.get("window") or "")
    if row.get("kind") == "subscription" and (row.get("usageLeft") if row.get("usageLeft") is not None else 1) <= 0:
        own = next((m for m in _models() if m in win.lower()), "")
        if not own or own == model:
            return {"kind": "usage", "until": str(use.get("resetsAt") or ""), "reason": f"no usage left ({win or 'window'})"}
    return None


def say(accounts: list[str], out: dict[str, dict[str, str]] | None = None) -> str:
    """Who is out, in words: 'w1 needs a sign-in' for a dead login, 'w2 is out until <reset> (hit its weekly limit)',
    or 'w2 hit its usage limit' when its reset is not known (any more)."""
    out = out or {}

    def one(a: str) -> str:
        o = out.get(a) or {}
        if o.get("kind") == "usage":
            if not o.get("until"):
                return f"{a} hit its usage limit"
            return f"{a} is out until {o['until']}" + (f" ({o['reason']})" if o.get("reason") else "")
        return f"{a} needs a sign-in"
    return " and ".join(one(a) for a in accounts)


def account_for(model_id: str) -> dict[str, Any]:
    """The account a run on this model would get now, in the launcher's own order: the one build account when one is
    picked, else the router's pick, else the console's account. Returns {go, account, needs: [accounts out for this
    model], out: {name: {kind: auth | usage, until, reason}}, why}. go = False only when the account it would land on
    is out (a dead login or a usage limit) and the routing allows no other."""
    s = _json("status")
    if s is None:
        return {"go": True, "account": "", "needs": [], "out": {}, "why": ""}
    model = _short(model_id)
    rows = [a for a in s.get("accounts") or [] if isinstance(a, dict) and a.get("name")]
    outs = {a["name"]: o for a in rows if (o := _out_for(a, model))}
    out = sorted(outs)
    pick = str(s.get("buildAccount") or "")
    if pick:
        return {"go": pick not in out, "account": pick, "needs": out, "out": outs, "why": f"{pick} is the one build account, so no other account takes over"}
    d = _json("test", "--model", model_id) or {}
    if d.get("state") == "run" and d.get("account") and str(d["account"]) not in out:
        return {"go": True, "account": str(d["account"]), "needs": out, "out": outs, "why": str(d.get("why") or "")}
    active = next((a["name"] for a in rows if a.get("active")), "")
    return {"go": active not in out, "account": active, "needs": out, "out": outs,
            "why": f"the routing allows no other account for {model_id}" + (f" ({str(d['why'])[:160]})" if d.get("why") else "")}


def mark_out(acct: str, end: dict[str, Any], log: Path, now: float | None = None, kind: str = "auth") -> bool:
    """Mark an account out. A dead login (`limit <name> --kind auth`): until AUTH_WAIT_S after its run ended. A usage
    limit (`limit <name> --kind usage`, the router reads the real reset from the log and the run's stream): only in the
    first USAGE_MARK_S after the run ended. Either way the end is fixed by the run, so marking again on a later pass
    never keeps the account out longer. False once that time is over."""
    now = time.time() if now is None else now
    ended = _at(end.get("at")) or now
    if kind == "usage":
        if now >= ended + USAGE_MARK_S:
            return False
        raw = log.with_suffix(".jsonl")
        _workers("limit", acct, "--kind", "usage", "--log", str(log), *(["--raw", str(raw)] if raw.is_file() else []))
        return True
    until = ended + AUTH_WAIT_S
    if now >= until:
        return False
    _workers("limit", acct, "--kind", "auth", "--until", str(int(until * 1000)), "--log", str(log))
    return True


def too_soon(acct: str, on: str, end: dict[str, Any], kind: str, now: float | None = None) -> bool:
    """Never a spin: a run is not started again on the account that just hit its usage limit (the routing gave it back,
    e.g. the router lost the mark or read a reset already past) until USAGE_BACKOFF_S after that run ended."""
    if kind != "usage" or on not in ("", acct):
        return False
    now = time.time() if now is None else now
    return now < (_at(end.get("at")) or now) + USAGE_BACKOFF_S


def again(plan_: dict[str, Any], end: dict[str, Any]) -> dict[str, Any]:
    """Run a launch plan once more under the same name, with the brief it already had (no try is counted, no stage is
    added). The brief file's time is moved past the old run's end line, so that line is never taken for the new run's
    (launcher.run_end reads ends at or after the brief). Raises like launcher.start_step."""
    bf = Path(plan_["briefFile"])
    p = {**plan_, "prepare": [], "brief": bf.read_text() if bf.exists() else plan_["brief"]}
    run = launcher.start_step(p)
    t = max(time.time(), _at(end.get("at")) + 1.001)
    os.utime(bf, (t, t))
    return {**p, **run}


def stage_plan(item: dict[str, Any], step_id: str, stage: str, since: str) -> dict[str, Any]:
    """The launch plan of the stage a step is on (its brief is read from its file by `again`)."""
    return {**launcher.launch_plan(item, step_id), "since": since} if stage == STAGES[0] else plan(item, step_id, stage, [], since)


def waits_on(result: str, started: float, now: float | None = None) -> dict[str, str] | None:
    """What a running step's result says about an account: {account, state: moved} while it runs on another account
    because that one needs a sign-in (kind: usage when it is out on a usage limit instead), {account, state: probe} for the first PROBE_S of a run that tries it again."""
    m = NEEDS_RE.search(result or "")
    if m:
        return {"account": m.group(1), "state": "moved"}
    m = OUT_RE.search(result or "")
    if m:
        return {"account": m.group(1), "state": "moved", "kind": "usage"}
    m = AGAIN_RE.search(result or "")
    if m and (time.time() if now is None else now) - started < PROBE_S:
        return {"account": m.group(1), "state": "probe"}
    return None


def works_again(acct: str, since: float, now: float | None = None) -> bool:
    """Whether an account has worked since `since` (epoch seconds), by the launcher's own events: a run on it ended
    clean or cost something (a dead login costs nothing), or one has been going on it for over PROBE_S."""
    now = time.time() if now is None else now
    f = Path(os.environ.get("AXF_HEADLESS_DIR") or "/var/tmp/axf-headless") / "events.jsonl"
    try:
        lines = f.read_text(errors="replace").splitlines()[-5000:]
    except OSError:
        return False
    going: dict[str, float] = {}
    for line in lines:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if not isinstance(e, dict) or e.get("account") != acct or _at(e.get("at")) < since:
            continue
        ses = str(e.get("session") or e.get("name") or "")
        if e.get("event") == "session-login":
            going[ses] = _at(e.get("at"))
        elif e.get("event") == "session-end":
            going.pop(ses, None)
            if e.get("exit") == 0 or (e.get("costUsd") or 0) > 0:
                return True
    return any(now - t > PROBE_S for t in going.values())


# ── one failed try: the step leaves for a sub build, and the rest lands (host/subbuild.py) ─────────────────────────

MOVED_REFS = "refs/pv1-moved"   # refs/pv1-moved/<build id>/<sub id>: the record of one move, as Build Studio is told it
SUB_N_RE = re.compile(r"^sub(\d+)-")
OUT_LINE = "pv1-out: "          # the line a take-out commit carries (subbuild._take_out): "pv1-out: <step id>"
GIT_ME = ["-c", "user.name=pipeline", "-c", "user.email=pipeline@devconsole"]


def look_ref(bid: str) -> str:
    """Where the head the build's second look last saw is kept (its tests ran green on what was left there)."""
    return f"refs/pv1-look/{bid}"


def is_sub(build: dict[str, Any]) -> bool:
    """A sub build: its record has `parentId` (the build a failed step of it came from)."""
    return bool(build.get("parentId"))


def origin(build: dict[str, Any]) -> dict[str, Any]:
    """A sub build's `origin`: {failedStep, why, branch, tries: [{n, did, stopped, next}]}; {} when it has none."""
    o = build.get("origin")
    return o if isinstance(o, dict) else {}


def _blob(text: str) -> str:
    out = subprocess.run(["git", "-C", str(launcher.root()), "hash-object", "-w", "--stdin"], input=text, capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(f"git hash-object failed: {out.stderr.strip()[:200]}")
    return out.stdout.strip()


def keep_move(bid: str, record: dict[str, Any]) -> None:
    """Write a move down as the host's own record, in the repo (no data file: it outlives a restart and is written in
    one go). Written again for the same sub build it replaces what was there (the second look adds steps)."""
    if not launcher.ID_RE.match(bid or "") or not launcher.ID_RE.match(str(record.get("subId") or "")):
        raise ValueError("a build id and a sub build id are required")
    launcher._git(launcher.root(), "update-ref", f"{MOVED_REFS}/{bid}/{record['subId']}", _blob(json.dumps(record)))


def moves(bid: str) -> list[dict[str, Any]]:
    """The moves of a build the host wrote down (`keep_move`), in the order they were made."""
    if not launcher.ID_RE.match(bid or ""):
        return []
    root, out = launcher.root(), []
    try:
        refs = launcher._git(root, "for-each-ref", "--format=%(refname)", f"{MOVED_REFS}/{bid}/")
    except RuntimeError:
        return []
    for r in refs:
        got = subprocess.run(["git", "-C", str(root), "cat-file", "-p", r], capture_output=True, text=True, timeout=60)
        try:
            rec = json.loads(got.stdout) if got.returncode == 0 else None
        except ValueError:
            rec = None
        if isinstance(rec, dict) and rec.get("subId") and isinstance(rec.get("steps"), list):
            out.append(rec)
    n = lambda rec: int(m.group(1)) if (m := SUB_N_RE.match(str(rec["subId"]))) else 0  # noqa: E731
    return sorted(out, key=n)


def with_moves(build: dict[str, Any]) -> dict[str, Any]:
    """The build with its `moved` list as the host knows it: the list on its record when Build Studio hands it out,
    the host's own records (`moves`; the fuller one wins), and, for a move the host has no record of any more, the
    steps Build Studio marked `movedTo`. host/runner.py and host/subbuild.py read who left from it."""
    recs: dict[str, dict[str, Any]] = {}
    for m in build.get("moved") or []:
        if isinstance(m, dict) and m.get("subId"):
            recs[str(m["subId"])] = m
    for m in moves(str(build.get("id") or "")):
        recs[str(m["subId"])] = m
    for st in build.get("steps") or []:
        to = str(st.get("movedTo") or "")
        if to and str(st.get("id")) not in {str(x) for m in recs.values() for x in m.get("steps") or []}:
            recs.setdefault(to, {"subId": to, "steps": []})
            recs[to] = {**recs[to], "steps": [*recs[to]["steps"], str(st.get("id"))]}
    if not recs:
        return build
    return {**build, "moved": list(recs.values())}


def stop_whole(names: list[str]) -> list[str]:
    """Stop the runs of these names with everything they started (hang.stop: the run's whole process tree, its tests
    in the background too, then its session), exactly those runs and nothing else. → the sessions that were stopped."""
    import shutil
    if not names or not shutil.which(hang.TMUX[0]):
        return []
    mine = re.compile(r"^axf-(" + "|".join(re.escape(n) for n in sorted(set(names))) + r")(-\d{6})?$")
    hit = []
    for ses in (hang._tmux("list-sessions", "-F", "#S") or "").split():
        m = mine.match(ses)
        if not m:
            continue
        try:
            hang.stop(hang.Run(m.group(1), launcher.data_dir()))
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            pass
        hang.forget(m.group(1))
        hit.append(ses)
    return list(dict.fromkeys([*hit, *stop_runs(names)]))   # a session that is still there is closed the plain way


def settle(build: dict[str, Any], tell: Any = None) -> dict[str, Any] | None:
    """Finish (or undo) a move of this build that was begun and cut off in the middle (a stop, a restart): never left
    half. None = there was none. A move that is whole is written down (`keep_move`) and its journal closed: from then
    on the host's record is what is told to Build Studio. Raises RuntimeError when git fails (the journal stays, the
    next pass finishes it)."""
    from . import subbuild
    b = with_moves(build)
    got = subbuild.resume(b, tell=tell, stop=stop_whole)
    if got is None:
        return None
    if got["state"] == "moved":
        keep_move(str(build["id"]), got["record"])
        subbuild.close(b)
    return got


def leave(build: dict[str, Any], step_id: str, why: str, stage: str = "t1", tell: Any = None,
          tries_so_far: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """After one failed try: ask host/subbuild.py who leaves, and move them out when something is left to land.
    → subbuild.move's answer: {state: moved, record, left, message, branch} the step and every step that needs it
    left the build (their runs stopped with everything they started, what they changed taken out and kept on its own
    branch); {state: already, record, left}; {state: none, why, steps, left} nothing would be left to land (or this is
    a sub build, or the work can't be taken out cleanly): the step keeps its tries in the build it is in.
    `tries_so_far` = the step's tries as they were kept in its worktree (`try_records`, read before the move removes
    it): they go on the record in place of the plain ones. `tell(text, key)` is called once, when the move is whole.
    The record of a whole move is written down (`keep_move`) before this returns."""
    from . import subbuild
    settle(build)   # a move begun before (for any step) is finished or undone first, and written down
    b = with_moves(build)
    got = subbuild.move(b, step_id, why, stage=stage, tell=tell, stop=stop_whole)
    if got["state"] != "moved":
        return got
    rec = got["record"]
    if tries_so_far and len(tries_so_far) == len(rec["tries"]):   # what each try said it did, with where the next one runs
        rec = {**rec, "tries": [{**t, "next": plain["next"]} if i == len(rec["tries"]) - 1 else dict(t)
                                for i, (t, plain) in enumerate(zip(tries_so_far, rec["tries"]))]}
    keep_move(str(build["id"]), rec)
    subbuild.close(b)
    return {**got, "record": rec}


def failed_here(build: dict[str, Any]) -> str:
    """The step of a sub build that carries the step that failed in the build it came from ('' = not a sub build): the
    step of that id (the steps moved with their ids); else, when the sub build's steps were designed again at its split
    and have ids of their own, the first step made from it (`covers`: the plan's steps a build step covers); else the
    sub build's first step, which every other step of a sub build needs."""
    if not is_sub(build):
        return ""
    failed = str(origin(build).get("failedStep") or "")
    steps = [s for s in build.get("steps") or [] if isinstance(s, dict)]
    ids = [str(s.get("id")) for s in steps]
    if failed in ids:
        return failed
    made = next((str(s.get("id")) for s in steps if failed and failed in [str(c) for c in s.get("covers") or []]), "")
    return made or (ids[0] if failed and ids else "")


def sub_stage(build: dict[str, Any], step_id: str) -> str | None:
    """The stage a step's first run in this build is. t1, except in a sub build for the step that failed in the build
    it came from (`failed_here`): its next try (t2 after one failed try: tries 2 and 3 on Fable, the fix run and the
    run after it are taken here). None = every try was used before it came here: the sub build fails and says why."""
    o = origin(build)
    if not is_sub(build) or failed_here(build) != str(step_id):
        return STAGES[0]
    from . import subbuild
    return subbuild.next_stage({"tries": o.get("tries") or []})


def with_origin(build: dict[str, Any], brief: str) -> str:
    """A sub build's step brief, with where the build came from: the step that failed, why, and where its unfinished
    work is. Any other build's brief is left as it is."""
    o = origin(build)
    if not is_sub(build) or not brief.strip() or "This build is a sub build" in brief:
        return brief
    title = next((str(s.get("title") or s.get("id")) for s in build.get("steps") or [] if str(s.get("id")) == failed_here(build)), str(o.get("failedStep") or "a step"))
    br = str(o.get("branch") or "")
    return (brief.rstrip() + "\n\n" + f"This build is a sub build: step {title!r} failed once in the build it came from ({str(o.get('why') or 'it failed')[:400]}) "
            "and moved here with the steps that need it. That build has landed without them; this one starts from main."
            + (f" The unfinished work is kept on branch {br} and was merged into this worktree when it was made (`git log origin/main..HEAD`, "
               f"`git diff origin/main`); if it is not there, read it from the branch. Keep what is right in it." if br else "") + "\n")


def seed_tries(wt: Path, base: str, tries_before: list[dict[str, Any]]) -> int:
    """Write the tries a step used before it came to a sub build (`origin.tries`) where a try's record is kept, its
    try file in the step's worktree, so the next try's brief holds all the failures so far and the step's record
    lists them (`try_records`). A try file that is there is left alone. → how many were written."""
    keep_out(wt)
    n = 0
    one = lambda x: " ".join(str(x or "").split())[:tries.WORDS]  # noqa: E731
    for t in tries_before or []:
        try:
            i = int(t.get("n") or 0)
        except (TypeError, ValueError, AttributeError):
            continue
        if not 1 <= i <= len(STAGES):
            continue
        f = tries.try_file(wt, run_name(base, STAGES[i - 1]))
        if f.exists():
            continue
        f.write_text(f"DID: {one(t.get('did')) or 'it left no word of what it did'}\nSTOPPED: {one(t.get('stopped')) or 'it did not finish the step'}\n"
                     "OWN: yes\nLEFT: -\nFINE: no\n")
        n += 1
    return n


def _rev(wt: Path, rev: str) -> str:
    out = subprocess.run(["git", "-C", str(wt), "rev-parse", "-q", "--verify", rev], capture_output=True, text=True, timeout=60)
    return out.stdout.strip() if out.returncode == 0 else ""


def sub_worktree(build: dict[str, Any]) -> dict[str, Any]:
    """A sub build's worktree, made once: off main as it is now (the build it came from has landed there), with the
    unfinished work from `origin.branch` merged in, and the work of steps that were taken out of that build after
    they had finished (subbuild's take-out commits on main, `pv1-out: <step>`) put back. A merge or a put-back that
    does not go cleanly is undone: the worktree is main, and the steps' briefs say where the work is.
    → {made, merged, back: [step ids put back], note}. One that is there is left as it is. Raises RuntimeError when
    the worktree itself cannot be made (nothing is left half: the next pass makes it)."""
    bid = str(build.get("id") or "")
    if not launcher.ID_RE.match(bid):
        raise ValueError("a build id is required")
    wt = launcher.data_dir() / "worktrees" / bid
    if wt.exists():
        return {"made": False, "merged": False, "back": [], "note": ""}
    root = launcher.root()
    launcher._git(root, "fetch", "-q", "origin", "main")
    launcher._git(root, "worktree", "prune")
    launcher._git(root, "worktree", "add", "-B", f"claude/pv1-{bid}", str(wt), launcher.BASE)
    run = lambda *a: subprocess.run(["git", "-C", str(wt), *GIT_ME, *a], capture_output=True, text=True, timeout=300)  # noqa: E731
    br = str(origin(build).get("branch") or "")
    merged, back, note = False, [], ""
    if br and _rev(root, f"refs/heads/{br}"):
        got = run("merge", "--no-ff", "--no-edit", "-m", f"Unfinished work from the build this sub build came from (branch {br})", br)
        if got.returncode == 0:
            merged = True
        else:
            run("merge", "--abort")
            run("reset", "-q", "--hard", launcher.BASE)
            note = f"the unfinished work on branch {br} could not be merged into main as it is now; it stays on the branch"
    elif br:
        note = f"the branch {br} with the unfinished work is not on this host"
    if merged:
        # the steps that moved here, under the ids they had in that build: this build's steps, and, when its steps
        # were designed again at its split, the plan's steps they were made from (`planSteps`, `covers`)
        mine = ({str(s.get("id")) for s in [*(build.get("steps") or []), *(build.get("planSteps") or [])] if isinstance(s, dict)}
                | {str(c) for s in build.get("steps") or [] if isinstance(s, dict) for c in s.get("covers") or []})
        try:
            log = launcher._git(wt, "log", "-n", "5000", "--format=%H %s%n%b%x00", launcher.BASE)
        except RuntimeError:
            log = []
        sha = ""
        for line in log:
            line = line.lstrip("\x00")
            if re.match(r"^[0-9a-f]{40} ", line):
                sha = line.split(" ", 1)[0]
            elif line.startswith(OUT_LINE) and line[len(OUT_LINE):].strip() in mine and sha:
                sid = line[len(OUT_LINE):].strip()
                if run("revert", "--no-edit", sha).returncode == 0:
                    back.append(sid)
                else:
                    run("revert", "--abort")
    return {"made": True, "merged": merged, "back": back, "note": note}


def start_sub(item: dict[str, Any], step_id: str, stage: str, apart: bool = False, library: str = "") -> dict[str, Any]:
    """The first run, in a sub build, of the step that failed in the build it came from: one of its later tries
    (`sub_stage`), started like any stage past t1 (`start`), with every failure so far from `origin.tries` written
    where the tries are kept (`seed_tries`), so its brief holds them all. `apart` = it works in a worktree of its own.
    Raises like `start`."""
    from . import together
    bid = str(item["id"])
    if apart:
        together.make(bid, step_id)
    lp = launcher.launch_plan(item, step_id)
    wt = Path(lp["worktree"])
    o = origin(item)
    seed_tries(wt, lp["name"], o.get("tries") or [])
    since = launcher._git(wt, "rev-parse", "HEAD")[0]
    launcher._git(wt, "update-ref", launcher.start_ref(step_id), since)
    try:
        return start(item, step_id, stage, str(o.get("why") or "it failed in the build this sub build came from"), since, library)
    except (RuntimeError, OSError):
        launcher._git(wt, "update-ref", "-d", launcher.start_ref(step_id))   # nothing was started: its next pass starts it again
        raise
