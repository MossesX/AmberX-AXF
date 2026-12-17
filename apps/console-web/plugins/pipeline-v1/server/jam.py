"""Pipeline v1's jam fix: a step whose run crashed or failed re-runs by itself, and is fixed by itself, before the
build is ever reported failed.

The ladder for one step (STAGES, in order):

    t1    the step's first run, on its own model (launcher.launch_plan)
    t2    a fresh session on Fable, its brief = the step's brief + what went wrong last time + the last log tail
    t3    the same again (TRIES = 3 tries in all)
    fix   a Fable fix run: it reads every failure so far (and the fix library when there is one), finds why the step
          keeps failing and repairs the cause in the build's worktree; it does not do the step
    t4    the step re-runs once more, with what the fix run said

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

from . import launcher

TRIES = 3
MODEL = "fable"
STAGES = [*(f"t{n}" for n in range(1, TRIES + 1)), "fix", f"t{TRIES + 1}"]
LOG_LINES = 80
LOG_CHARS = 6000
LAUNCH_RE = re.compile(r"^launch failed \(try (\d+) of \d+\)")
FIX_LIBRARY = ["_claude/fix-library", "_claude/memory/docs/fix-library.md"]
AUTH_WAIT_S = 10 * 60  # how long a dead login stays out before it gets another try (the router's own auth time out)
PROBE_S = 5 * 60       # a run that is still going this long after its login was dead: the login works again
ACCT = r"[a-z0-9][a-z0-9-]{0,31}"
ACCT_RE = re.compile(f"^{ACCT}$")
NEEDS_RE = re.compile(rf"\b({ACCT}) needs a sign-in")
AGAIN_RE = re.compile(rf"\btrying ({ACCT}) again\b")


def ref(step_id: str, stage: str) -> str:
    return f"refs/pv1-jam/{step_id}/{stage}"


def stage_of(wt: Path, step_id: str) -> str:
    """The stage a step is on in this worktree: the furthest one with a ref, else t1."""
    try:
        have = {r.rsplit("/", 1)[-1] for r in launcher._git(wt, "for-each-ref", "--format=%(refname)", f"refs/pv1-jam/{step_id}/")}
    except RuntimeError:
        have = set()
    return next((s for s in reversed(STAGES) if s in have), STAGES[0])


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


def quiet_s(wt: Path, name: str, now: float | None = None) -> float:
    """Seconds since a run last wrote to its log or its raw stream (0 when it has neither yet)."""
    times = []
    for f in (wt / f"{name}.log", wt / f"{name}.jsonl"):
        try:
            times.append(f.stat().st_mtime)
        except OSError:
            pass
    return max(0.0, (time.time() if now is None else now) - max(times)) if times else 0.0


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


def retry_brief(brief: str, stage: str, history: list[dict[str, str]], since: str) -> str:
    """A re-run's brief: the step's own brief, then what the last run did wrong and how the worktree stands."""
    last = history[-1:]
    said = ("A fix run looked at why this step kept failing and repaired what it found. What it said last:\n```\n"
            f"{last[0].get('log') or '(it left no log)'}\n```") if last and last[0]["stage"] == "fix" else "What went wrong:\n\n" + _failures(last)
    return "\n\n".join([
        brief.rstrip(),
        f"This is a re-run ({label(stage)}). The run before this one did not finish the step. {said}",
        f"The worktree still holds what earlier runs left (the step started from commit {since}: `git status`, `git diff {since}`). "
        "Look at it first: keep what is right, finish what is missing, and put back any file outside this step's list exactly "
        f"as it was (`git checkout {since} -- <file>`, or delete a file that was not there). Then meet every line of Done means.",
    ])


def fix_brief(item: dict[str, Any], step: dict[str, Any], history: list[dict[str, str]], since: str, library: list[str]) -> str:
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
        f"This worktree holds what the tries left (the step started from commit {since}: `git status`, `git diff {since}`).",
        "Done means:\n"
        "1. You say in two or three lines at the end what made the step fail and what you changed (the re-run reads them).\n"
        "2. The cause is repaired where it can be: a broken or half-set-up environment, a stale lock, leftovers of the tries, "
        f"a file outside the step's list that a try changed (put it back as it was at {since}).\n"
        "3. Nothing outside the step's files is left changed, and no check, test, rule or baseline is weakened, skipped or deleted.\n"
        "4. Your work is left in this worktree; never commit, push or open a PR yourself.\n"
        "5. If the step cannot be done as written, say exactly why in your last lines and change nothing else.",
    ] if x)


def plan(item: dict[str, Any], step_id: str, stage: str, history: list[dict[str, str]], since: str) -> dict[str, Any]:
    """The launch plan of a stage past t1: the step's own plan on Fable, with the stage's run name, brief and log."""
    lp = launcher.launch_plan(item, step_id)
    step = next(s for s in item.get("steps") or [] if s.get("id") == step_id)
    wt = Path(lp["worktree"])
    pol = launcher.policy()
    name, bf = run_name(lp["name"], stage), brief_file(lp["briefFile"], stage)
    brief = fix_brief(item, step, history, since, fix_library(wt)) if stage == "fix" else retry_brief(lp["brief"], stage, history, since)
    argv = ["bash", str(launcher.headless()), "--name", name, "--brief", str(bf), "--log", f"{name}.log",
            "--", "--model", pol["ids"][MODEL], *launcher.CLAUDE_ARGS]
    return {**lp, "stage": stage, "model": MODEL, "modelId": pol["ids"][MODEL], "name": name, "briefFile": str(bf), "brief": brief,
            "prepare": [], "argv": argv, "since": since}


def history(wt: Path, base_name: str, upto: str, why: str) -> list[dict[str, str]]:
    """Every stage that ran up to `upto`, with its log tail; `why` is the failure of the last one (the earlier ones'
    words are in their logs)."""
    done = STAGES[:STAGES.index(upto) + 1]
    return [{"stage": s, "why": why if s == upto else "it did not finish the step", "log": log_tail(wt, run_name(base_name, s))} for s in done]


def start(item: dict[str, Any], step_id: str, stage: str, why: str, since: str) -> dict[str, Any]:
    """Launch a stage past t1: mark it (its ref), write its brief, start the launcher. Returns the plan + {pid}.
    Raises RuntimeError / OSError when the launch fails (the ref is taken back, so the stage is tried again)."""
    lp = launcher.launch_plan(item, step_id)
    wt = Path(lp["worktree"])
    prev = STAGES[STAGES.index(stage) - 1]
    p = plan(item, step_id, stage, history(wt, lp["name"], prev, why), since)
    launcher._git(wt, "update-ref", ref(step_id, stage), since)
    try:
        run = launcher.start_step(p)
    except (RuntimeError, OSError):
        launcher._git(wt, "update-ref", "-d", ref(step_id, stage))
        raise
    return {**p, **run}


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


def dead_login(wt: Path, name: str, end: dict[str, Any]) -> str:
    """The account whose login was dead when this run ended ('' = it ended on something else): the run failed, the
    router reads a sign-in failure in its log, and the launcher's end line (or the log's login line) names the account."""
    code = end.get("exit")
    if not code or workers() is None:
        return ""
    log = wt / f"{name}.log"
    if _workers("hit", "--log", str(log), "--exit", str(code)) != "auth":
        return ""
    acct = str(end.get("account") or "")
    if not ACCT_RE.match(acct):
        try:
            m = re.search(rf"^# login ({ACCT})\b", log.read_text(errors="replace")[:4000], re.M)
        except OSError:
            m = None
        acct = m.group(1) if m else ""
    return acct


def account_for(model_id: str) -> dict[str, Any]:
    """The account a run on this model would get now, in the launcher's own order: the one build account when one is
    picked, else the router's pick, else the console's account. Returns {go, account, needs: [accounts out on a dead
    login], why}. go = False only when the account it would land on needs a sign-in (and the routing allows no other)."""
    s = _json("status")
    if s is None:
        return {"go": True, "account": "", "needs": [], "why": ""}
    rows = [a for a in s.get("accounts") or [] if isinstance(a, dict)]
    out = sorted(a["name"] for a in rows if (a.get("limited") or {}).get("kind") == "auth")
    pick = str(s.get("buildAccount") or "")
    if pick:
        return {"go": pick not in out, "account": pick, "needs": out, "why": f"{pick} is the one build account, so no other account takes over"}
    d = _json("test", "--model", model_id) or {}
    if d.get("state") == "run" and d.get("account"):
        return {"go": True, "account": str(d["account"]), "needs": out, "why": str(d.get("why") or "")}
    active = next((a["name"] for a in rows if a.get("active")), "")
    return {"go": active not in out, "account": active, "needs": out,
            "why": f"the routing allows no other account for {model_id}" + (f" ({str(d['why'])[:160]})" if d.get("why") else "")}


def mark_out(acct: str, end: dict[str, Any], log: Path, now: float | None = None) -> bool:
    """Mark a dead login out (`limit <name> --kind auth`) until AUTH_WAIT_S after its run ended. The end is fixed by the
    run, so marking again on a later pass never keeps the account out longer. False once that time is over."""
    now = time.time() if now is None else now
    until = (_at(end.get("at")) or now) + AUTH_WAIT_S
    if now >= until:
        return False
    _workers("limit", acct, "--kind", "auth", "--until", str(int(until * 1000)), "--log", str(log))
    return True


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
    because that one needs a sign-in, {account, state: probe} for the first PROBE_S of a run that tries it again."""
    m = NEEDS_RE.search(result or "")
    if m:
        return {"account": m.group(1), "state": "moved"}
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
