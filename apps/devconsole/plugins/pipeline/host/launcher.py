"""The pipeline's step launcher (brought over from Pipeline v1): the plan, the launch, the end of a run and the finish report.

`launch_plan(item, step_id)` says exactly what running one step does; `start_step` runs exactly that and nothing more:

- one **worktree per build**: `<data>/worktrees/<build id>`, branch `claude/pv1-<build id>`, made off `origin/main`
  (`prepare`, only when the worktree is not there yet); a step that runs **side by side** with others works in a
  worktree of its own off the build's branch (`apart`, host/together.py) and is brought into the build's branch when
  it is done, so two steps that changed the same file are caught and nothing is overwritten;
- the step's **brief** (Build Studio's one brief template: rules, step, its files, Done means) is the prompt, written to
  `<data>/briefs/<build id>-<step id>.md`, and nothing else is handed over;
- headless Claude through `deploy/claude-headless.sh` (a worker login, never an API key) with `--model` = the step's
  model, else the build's, else the policy default, and **only** a model the policy allows (Opus or Fable, read from
  `framework/schemas/model-policy.json`): anything else is refused, never coerced down. A step with no brief is
  refused too (the brief is all the run is given). `run_step` reports either refusal as the step **failed** (nothing
  started, no try used), so the build fails with the reason instead of holding the line.

`finish_step(item, step_id, worktree, since)` is the step's report (`steps: [{id, status, result, files}]`) worked out
from the worktree's git diff since `since` (the commit the step started from) plus untracked files. The check: a step
with a files list may touch only those files (and its group siblings' files: a change there is caught when the steps
are brought together, host/together.py); anything else turns the step **failed**, naming the files. A step with no files list runs alone and may
touch anything. `ok=False` (the run itself failed) is failed whatever the diff says.

`start_step(plan)` runs the plan: `prepare` (once per build), the brief file, the step's start commit kept as a git ref in
the worktree (`refs/pv1/<step id>`, so git is the record, no data file), then the step keeper, detached
(host/runner.py `keep`): it starts the headless launcher (which starts its own tmux session and returns) with the run's
mark (`AXF_SESSION=<run name>`) and stays until the run is over, then ends every process the run started, children and
grandchildren and the ones that left its process group too, whichever way the step ended: done, failed, stopped,
recalled, the time cap or the loop check (Jan 2 2027: leftover processes of ended steps got the VPS throttled).
`cleanup(bid)` ends whatever a build's runs still have running, at once, and `leftovers(bid)` names them. `run_end(name, after)` reads the launcher's own `session-end` line
(`$AXF_HEADLESS_DIR/events.jsonl`) for the step's session, so a finished run is found by a call, never by a timer.
`AXF_PIPELINE_HEADLESS` points the launch at another script (tests use a stub; never a way round the model check).

**Where a run goes: the switch (Jan 2 2027).** Build Studio's switch says RunPod slots or VPS slots, and this file
is the one place that asks it (section "where a run goes" below; the README says how another kind of run is sent
through it). `start_step` asks Build Studio's `pipeline.step` before anything is started: on the VPS the run starts
as described above; on a build pod the worktree's start point is pushed to GitHub first, Build Studio starts the
step on a pod with the step's own keys, and `settle` (once a pass) follows it and brings its finished branch back
into its worktree, keeping its end where `run_end` reads it, so everything after (the file fence, the notes, the
clash check, the merge, the PR, CI) is the same. A step that has to wait is not started and is no failure; a pod that
dies puts its step back in line; `stop_runs_of` ends a run where it runs. What is kept of a run that was sent is a
git ref (`refs/pv1-run/…`, `refs/pv1-end/…`), never a file and never a key.

What a headless step run is given besides `--model` (CLAUDE_ARGS, the same as the console's hand builds): permission mode
`acceptEdits` with the plain file and shell tools, and `--settings {"disableAllHooks":true}` so the SessionStart sync
hook (claude-sync) does not pour the hub's `_claude/` files into the build's worktree (they would count as touched
files and fail the step). The launcher's own files (`pv1-*.log`, `pv1-*.jsonl`, the watch-live log) are kept out of
git through the repo's `info/exclude` (`exclude_own_files`), so a step's diff and the PR's commit never carry them.
A run name is at most 48 characters: the launcher's session-end line carries the name cut to 48.
`host_ready()` says why this process can't run the pipeline's hands (no `gh`, no launcher script): the console
container answers plans and reports, the driver on the VPS host (drive.py) does the git, gh and headless work.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any

from . import notes, runner

REPO = Path(__file__).resolve().parents[5]
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
SHA_RE = re.compile(r"^[0-9a-f]{7,40}$")
BASE = "origin/main"
NAME_MAX = 48
CLAUDE_ARGS = ["--permission-mode", "acceptEdits", "--allowedTools", "Bash", "Edit", "Write", "MultiEdit", "Read", "Grep", "Glob",
               "--settings", '{"disableAllHooks":true}']
OWN_FILES = ["/pv1-*.log", "/pv1-*.jsonl", "/.axf-watch-live.log"]


def root() -> Path:
    return Path(os.environ.get("AXF_PIPELINE_REPO") or os.environ.get("AXF_ROOT") or REPO)


DATA_DIR = "/root/axf-builds/pv1"   # the same place Pipeline v1 worked in: a build in progress carries on across the switch


def data_dir() -> Path:
    """Where the worktrees and briefs are, on the host (AXF_PIPELINE_V1_DIR, else DATA_DIR). Build workspace only:
    nothing the console keeps is here."""
    return Path(os.environ.get("AXF_PIPELINE_V1_DIR") or DATA_DIR)


def policy() -> dict[str, Any]:
    """model-policy@1 (a contract file, read only): allowed models, the default and their ids."""
    return json.loads((REPO / "framework/schemas/model-policy.json").read_text())


def pick_model(step: dict[str, Any], item: dict[str, Any]) -> tuple[str, str]:
    """(model, claude model id). Raises ValueError for a model the policy does not allow."""
    pol = policy()
    m = (step.get("model") or item.get("model") or pol["default"]).strip().lower()
    # Build Studio hands every step over with its own model (model assignment); a build whose own model is not
    # allowed is still refused, whatever its steps say
    for x in (m, (item.get("model") or "").strip().lower()):
        if x and x not in pol["allowed"]:
            raise ValueError(f"model {x!r} is not allowed (Opus or Fable only: {', '.join(pol['allowed'])})")
    return m, pol["ids"][m]


def _ids(item: dict[str, Any], step_id: str) -> tuple[str, dict[str, Any]]:
    bid = str(item.get("id") or "")
    if not ID_RE.match(bid) or not ID_RE.match(step_id or ""):
        raise ValueError("a build id and a step id (letters, digits, . _ -) are required")
    step = next((s for s in item.get("steps") or [] if s.get("id") == step_id), None)
    if step is None:
        raise ValueError(f"{bid} has no step {step_id}")
    return bid, step


def headless() -> Path:
    return Path(os.environ.get("AXF_PIPELINE_HEADLESS") or root() / "deploy/claude-headless.sh")


def launch_plan(item: dict[str, Any], step_id: str, apart: bool = False) -> dict[str, Any]:
    """What running one step would do: {build, step, model, modelId, branch, worktree, base, briefFile, brief, name,
    prepare: [argv…], argv, cwd}. Pure apart from reading the policy, whether the worktree exists and how often the
    step was run again after a clash. `apart` = the step runs side by side with others: it works in a worktree of its
    own (host/together.py), which `start_step` makes off the build's branch (`apart` in the plan). A step that already
    has its own worktree works there, whatever `apart` says."""
    from . import together
    bid, step = _ids(item, step_id)
    model, model_id = pick_model(step, item)
    if not str(step.get("brief") or "").strip():
        raise ValueError(f"step {step.get('title') or step_id} has no brief: there is nothing to hand the run "
                         "(Build Studio writes every step's brief when it hands the build over)")
    r, d = root(), data_dir()
    wt = d / "worktrees" / bid
    branch = f"claude/pv1-{bid}"
    brief_file = together.brief_path(bid, step_id)   # its own after a clash (<build>-<step>-c<n>.md), like its run name
    name = together.run_base(bid, step_id)
    prepare = [] if wt.exists() else [["git", "-C", str(r), "fetch", "-q", "origin", "main"],
                                      ["git", "-C", str(r), "worktree", "add", "-b", branch, str(wt), BASE]]
    own = together.step_dir(bid, step_id)
    side = {"apart": {"build": bid, "step": step_id, "worktree": str(own), "branch": together.step_branch(bid, step_id)}} if apart and not own.is_dir() else {}
    if own.is_dir() or side:
        wt = own
        prepare = prepare if side else []
    argv = ["bash", str(headless()), "--name", name, "--brief", str(brief_file), "--log", f"{name}.log",
            "--", "--model", model_id, *CLAUDE_ARGS]
    return {"build": bid, "step": step_id, "model": model, "modelId": model_id, "branch": branch, "worktree": str(wt),
            "base": BASE, "briefFile": str(brief_file), "brief": together.with_clash(bid, step_id, with_notes(bid, step_id, with_fence(step))), "name": name,
            "prepare": prepare, "argv": argv, "cwd": str(wt), SWITCH: {"build": bid, "step": step_id, "title": str(step.get("title") or step_id)[:200]}, **side}


FENCE = ("The file list above is a hard fence. When this run ends the pipeline reads everything that changed in the "
         "worktree, and the step fails if a file outside the list was changed, added or deleted. Files that changed only "
         "because you merged another branch in (main, for one) are not counted against the list.")


def with_fence(step: dict[str, Any]) -> str:
    """A step's brief as the run is given it: Build Studio's brief, and for a step whose list is the plan's own (not
    the splitter's guess) the line that says the list is a hard fence and what a merge does to it."""
    brief = str(step.get("brief") or "")
    if not brief.strip() or not step.get("files") or step.get("filesFrom") == "splitter" or FENCE in brief:
        return brief
    return brief.rstrip() + "\n\n" + FENCE + "\n"


