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
the worktree (`refs/pv1/<step id>`, so git is the record, no data file), then the headless launcher, detached (it starts
its own tmux session and returns). `run_end(name, after)` reads the launcher's own `session-end` line
(`$AXF_HEADLESS_DIR/events.jsonl`) for the step's session, so a finished run is found by a call, never by a timer.
`AXF_PIPELINE_HEADLESS` points the launch at another script (tests use a stub; never a way round the model check).

What a headless step run is given besides `--model` (CLAUDE_ARGS, the same as the console's hand builds): permission mode
`acceptEdits` with the plain file and shell tools, and `--settings {"disableAllHooks":true}` so the SessionStart sync
hook (claude-sync) does not pour the hub's `_claude/` files into the build's worktree (they would count as touched
files and fail the step). The launcher's own files (`pv1-*.log`, `pv1-*.jsonl`, the watch-live log) are kept out of
git through the repo's `info/exclude` (`exclude_own_files`), so a step's diff and the PR's commit never carry them.
A run name is at most 48 characters: the launcher's session-end line carries the name cut to 48.
**The wake-up** (Jan 1 2027): inside a pass of drive.py (`AXF_PIPELINE_WAKE=on`) `start_step` also starts the run's
waker (`start_waker`: `drive.py wake-after <name> <since>`), which waits for the run's session-end line (`wait_end`)
and then wakes the pipeline (`drive.py wake`: one normal pass, queued behind a running one). `ends_since(offset)` is
the cheap look the driver makes while a pass is busy with a split: which of the pipeline's runs ended since then.
`host_ready()` says why this process can't run the pipeline's hands (no `gh`, no launcher script): the console
container answers plans and reports, the driver on the VPS host (drive.py) does the git, gh and headless work.
"""
from __future__ import annotations

import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path
from typing import Any

from . import notes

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
            "prepare": prepare, "argv": argv, "cwd": str(wt), **side}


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
    """Run a launch plan: prepare the worktree (once), write the brief, keep the start commit as refs/pv1/<step>, start
    the headless launcher detached. Returns {since, name, pid}. Raises RuntimeError when a part fails (nothing started)."""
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
    proc = subprocess.Popen(plan["argv"], cwd=wt, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, start_new_session=True)
    waker = start_waker(plan["name"], brief.stat().st_mtime)
    return {"since": since, "name": plan["name"], "pid": proc.pid, **({"waker": waker} if waker else {})}


# ── the wake-up: a run that ends wakes the pipeline at once ─────────────────────────────────────────────────────────
#
# The headless launcher (deploy/claude-headless.sh) is shared with every other Claude run on the server and has no
# hook of its own, so the pipeline watches its own runs: `start_step` starts, beside every run it launches, a small
# waker (`drive.py wake-after <run name> <since>`) that waits for that run's session-end line and then asks for one
# normal pass (`drive.py wake`). Only a run started by a pass of this pipeline gets one: drive.py sets WAKE_ENV for the
# length of a pass, so tests, the console and every other caller of start_step start none. The cron sweep (every
# minute) is the backup for a wake-up that got lost (a crash, a server restart).

WAKE_ENV = "AXF_PIPELINE_WAKE"            # "on" while a pass of drive.py runs: the runs it starts get a waker
WAKE_MAX_ENV = "AXF_PIPELINE_WAKE_MAX_S"  # how long a waker waits for its run at the most (tests: a short time)
WAKE_MAX_S = 4 * 3600                     # past the driver's STEP_MAX_S (3 h): a run that long is the sweep's
WAKE_OWNER_ENV = "AXF_PIPELINE_WAKE_OWNER"  # a pid: the waker also ends once it is gone (a test's own process)
WAKE_POLL_S = 0.5                         # a waker looks at the launcher's events file this often (a stat; read only when it grew)
DRIVE = Path(__file__).resolve().parents[1] / "drive.py"


def events_file() -> Path:
    """The launcher's own events file: a session-start and a session-end line per run."""
    return Path(os.environ.get("AXF_HEADLESS_DIR") or "/var/tmp/axf-headless") / "events.jsonl"


def _waker_out(fd: int) -> int | None:
    """Where a waker writes: the pass's own output when that is a file (cron's log), else nowhere. A waker lives as
    long as its run, so it must never hold a pipe or socket open that the pass's caller reads to its end (a pass
    spawned with piped output would otherwise never be seen to finish while its run goes on)."""
    try:
        mode = os.fstat(fd).st_mode
    except OSError:
        return subprocess.DEVNULL
    return None if stat.S_ISREG(mode) or stat.S_ISCHR(mode) else subprocess.DEVNULL


def start_waker(name: str, since: float) -> int | None:
    """Start the waker of one run (only inside a pass of this pipeline: WAKE_ENV is "on"). Detached in a session of
    its own, so the end of the pass (or its `timeout`) never takes it along; its output goes where the pass's goes
    (the pipeline's log). → its pid, or None when none was started. A waker that cannot start changes nothing: the
    sweep collects the run."""
    if os.environ.get(WAKE_ENV) != "on" or not DRIVE.is_file():
        return None
    env = {k: v for k, v in os.environ.items() if k not in (WAKE_ENV, "AXF_PIPELINE_PASS_ENDS")}
    try:
        p = subprocess.Popen([sys.executable, str(DRIVE), "wake-after", name, f"{since:.3f}"], stdin=subprocess.DEVNULL,
                             stdout=_waker_out(1), stderr=_waker_out(2), env=env, start_new_session=True, close_fds=True)
    except OSError:
        return None
    return p.pid


def ends_since(offset: int) -> tuple[int, list[str]]:
    """The pipeline's runs (names `pv1-…`) whose session-end line was written after byte `offset` of the events file,
    and the new offset. Cheap: a stat, and only what was added is read. A file that got shorter is read from the
    start. offset -1 = where the file ends now (nothing is reported)."""
    f = events_file()
    try:
        size = f.stat().st_size
    except OSError:
        return 0, []
    if offset < 0 or size == offset:
        return size, []
    if size < offset:
        offset = 0
    try:
        with f.open("rb") as fh:
            fh.seek(offset)
            chunk = fh.read(size - offset)
    except OSError:
        return offset, []
    cut = chunk.rfind(b"\n") + 1   # a line still being written is read next time, whole
    names = []
    for line in chunk[:cut].decode(errors="replace").splitlines():
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if isinstance(e, dict) and e.get("event") == "session-end" and str(e.get("name") or "").startswith("pv1-"):
            names.append(str(e["name"]))
    return offset + cut, names


def wait_end(name: str, since: float, max_s: float | None = None, poll_s: float = WAKE_POLL_S) -> dict[str, Any] | None:
    """Wait for the session-end line of run `name` (at or after `since`). → the line, or None when the wait ended
    without one: after `max_s` (WAKE_MAX_ENV, else WAKE_MAX_S), once the launcher's events folder is gone (a test's
    temp folder), or once the process WAKE_OWNER_ENV names is gone (a test's own). It only reads: it never touches the
    run."""
    import time
    if max_s is None:
        try:
            max_s = float(os.environ.get(WAKE_MAX_ENV) or WAKE_MAX_S)
        except ValueError:
            max_s = WAKE_MAX_S
    until = time.time() + max_s
    owner = os.environ.get(WAKE_OWNER_ENV, "")
    seen = -2
    while True:
        f = events_file()
        if not f.parent.is_dir() or (owner.isdigit() and not Path(f"/proc/{owner}").exists()):
            return None
        try:
            size = f.stat().st_size
        except OSError:
            size = -1
        if size != seen:
            seen = size
            end = run_end(name, since)
            if end is not None:
                return end
        if time.time() >= until:
            return None
        time.sleep(poll_s)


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
    r, out = root(), []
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


def run_end(name: str, after: float) -> dict[str, Any] | None:
    """The launcher's last session-end line for this run name at or after `after` (epoch seconds), else None."""
    from datetime import datetime
    f = Path(os.environ.get("AXF_HEADLESS_DIR") or "/var/tmp/axf-headless") / "events.jsonl"
    if not f.is_file():
        return None
    end = None
    for line in f.read_text(errors="replace").splitlines()[-5000:]:
        try:
            e = json.loads(line)
            if not isinstance(e, dict):
                continue
            at = datetime.fromisoformat(str(e.get("at", "")).replace("Z", "+00:00")).timestamp()
        except ValueError:
            continue
        if e.get("event") == "session-end" and e.get("name") == name and at >= after - 1:
            end = e
    return end