def _git(wt: Path, *args: str) -> list[str]:
    out = subprocess.run(["git", "-C", str(wt), *args], capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(f"git {' '.join(args[:2])} failed: {out.stderr.strip()[:200]}")
    return [x for x in out.stdout.splitlines() if x.strip()]


def changed_files(wt: Path, since: str) -> list[str]:
    """Files changed in the worktree since `since` (committed or not) plus untracked ones, sorted."""
    if not SHA_RE.match(since or ""):
        raise ValueError("since must be a commit sha")
    return sorted(set(_git(wt, "diff", "--name-only", since)) | set(_git(wt, "ls-files", "--others", "--exclude-standard")))


def own_changes(wt: Path, since: str, bid: str = "") -> set[str] | None:
    """The files the step itself changed since `since`: what is not committed yet, what is untracked, and what the
    commits made here changed. A commit that some other branch already holds (main, any branch on origin or in the
    repo but the build's own) came in by a merge or a pull: it is not the step's work. A merge commit made here counts
    only for the files it differs in from every parent (a conflict it resolved, an edit made in the merge). None when
    git cannot tell (the caller then counts every changed file, as before)."""
    try:
        own = set(_git(wt, "diff", "--name-only", "HEAD")) | set(_git(wt, "ls-files", "--others", "--exclude-standard"))
        b = f"claude/pv1-{bid}"   # the build's own branch and its fix branches hold the build's own work
        mine = ([f"--exclude={b}", f"--exclude={b}-fix*", f"--exclude={b}-step-*", "--branches", f"--exclude=*/{b}", f"--exclude=*/{b}-fix*", "--remotes"]
                if bid else ["--branches", "--remotes"])
        for c in _git(wt, "rev-list", f"{since}..HEAD", "--not", *mine):
            own |= set(_git(wt, "diff-tree", "--no-commit-id", "--name-only", "-r", "--cc", c))
        return own
    except RuntimeError:
        return None


def merged_only(wt: Path, since: str, changed: list[str], bid: str = "") -> list[str]:
    """The changed files that came only from a merged branch (never the step's own work)."""
    own = own_changes(wt, since, bid)
    return [] if own is None else [f for f in changed if f not in own]


def finish_step(item: dict[str, Any], step_id: str, worktree: str | Path, since: str, ok: bool = True,
                result: str = "", siblings: list[str] | None = None) -> dict[str, Any]:
    """The report for one finished step: {id, steps: [{id, status: done|failed, result, files}]} plus `outside`
    (files it had no right to touch). `siblings` = the other step ids of its group (their files are not its fault)."""
    bid, step = _ids(item, step_id)
    everything = changed_files(Path(worktree), since)
    merged = set(merged_only(Path(worktree), since, everything, bid))   # a merged branch's files are not the step's doing
    changed = [f for f in everything if f not in merged]
    # the status and notes files every step writes are no step's files: never outside a list, never a file it holds
    noted = [f for f in changed if notes.is_notes(f)]
    changed = [f for f in changed if f not in noted]
    own = list(step.get("files") or [])
    beyond: list[str] = []
    if own:
        allowed = list(own)
        for s in item.get("steps") or []:
            if s.get("id") in (siblings or []):
                allowed += list(s.get("files") or [])
        outside = [f for f in changed if not _within(f, allowed)]
        files = [f for f in changed if _within(f, own)]
        if step.get("filesFrom") == "splitter":   # the splitter's guess, not the plan's list: more is allowed, and said
            beyond, outside = outside, []
            if _own_place(bid, step_id, worktree):   # a worktree of its own: every change in it is this step's doing
                beyond = [f for f in changed if not _within(f, own)]
            files += beyond
    else:
        outside, files = [], changed
    if not ok:
        status, res = "failed", result or "the run failed"
    elif outside:
        status, res = "failed", f"touched files outside its list: {', '.join(outside[:10])}" + (" …" if len(outside) > 10 else "")
    else:
        status, res = "done", result or (f"changed {len(files)} file{'' if len(files) == 1 else 's'}" if files else "changed nothing")
        if noted and not result:
            res += f" (and its notes: {', '.join(noted[:3])}" + (" …)" if len(noted) > 3 else ")")
        if beyond:
            res += f" (also worked beyond the splitter's guess: {', '.join(beyond[:5])}" + (" …)" if len(beyond) > 5 else ")")
        if merged:
            res += f" ({len(merged)} more file{'' if len(merged) == 1 else 's'} came in with a merged branch and {'is' if len(merged) == 1 else 'are'} not counted)"
    return {"id": bid, "steps": [{"id": step_id, "status": status, "result": res[:500], "files": files}], "outside": outside,
            "merged": sorted(merged), NOTES_TOO: noted, "beyond": _beyond(step, changed)}


def _own_place(bid: str, step_id: str, worktree: str | Path) -> bool:
    """The worktree is the step's own (it runs side by side, host/together.py), not the build's."""
    from . import together
    return Path(worktree) == together.step_dir(bid, step_id)


def _beyond(step: dict[str, Any], changed: list[str]) -> list[str]:
    """The files the step changed beyond the splitter's forecast (host/together.py): kept, so the next split of a
    similar step knows better."""
    from . import together
    return together.beyond(step, changed)


NOTES_TOO = "notes"   # where a finish report says which status and notes files the step wrote (never in `files`)


def with_notes(bid: str, step_id: str, brief: str) -> str:
    """A step's brief as the run is given it, with where its status and notes lines go: a file of its own, named after
    the build and the step (notes.brief). The pipeline brings every step's notes together once (notes.fold)."""
    if not brief.strip() or notes.BRIEF_MARK in brief:
        return brief
    return brief.rstrip() + "\n\n" + notes.brief(bid, step_id) + "\n"


def _within(f: str, listed: list[str]) -> bool:
    """A changed file is on a step's list: listed itself, or inside a listed folder (ending in '/')."""
    return any(f == x or (x.endswith("/") and f.startswith(x)) for x in listed)


def start_ref(step_id: str) -> str:
    return f"refs/pv1/{step_id}"


def start_step(plan: dict[str, Any]) -> dict[str, Any]:
    """Run a launch plan: prepare the worktree (once), ask Build Studio where the run goes (a plan that names its
    step under `switch`; see "Where a run goes" below), write the brief, keep the start commit as refs/pv1/<step>,
    and start it there: on the VPS the headless launcher, detached, under its keeper; on a build pod nothing is
    started here (Build Studio started it, `settle` follows it and brings its branch back).
    Returns {since, name, pid, where: vps | runpod | wait} and, when it has to wait, `waits` (why) and `code`: nothing
    was started then and nothing was written (no start ref, no brief), so the step is picked up as never started and
    sent again on a later pass; a wait is never a failure and uses no try.
    Raises RuntimeError when a part fails (nothing started)."""
    for argv in plan["prepare"]:
        out = subprocess.run(argv, capture_output=True, text=True, timeout=120)
        if out.returncode != 0:
            raise RuntimeError(f"{' '.join(argv[3:5])} failed: {out.stderr.strip()[:200]}")
    if plan.get("apart"):   # a step that runs side by side: its own worktree, off the build's branch as it stands
        from . import together
        together.make(plan["apart"]["build"], plan["apart"]["step"])
    wt = Path(plan["worktree"])
    exclude_own_files(wt)
    since = plan.get("since") or _git(wt, "rev-parse", "HEAD")[0]  # a re-run (host/jam.py) keeps the first try's start
    try:
        went = send(plan, wt)   # where the switch says: the VPS (as always), a build pod, or it waits
    except Waits as w:
        WAITED[_run_id(plan)] = {"why": w.why, "code": w.code, "name": plan["name"]}
        return {"since": since, "name": plan["name"], "pid": 0, "where": "wait", "waits": w.why, "code": w.code}
    _git(wt, "update-ref", plan.get("ref") or start_ref(plan["step"]), since)
    brief = Path(plan["briefFile"])
    brief.parent.mkdir(parents=True, exist_ok=True)
    brief.write_text(plan["brief"])
    # A run of this very name may have ended before (the step was stopped and sent again, or tried before): its end
    # line must never be taken for this run's. Ends are read from the brief's time on, with a second of slack (an
    # end line carries whole seconds), so the brief's time is moved past the old end.
    old = run_end(plan["name"], 0)
    if old is not None:
        import time
        t = max(time.time(), _at(old.get("at")) + 1.001)
        os.utime(brief, (t, t))
    after = brief.stat().st_mtime
    if went["where"] == "runpod":
        # on a build pod: its runner starts the step, ends its processes and measures it. Here only the run's log is
        # made (so it is never read as missing or silent) and where it is kept, for `settle`
        (wt / f"{plan['name']}.log").write_text(f"{plan['name']} runs on {went.get('said') or 'a build pod'}; its lines follow as they are read\n")
        _keep_run(plan, wt, after, went)
        return {"since": since, "name": plan["name"], "pid": 0, "keeper": 0, "where": "runpod", "pod": went.get("pod") or ""}
    # the keeper starts the launcher and, when the run is over (its end line, or its session gone), ends every process
    # it started (host/runner.py keep)
    try:
        proc = subprocess.Popen(runner.keeper_argv(plan["name"], list(plan["argv"]), str(events_file()), after), cwd=wt,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    except OSError:
        if went.get("placed"):   # Build Studio holds a slot for a run that never started: it is told
            _say_ended(plan[SWITCH], "failed", why="the run could not be started on the VPS")
        raise
    if went.get("placed"):
        _keep_run(plan, wt, after, went)
    return {"since": since, "name": plan["name"], "pid": proc.pid, "keeper": proc.pid, "where": "vps"}


# ---- where a run goes: the switch (RunPod slots or VPS slots) ---------------------------------------------------------
#
# One place for every run the pipeline starts (a step, a jam-fix try, a re-run after a clash, and the fix runs of
# host/fixer.py once their plans name their step): `start_step` asks Build Studio's `pipeline.step` (PIPELINE.md §9)
# where the run goes, `settle` follows what was sent and `stop_runs_of` ends it. A plan takes part when it carries
#
#     plan["switch"] = {"build": <build id>, "step": <the step's id in Build Studio>, "title": <for the commit>}
#
# (`launch_plan` puts it on every step's plan; a plan without it runs on the VPS as before, unasked.)

SWITCH = "switch"
RUN_REFS = "refs/pv1-run"     # a run that was sent through the switch: where it is, as a git ref (no data file)
END_REFS = "refs/pv1-end"     # the end of a run on a build pod, under its run name: what `run_end` reads for it
PUSHED_REFS = "refs/pv1-pushed"   # a build whose steps' own branches were pushed for a pod: they are deleted with it
BACK_EXIT = 75                # the exit a run that is back in line is read as where no step report can say it (a fix run)
RUN_TIMEOUT_S = 150           # `run` answers once the step is placed; a new pod may take a while to start
CANNOT = "cannot_ask"
FIRM = ("no_day_limit", "day_limit", "full", "over_limit", "no_limit", "no_price", CANNOT)   # waits that a try cannot change
KEYS = ("CLAUDE_CODE_OAUTH_TOKEN", "GITHUB_TOKEN")
WAITED: dict[str, dict[str, Any]] = {}   # the runs of this pass that had to wait: {"<build>/<step>": {why, code, name}}


class Waits(Exception):
    """A run that cannot start now and is not a failure: it waits (why, and a short code) and is sent again later."""

    def __init__(self, why: str, code: str = ""):
        super().__init__(why)
        self.why, self.code = str(why or "it waits")[:500], code


class CannotAsk(Exception):
    """Build Studio did not answer `pipeline.step` with an answer (it refused, or has no such command)."""

    def __init__(self, detail: str, code: str = ""):
        super().__init__(detail)
        self.detail, self.code = str(detail)[:300], code


def _studio() -> Any:
    """The Build Studio the pipeline was handed, when it is one that is asked through the shell (host/door.py); None
    for one that has no switch to ask (a stand-in in a test of another piece): its runs go to the VPS, as before."""
    import sys
    pkg = sys.modules.get(__package__ or "")
    try:
        s = pkg.studio() if pkg is not None else None   # the one the pieces use (a lane's view of it passes everything on)
    except Exception:  # noqa: BLE001 — no Build Studio was handed over
        return None
    return s if s is not None and hasattr(s, "door") and hasattr(s, "_seen") else None


def has_switch() -> bool:
    return _studio() is not None


def ask(do: str, args: dict[str, Any] | None = None, timeout: int = 40) -> dict[str, Any]:
    """Build Studio's one command for a step's run (`build-studio.pipeline.step`): do = slots | place | run | follow |
    stop | ended | list. Raises CannotAsk when it is refused or is not there. A console that does not answer ends the
    pass (door.Unreachable), as everywhere else: nothing is started and nothing goes to the VPS by itself."""
    s = _studio()
    if s is None:
        raise CannotAsk("no Build Studio was handed to the pipeline", "none")
    try:
        return s._seen(s.door.run("build-studio.pipeline.step", {"do": do, **(args or {})}, timeout=timeout))
    except Exception as e:  # noqa: BLE001 — door.Refused; Unreachable and DriverMoved are not Exceptions and end the pass
        raise CannotAsk(str(getattr(e, "detail", "") or e), str(getattr(e, "code", "") or "")) from None


def fallback_on() -> bool:
    """Whether "Use the VPS when RunPod is down" is on in Build Studio (`slots.which`). False when it cannot be read."""
    s = _studio()
    if s is None:
        return False
    try:
        sw = s._seen(s.door.run("build-studio.slots.which")).get("switch") or {}
    except Exception:  # noqa: BLE001 — it cannot be read: the step waits
        return False
    return sw.get("fallbackToVps") is True


def _run_id(plan: dict[str, Any]) -> str:
    sw = plan.get(SWITCH) or {}
    return f"{sw.get('build') or plan.get('build')}/{sw.get('step') or plan.get('step')}"


def _cannot(e: CannotAsk) -> Waits:
    return Waits(f"Build Studio could not be asked where the step goes ({e.detail or e.code or 'no answer'}). It waits and is asked again on "
                 "the next pass; it goes to the VPS by itself only when \"Use the VPS when RunPod is down\" is on", CANNOT)


def place(build: str, step: str) -> dict[str, Any] | None:
    """Where a step that starts now would go, with nothing started: {where: vps | runpod, waits: bool, why, code, firm}.
    `firm` = the wait is one asking again cannot change (no most-per-day limit, the limit reached, every slot taken,
    Build Studio not answering). A wait that is not firm is what Build Studio last saw of RunPod (no key, no credit,
    not answering): only a real try finds out that RunPod is back, so the caller sends the step and lets `start_step`
    say whether it waits.
    None when this Build Studio has no switch (the step runs on the VPS, as before). Build Studio not answering the
    question: it waits (code cannot_ask), unless the fallback is on, then the VPS."""
    if not has_switch():
        return None
    try:
        p = ask("place", {"build": build, "step": step})
    except CannotAsk as e:
        if fallback_on():
            return {"where": "vps", "waits": False, "why": "", "code": "", "fallback": True}
        w = _cannot(e)
        return {"where": "", "waits": True, "why": w.why, "code": w.code, "firm": True}
    code = str(p.get("code") or "")
    return {"where": str(p.get("where") or "vps"), "waits": p.get("waits") is True, "why": str(p.get("why") or "")[:500], "code": code, "firm": code in FIRM,
            "said": str(p.get("whereSaid") or ""), "slots": p.get("slots") if isinstance(p.get("slots"), dict) else {}}


def repo_url(wt: Path) -> str:
    """The repo as a build pod clones it: origin's https address with no sign-in in it ('' when it has none).
    AXF_PIPELINE_POD_REPO names another (a test's made-up RunPod)."""
    url = (os.environ.get("AXF_PIPELINE_POD_REPO") or "").strip()
    if not url:
        try:
            url = _git(wt, "remote", "get-url", "origin")[0].strip()
        except (RuntimeError, IndexError):
            return ""
    m = re.match(r"^(?:ssh://)?git@([^:/]+)[:/](.+)$", url)
    if m:
        url = f"https://{m.group(1)}/{m.group(2)}"
    url = re.sub(r"^(https://)[^/@]+@", r"\1", url)
    return url if re.match(r"^https://[^@\s]+$", url) else ""


def branch_of(wt: Path) -> str:
    try:
        b = _git(wt, "rev-parse", "--abbrev-ref", "HEAD")[0]
    except (RuntimeError, IndexError):
        return ""
    return "" if b == "HEAD" else b


def push_start(wt: Path, branch: str, build_branch: str) -> None:
    """The worktree's start point, on GitHub under the run's branch, for a build pod to start from. A step's own
    branch is the step's alone and is put exactly where its worktree stands; the build's branch is only ever moved
    forward. Raises Waits when GitHub does not take it (the run waits; nothing was started)."""
    spec = f"HEAD:refs/heads/{branch}" if branch == build_branch else f"+HEAD:refs/heads/{branch}"
    out = subprocess.run(["git", "-C", str(wt), "push", "-q", "origin", spec], capture_output=True, text=True, timeout=300)
    if out.returncode == 0 and branch != build_branch:   # a branch of the step's own is on GitHub now: `cleanup` takes it away
        m = re.match(r"^claude/pv1-(.+)-step-", branch)
        if m:
            subprocess.run(["git", "-C", str(wt), "update-ref", f"{PUSHED_REFS}/{m.group(1)}", "HEAD"], capture_output=True, timeout=60)
    if out.returncode != 0:
        raise Waits(f"the step's start point could not be pushed to GitHub for a build pod to start from ({(out.stderr or out.stdout).strip()[:200]}); "
                    "it is pushed again on the next pass", "push")


def _accounts_dir() -> Path:
    return Path(os.environ.get("AXF_CLAUDE_ACCOUNTS") or Path.home() / ".claude-accounts")


def step_keys(plan: dict[str, Any]) -> dict[str, str]:
    """The keys one step on a build pod is sent with, for that step only: a Claude worker sign-in on his subscription
    (the saved token of the account the run would get here: <accounts>/<name>/token, never an API key) and a GitHub
    token for its push (the GitHub App's, from the broker framework/cli/github-token.mjs). They are handed to Build
    Studio with the start and kept nowhere here: not in a file, a ref, a log line or an answer.
    AXF_PIPELINE_STEP_KEYS names a command that prints them instead, one NAME=value a line (tests).
    Raises Waits (with what is missing and how to get it) when one cannot be had: the step waits, nothing fails."""
    cmd = (os.environ.get("AXF_PIPELINE_STEP_KEYS") or "").strip()
    if cmd:
        try:
            out = subprocess.run([cmd, plan["name"]], capture_output=True, text=True, timeout=60)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise Waits(f"the step's keys could not be read ({type(e).__name__})", "no_keys") from None
        got = dict(line.split("=", 1) for line in out.stdout.splitlines() if "=" in line)
        keys = {k: got[k].strip() for k in KEYS if got.get(k, "").strip()}
    else:
        from . import jam
        keys = {}
        g = jam.account_for(plan["modelId"])
        acct = str(g.get("account") or "")
        if not g.get("go", True):
            raise Waits(f"no Claude account is free for a build pod: {jam.say(g.get('needs') or [], g.get('out'))}", "no_account")
        d = _accounts_dir()
        if not acct:
            try:
                acct = (d / ".active").read_text().strip()
            except OSError:
                acct = ""
        if acct and jam.ACCT_RE.match(acct):
            if (d / acct / "apikey").exists():
                raise Waits(f"Claude account {acct} is an API key, and a build pod only ever runs on his subscription; pick a subscription account for builds", "no_account")
            try:
                tok = (d / acct / "token").read_text().strip()
            except OSError:
                tok = ""
            if tok:
                keys["CLAUDE_CODE_OAUTH_TOKEN"] = tok
        if "CLAUDE_CODE_OAUTH_TOKEN" not in keys:
            raise Waits(f"Claude account {acct or '(none picked)'} has no saved token a build pod can sign in with. On the VPS: run `claude setup-token` as that "
                        f"account and save what it prints in {d / (acct or '<account>') / 'token'} (one line, mode 600)", "no_account")
        broker = root() / "framework/cli/github-token.mjs"
        try:
            out = subprocess.run(["node", str(broker), "installation"], capture_output=True, text=True, timeout=60, cwd=str(root()))
            tok = out.stdout.strip().splitlines()[-1].strip() if out.returncode == 0 and out.stdout.strip() else ""
        except (OSError, subprocess.TimeoutExpired):
            tok = ""
        if tok:
            keys["GITHUB_TOKEN"] = tok
    missing = [k for k in KEYS if not keys.get(k)]
    if missing:
        raise Waits(f"a step on a build pod needs its own keys, and {' and '.join(missing)} could not be had on this host "
                    "(the GitHub App: Settings → Plugins → GitHub; a Claude worker account with a saved token)", "no_keys")
    return keys


def send(plan: dict[str, Any], wt: Path) -> dict[str, Any]:
    """Ask Build Studio where this run goes and have it placed: {where: vps | runpod, placed: bool (Build Studio
    holds a slot for it and waits for its end), said, pod}. A plan that names no step (`switch`), or a Build Studio
    with no switch: the VPS, unasked. Raises Waits when it has to wait (nothing was started): RunPod's own reasons
    (no limit set, the limit reached, no key, no credit, RunPod down, every slot taken) in Build Studio's words, the
    start point not pushed, no keys for a pod, or Build Studio not answering while the fallback is off.
    Raises RuntimeError when Build Studio says the run failed at once."""
    sw = plan.get(SWITCH)
    if not isinstance(sw, dict) or not has_switch():
        return {"where": "vps", "placed": False}
    s = _studio()
    at = {"build": str(sw["build"]), "step": str(sw["step"])}
    rec = read_run(at["build"], at["step"])
    try:
        if rec and rec.get("name") != plan["name"] and rec.get("where") == "runpod":
            # the step's run before this one (it hung, or failed and is tried again) may still be going on its pod:
            # it is ended there first, so two runs of one step never work on one branch
            was = ask("stop", {**at, "waitMs": 10000}, timeout=60).get("run") or {}
            if not was.get("ended"):
                raise Waits("the step's run before this one is still being stopped on its build pod; the next one starts once it is over", "stopping")
            drop_run(at["build"], at["step"])
        side = str((ask("slots").get("switch")) or "vps")
        branch = branch_of(wt)
        args: dict[str, Any] = {**at, "branch": branch or plan["branch"], "epoch": getattr(s, "epoch", None), "brief": plan["brief"], "model": plan["model"],
                                "base": "main", "attempt": _attempt(plan), "commitMessage": f"Step: {sw.get('title') or at['step']}"[:200]}
        if side == "runpod":
            repo = repo_url(wt)
            if not repo or not branch:
                raise Waits("a step on a build pod starts from GitHub, and this checkout's origin is not an https address of a repo there "
                            f"({'no origin' if not repo else 'the worktree is on no branch'})", "no_repo")
            keys = step_keys(plan)
            push_start(wt, branch, plan["branch"])   # the pod starts from GitHub: the start point is there first
            args.update(repo=repo, keys=keys)
        r = ask("run", args, timeout=RUN_TIMEOUT_S)
    except CannotAsk as e:
        if fallback_on():
            return {"where": "vps", "placed": False, "fallback": True}
        raise _cannot(e) from None
    run = r.get("run") if isinstance(r.get("run"), dict) else {}
    where, state = str(run.get("where") or "vps"), str(run.get("state") or "")
    if state == "back":
        raise Waits(str(run.get("why") or "RunPod has no room for the step now"), "back")
    if run.get("ended"):
        raise RuntimeError(f"Build Studio could not run the step: {str(run.get('why') or state)[:300]}")
    if state != "running":   # not placed yet (a pod is still starting): it is picked up on the next pass
        raise Waits("the step is being placed on a build pod; it is picked up on the next pass", "placing")
    if where == "runpod" and side != "runpod":   # placed before this pass asked (a pass was cut off): the start point is there now
        push_start(wt, branch, plan["branch"])
    return {"where": where, "placed": True, "said": str(run.get("whereSaid") or "") + (f" ({run.get('podName')})" if run.get("podName") else ""),
            "pod": str(run.get("podName") or run.get("pod") or ""), "branch": branch or plan["branch"], "own": bool(branch) and branch != plan["branch"]}


def _attempt(plan: dict[str, Any]) -> int:
    m = re.match(r"^t(\d+)$", str(plan.get("stage") or ""))
    return int(m.group(1)) if m else (5 if plan.get("stage") == "fix" else 1)


def run_ref(build: str, step: str) -> str:
    return f"{RUN_REFS}/{build}/{step}"


def _blob(text: str) -> str:
    out = subprocess.run(["git", "-C", str(root()), "hash-object", "-w", "--stdin"], input=text, capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(f"git hash-object failed: {out.stderr.strip()[:200]}")
    return out.stdout.strip()


def _keep_run(plan: dict[str, Any], wt: Path, after: float, went: dict[str, Any]) -> None:
    """Keep where a run that Build Studio placed is: its run name, its worktree, its branch and when it started, as
    a git ref (`refs/pv1-run/<build>/<step>`). Never a key, never a log. `settle` reads it."""
    sw = plan[SWITCH]
    rec = {"build": sw["build"], "step": sw["step"], "name": plan["name"], "worktree": str(wt), "where": went["where"], "after": after,
           "branch": went.get("branch") or "", "own": bool(went.get("own")), "pod": went.get("pod") or ""}
    _git(root(), "update-ref", run_ref(sw["build"], sw["step"]), _blob(json.dumps(rec)))


def read_run(build: str, step: str) -> dict[str, Any] | None:
    try:
        got = json.loads("\n".join(_git(root(), "cat-file", "-p", run_ref(build, step))))
    except (RuntimeError, ValueError):
        return None
    return got if isinstance(got, dict) else None


def drop_run(build: str, step: str) -> None:
    try:
        _git(root(), "update-ref", "-d", run_ref(build, step))
    except RuntimeError:
        pass


def kept_runs(build: str = "") -> list[dict[str, Any]]:
    """Every run that was sent through the switch and is not settled yet (of one build, else of every build)."""
    try:
        refs = _git(root(), "for-each-ref", "--format=%(refname)", f"{RUN_REFS}/{build}/" if build else f"{RUN_REFS}/")
    except RuntimeError:
        return []
    out = []
    for ref in refs:
        parts = ref[len(RUN_REFS) + 1:].split("/", 1)
        rec = read_run(parts[0], parts[1]) if len(parts) == 2 else None
        if rec:
            out.append(rec)
    return out


def end_ref(name: str) -> str:
    return f"{END_REFS}/{name}"


def _keep_end(name: str, exit_code: int, kind: str, note: str = "") -> dict[str, Any]:
    """The end of a run that did not run on this host, kept under its name where `run_end` reads it (a git ref)."""
    import time
    end = {"event": "session-end", "name": name, "exit": int(exit_code), "kind": kind, "note": str(note)[:500],
           "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    _git(root(), "update-ref", end_ref(name), _blob(json.dumps(end)))
    return end


def _pod_end(name: str, after: float) -> dict[str, Any] | None:
    try:
        end = json.loads("\n".join(_git(root(), "cat-file", "-p", end_ref(name))))
    except (RuntimeError, ValueError):
        return None
    return end if isinstance(end, dict) and _at(end.get("at")) >= after - 1 else None


def _say_ended(sw: dict[str, Any], state: str, exit_code: int | None = None, why: str = "", usage: dict[str, Any] | None = None) -> bool:
    """Tell Build Studio that a run the host ran itself is over (its slot is free, its measurement is kept)."""
    try:
        ask("ended", {"build": sw["build"], "step": sw["step"], "state": state, **({"exitCode": int(exit_code)} if exit_code is not None else {}),
                      **({"why": why[:800]} if why else {}), **({"usage": usage} if usage else {})})
        return True
    except CannotAsk as e:
        return e.code in ("conflict", "not_found")   # it was over there already, or was never sent: nothing more to say


def _log_lines(rec: dict[str, Any], lines: list[str], dropped: int, have: int) -> None:
    log = Path(rec["worktree"]) / f"{rec['name']}.log"
    try:
        with log.open("a", encoding="utf-8") as f:
            if dropped > have:
                f.write(f"({dropped - have} lines before these are gone)\n")
            for ln in lines:
                f.write(str(ln).replace("\n", " ")[:4000] + "\n")
    except OSError:
        pass


def _log_count(rec: dict[str, Any]) -> int:
    try:
        return max(0, int((Path(rec["worktree"]) / f"{rec['name']}.pod.log").read_text().strip() or 0))
    except (OSError, ValueError):
        return 0


def bring_back(rec: dict[str, Any], run: dict[str, Any]) -> str:
    """Bring a finished pod step's branch back from GitHub into its worktree, so the file fence, the notes, the clash
    check, the merge, the PR and CI work on it as on a step that ran here. '' when it is in, else why not (the
    worktree is left as it was)."""
    wt = Path(rec["worktree"])
    branch = str(run.get("branch") or rec.get("branch") or "")
    if not wt.is_dir() or not branch:
        return "its worktree is not here any more"
    out = subprocess.run(["git", "-C", str(wt), "fetch", "-q", "origin", f"+refs/heads/{branch}:refs/pv1-pod/{rec['build']}/{rec['step']}"], capture_output=True, text=True, timeout=300)
    if out.returncode != 0:
        raise Waits(f"the branch of the step that finished on a build pod could not be read from GitHub ({(out.stderr or out.stdout).strip()[:200]})", "fetch")
    ref = f"refs/pv1-pod/{rec['build']}/{rec['step']}"
    try:
        commit = str(run.get("commit") or "")
        head = _git(wt, "rev-parse", ref)[0]
        if commit and not head.startswith(commit[:12]) and not commit.startswith(head[:12]):
            return f"the branch on GitHub is at {head[:12]}, not at the commit the pod said it pushed ({commit[:12]})"
        out = subprocess.run(["git", "-C", str(wt), "merge", "-q", "--ff-only", ref], capture_output=True, text=True, timeout=120)
        if out.returncode != 0:
            return f"the branch that came back from the pod does not continue the step's start ({(out.stderr or out.stdout).strip()[:160]})"
    finally:
        subprocess.run(["git", "-C", str(wt), "update-ref", "-d", ref], capture_output=True, timeout=60)
    return ""


def _drop_remote(rec: dict[str, Any]) -> None:
    """A step's own branch on GitHub (pushed for a pod) goes once its work is back here; the build's branch stays."""
    if rec.get("own") and rec.get("branch"):
        subprocess.run(["git", "-C", str(root()), "push", "-q", "origin", "--delete", str(rec["branch"])], capture_output=True, timeout=120)


def settle(running: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Follow every run that was sent through the switch, once a pass (host/driver.py calls it before it collects):

    - **on a build pod:** its new log lines are added to the run's log here (so a silent run is seen, and the Terminal
      shows it). Done: its branch is brought back from GitHub into its worktree and its end is kept where `run_end`
      reads it (exit 0), so the pass collects it like any ended run. Failed or over its time: its end is kept with the
      pod's reason (a failed run: the jam fix takes it). **Back in line** (its pod died, or it lost its place): the
      step is reported to do again with the reason, never as a try and never as done (a run that is no step of a
      building build gets an end of exit BACK_EXIT, kind `back`, for its caller to send it again);
    - **on the VPS:** when its run here is over, Build Studio is told (`ended`, with what the keeper measured), so its
      slot is free and it is counted like a step on a pod;
    - **a run nobody waits for any more** (its step was stopped, failed or recalled, or its build is gone): it is
      ended where it runs. Flipping the switch never does this: only the step's own end does.

    `running` = the builds in the pipeline, every lane (the driver hands them in). Returns {ok, did: [lines], back:
    [{id, step, why}], waiting: [{id, step, why}]}. A Build Studio without a switch, or nothing sent: nothing."""
    out: dict[str, Any] = {"ok": True, "did": [], "back": [], "waiting": []}
    s = _studio()
    recs = kept_runs() if s is not None else []
    if not recs:
        return out
    builds = {b["id"]: b for b in running or []}
    for rec in recs:
        at = {"build": rec["build"], "step": rec["step"]}
        rid = f"{rec['build']}/{rec['step']}"
        b = builds.get(rec["build"])
        st = next((x for x in (b or {}).get("steps") or [] if x.get("id") == rec["step"]), None)
        is_step = b is not None and b.get("status") == "building" and st is not None
        orphan = b is None or (b.get("status") == "building" and (st is None or st.get("status") != "running"))
        try:
            if orphan:
                if rec.get("where") == "runpod":
                    ask("stop", {**at, "waitMs": 3000}, timeout=60)
                else:
                    _say_ended(at, "stopped", why="its step was stopped")
                _drop_remote(rec)
                drop_run(rec["build"], rec["step"])
                out["did"].append(f"{rid}: its run ({rec['name']}) is not waited for any more and was ended {'on its build pod' if rec.get('where') == 'runpod' else 'on the VPS'}")
                continue
            if rec.get("where") != "runpod":
                end = run_end(rec["name"], float(rec.get("after") or 0))
                if end is not None:
                    code = end.get("exit")
                    _say_ended(at, "done" if code == 0 else "failed", code if isinstance(code, int) else None,
                               "" if code == 0 else str(end.get("note") or f"the run ended with exit {code}"), runner.read_use(rec["name"], str(root()), drop=True))
                    drop_run(rec["build"], rec["step"])
                continue
            have = _log_count(rec)
            f = ask("follow", {**at, "from": have})
            run = f.get("run") if isinstance(f.get("run"), dict) else {}
            lines = [str(x) for x in f.get("lines") or []]
            if lines or int(f.get("dropped") or 0) > have:
                _log_lines(rec, lines, int(f.get("dropped") or 0), have)
                (Path(rec["worktree"]) / f"{rec['name']}.pod.log").write_text(str(int(f.get("next") or have + len(lines))))
            if not run.get("ended"):
                continue
            state, why = str(run.get("state") or ""), str(run.get("why") or "")
            if state == "back":
                why = why or "its build pod is gone"
                if is_step:
                    s.report({"id": rec["build"], "steps": [{"id": rec["step"], "status": "todo", "result": f"back in line, not counted as a try: {why}"[:500]}]}, "pipeline")
                else:
                    _keep_end(rec["name"], BACK_EXIT, "back", why)
                out["back"].append({"id": rec["build"], "step": rec["step"], "why": why})
                out["did"].append(f"{rid}: back in line ({why})"[:300])
            elif state == "done":
                trouble = bring_back(rec, run)
                _keep_end(rec["name"], 1 if trouble else 0, "pod", trouble or f"done on {run.get('whereSaid') or 'a build pod'}{' (' + str(run.get('podName')) + ')' if run.get('podName') else ''}")
                out["did"].append(f"{rid}: finished on its build pod" + (f", but {trouble}" if trouble else "; its branch is back here"))
            elif state == "stopped":
                pass   # whoever stopped it says what becomes of the step
            else:
                if run.get("pushed") or run.get("commit"):   # what it got done stays, as a failed run's work does here
                    bring_back(rec, run)
                _keep_end(rec["name"], int(run.get("exitCode") or 1) or 1, "pod", why or f"the run {state or 'failed'} on its build pod")
                out["did"].append(f"{rid}: {state or 'failed'} on its build pod ({why})"[:300])
            _drop_remote(rec)
            Path(rec["worktree"], f"{rec['name']}.pod.log").unlink(missing_ok=True)
            drop_run(rec["build"], rec["step"])
        except Waits as w:       # GitHub did not answer: the same is tried on the next pass
            out["waiting"].append({"id": rec["build"], "step": rec["step"], "why": w.why})
        except CannotAsk as e:
            if e.code in ("not_found", "not_available") and rec.get("where") == "runpod" and "no step" in e.detail:
                # Build Studio knows no such run any more (its rows are kept a day): the step is back in line
                if is_step:
                    try:
                        s.report({"id": rec["build"], "steps": [{"id": rec["step"], "status": "todo", "result": "back in line: Build Studio no longer knows its run on a build pod"}]}, "pipeline")
                    except Exception:  # noqa: BLE001 — said again on the next pass
                        continue
                drop_run(rec["build"], rec["step"])
                continue
            out["waiting"].append({"id": rec["build"], "step": rec["step"], "why": f"Build Studio could not be asked about the run ({e.detail})"})
        except Exception as e:  # noqa: BLE001 — a refused report, git trouble: the same is tried on the next pass
            out["waiting"].append({"id": rec["build"], "step": rec["step"], "why": str(getattr(e, "detail", "") or e)[:300]})
    return out


def stop_runs_of(build: str, steps: list[str] | None = None) -> list[str]:
    """End, where they run, the runs of a build that were sent through the switch (all of them, or the named steps'):
    a step on a build pod is stopped there, a step the host ran is told over (its processes are ended by its keeper
    and `cleanup`). Used for a recall, a person's Stop, the time cap and the loop check. Returns what was ended."""
    gone = []
    for rec in kept_runs(build):
        if steps is not None and rec["step"] not in steps:
            continue
        at = {"build": rec["build"], "step": rec["step"]}
        try:
            if rec.get("where") == "runpod":
                ask("stop", {**at, "waitMs": 3000}, timeout=60)
            else:
                _say_ended(at, "stopped", why="its step was stopped")
        except CannotAsk:
            continue   # tried again on the next pass (`settle` ends a run nobody waits for)
        _drop_remote(rec)
        Path(rec["worktree"], f"{rec['name']}.pod.log").unlink(missing_ok=True)
        drop_run(rec["build"], rec["step"])
        gone.append(f"{rec['build']}/{rec['step']} on {'its build pod' if rec.get('where') == 'runpod' else 'the VPS'}")
    return gone


def _at(iso: Any) -> float:
    from datetime import datetime
    try:
        return datetime.fromisoformat(str(iso or "").replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def exclude_own_files(wt: Path) -> None:
    """Keep the launcher's own files (OWN_FILES) out of git for every worktree of the repo (its common info/exclude)."""
    common = Path(_git(wt, "rev-parse", "--git-common-dir")[0])
    f = (common if common.is_absolute() else wt / common) / "info" / "exclude"
    have = f.read_text().splitlines() if f.is_file() else []
    missing = [x for x in OWN_FILES if x not in have]
    if missing:
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text("\n".join([*have, "# pipeline: the headless launcher's own files", *missing]) + "\n")


def host_ready() -> str:
    """'' when this process can do the pipeline's hands (gh and the headless launcher are here), else why not."""
    import shutil
    from . import prci
    if not shutil.which(prci.gh()):
        return "gh is not installed here: the pipeline's driver runs on the VPS host (drive.py)"
    if not headless().is_file():
        return f"the headless launcher {headless()} is not here: the driver on the VPS host runs this"
    return ""


def cleanup(bid: str) -> list[str]:
    """After a build landed: remove its worktree, its fix worktrees and its steps' own worktrees (git worktree remove
    --force) and their local branches. Returns what was removed. Never touches anything that isn't this build's."""
    if not ID_RE.match(bid or ""):
        raise ValueError("a build id is required")
    runner.end_build(run_prefix(bid))   # whatever its runs still have running goes first (leftovers names any left)
    r, out = root(), []
    try:
        out += stop_runs_of(bid)   # and what runs on a build pod is ended there
    except RuntimeError:
        pass
    try:
        if _git(r, "for-each-ref", "--format=%(refname)", f"{PUSHED_REFS}/{bid}"):
            heads = subprocess.run(["git", "-C", str(r), "ls-remote", "--heads", "origin", f"claude/pv1-{bid}-step-*"], capture_output=True, text=True, timeout=120)
            gone = heads.returncode == 0
            for line in heads.stdout.splitlines() if gone else []:
                br = line.split("\t")[-1].removeprefix("refs/heads/")
                if subprocess.run(["git", "-C", str(r), "push", "-q", "origin", "--delete", br], capture_output=True, timeout=120).returncode == 0:
                    out.append(f"{br} on origin")
                else:
                    gone = False
            if gone:
                _git(r, "update-ref", "-d", f"{PUSHED_REFS}/{bid}")
    except (RuntimeError, OSError, subprocess.TimeoutExpired):
        pass
    for pre in (f"{RUN_REFS}/{bid}/", f"{END_REFS}/{run_prefix(bid)}", f"{runner.USE_REFS}/{run_prefix(bid)}", f"refs/pv1-pod/{bid}/"):
        try:
            for ref in _git(r, "for-each-ref", "--format=%(refname)", pre if pre.endswith("/") else pre + "*"):
                if ref.startswith(pre):
                    _git(r, "update-ref", "-d", ref)
        except RuntimeError:
            pass
    wts = data_dir() / "worktrees"
    for wt in [*sorted([wts / bid, *wts.glob(f"{bid}-fix*")]), *sorted(wts.glob(f"{bid}-step-*"))]:
        if wt.is_dir():
            try:
                _git(r, "worktree", "remove", "--force", str(wt))
                out.append(str(wt))
            except RuntimeError:
                pass
    for br in _git(r, "branch", "--list", f"claude/pv1-{bid}", f"claude/pv1-{bid}-fix*", f"claude/pv1-{bid}-step-*", "--format=%(refname:short)"):
        try:
            _git(r, "branch", "-D", br)
            out.append(br)
        except RuntimeError:
            pass
    return out


def leftovers(bid: str) -> list[str]:
    """What a build still has on this host after cleanup: its worktrees, local branches and brief files ([] = none)."""
    if not ID_RE.match(bid or ""):
        raise ValueError("a build id is required")
    d, wts = data_dir(), data_dir() / "worktrees"
    left = [str(w) for w in sorted([wts / bid, *wts.glob(f"{bid}-fix*"), *wts.glob(f"{bid}-step-*")]) if w.exists()]
    left += _git(root(), "branch", "--list", f"claude/pv1-{bid}", f"claude/pv1-{bid}-fix*", f"claude/pv1-{bid}-step-*", "--format=%(refname:short)")
    left += [f"process {p} of a run of {bid}" for p in runner.build_procs(run_prefix(bid))]
    left += [f"step branches of {bid} on origin (pushed for a build pod)" for _ in _git(root(), "for-each-ref", "--format=%(refname)", f"{PUSHED_REFS}/{bid}")]
    left += [f"run {x['build']}/{x['step']} on {'a build pod' if x.get('where') == 'runpod' else 'the VPS'}" for x in kept_runs(bid)]
    return left + [str(f) for f in sorted((d / "briefs").glob(f"{bid}-*.md"))]


def remove_briefs(bid: str) -> list[str]:
    """Remove a build's brief files (<data>/briefs/<build id>-<step>.md, its jam-fix and fix-run briefs too)."""
    if not ID_RE.match(bid or ""):
        raise ValueError("a build id is required")
    out = []
    for f in sorted((data_dir() / "briefs").glob(f"{bid}-*.md")):
        try:
            f.unlink()
            out.append(str(f))
        except OSError:
            pass
    return out


def started(worktree: Path, step_id: str, ref: str = "") -> str:
    """The commit a step started from (its refs/pv1/<step> ref, or the ref named), or '' when it was never started here."""
    try:
        return _git(worktree, "rev-parse", "--verify", "-q", ref or start_ref(step_id))[0]
    except (RuntimeError, IndexError):
        return ""


def events_file() -> Path:
    """The headless launcher's own events log (session-start / session-end lines)."""
    return Path(os.environ.get("AXF_HEADLESS_DIR") or "/var/tmp/axf-headless") / "events.jsonl"


def run_end(name: str, after: float) -> dict[str, Any] | None:
    """The launcher's last session-end line for this run name at or after `after` (epoch seconds), else None (the
    keeper reads the same line the same way: host/runner.py last_end). A run on a build pod wrote no such line here:
    its end is the one `settle` kept for it (the same shape, `kind` = pod, or back for a run that is in line again)."""
    end = runner.last_end(str(events_file()), name, after)
    pod = _pod_end(name, after)   # a run on a build pod has no launcher here: `settle` keeps its end
    if end is None or (pod is not None and _at(pod.get("at")) >= _at(end.get("at"))):
        return pod if pod is not None else end
    return end


def run_prefix(bid: str) -> str:
    """What every run name of a build starts with (steps, jam-fix tries, runs after a clash, fix runs)."""
    return f"pv1-{bid}-"[:NAME_MAX]
