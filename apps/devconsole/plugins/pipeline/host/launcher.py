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
`host_ready()` says why this process can't run the pipeline's hands (no `gh`, no launcher script): the console
container answers plans and reports, the driver on the VPS host (drive.py) does the git, gh and headless work.

The queue part (build p-a22af5e9, Dec 31 2026; below `cleanup`): a build is split while it waits (`split_waiting`,
`split_in_background`: queue_split.py keeps the split with main's commit and its files), on its turn the kept split is
used unless main changed a file it uses (`turn`: queue_split.on_turn, the changed files in the log), and `take` hands a
queued build on to the driver the moment sched.pick gives it a free slot (the front build first, at most Brett's own
number of builds, otherwise as many as fill the slots). Test: host/test_launcher.py.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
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
    return {"since": since, "name": plan["name"], "pid": proc.pid}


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
    out += forget(bid)   # its kept split and its "handed on" mark: the queue is done with it
    return out


# --- The queue: a build is split while it waits and starts the moment a slot is its own (build p-a22af5e9) ----------
#
# The part that takes builds from the queue and starts them. It uses queue_split.py (the kept splits) and sched.py
# (which steps fill the slots); the splitter and the driver are handed in as functions, so the driver calls this with
# its own (splitter.design through `split`, its take through `hand`) and the tests with stand-ins.
#
# - `split_waiting(queue, …)`      the queued builds with no kept split (queue_split.to_split_now) are split one at a
#                                  time and kept with main's commit and the files they use. Splitting takes no step
#                                  slot. `split_in_background(…)` runs the same in a thread, one at a time.
# - `turn(entry, …)`               when it is a build's turn: queue_split.on_turn decides to use the kept split, split
#                                  again because main changed files it uses (named in the log), or split now.
# - `take(queue, running, hand, …)` hands queued builds on to the driver while there are free slots: the running
#                                  builds and the queued ones with a kept split go to sched.pick in queue order, so the
#                                  build in front gets a slot first, the next ones take only free slots whose files do
#                                  not meet a running build's, and at most `max_builds` (Brett's own number) run at once;
#                                  without it, as many as fill the slots. A build no longer waits for the one in front
#                                  to be done.
# - After a restart nothing is split or started twice: the kept splits are read from disk again, a build being split
#   is held by a lock file (another process waits for it, then finds the split kept), and a build handed on carries a
#   mark (`<id>.started` beside its kept split) until `forget` (it left the queue) or `cleanup` (it landed).

def splits_dir() -> Path:
    from . import queue_split
    return queue_split.splits_dir()


def main_sha(repo: Path | None = None) -> str:
    """The commit main is on now (origin/main, else main), '' when git cannot say."""
    r = repo or root()
    for ref in (BASE, "main"):
        try:
            return _git(Path(r), "rev-parse", "--verify", "-q", ref)[0]
        except (RuntimeError, IndexError, OSError, subprocess.SubprocessError):
            continue
    return ""


def default_split(item: dict[str, Any], repo: Path, slots: int) -> dict[str, Any]:
    """The splitter's own entry point, called as it is: splitter.design (Fable's build steps, or the fallback)."""
    from . import splitter
    return splitter.design(item, repo, slots, keep=True)


def _plain(x: Any) -> Any:
    """A split as it can be kept (only plain values: a set or a path becomes a list or text)."""
    return json.loads(json.dumps(x, default=lambda v: sorted(v) if isinstance(v, (set, frozenset)) else str(v)))


def _plan_files(item: dict[str, Any]) -> list[str]:
    return [f for s in item.get("steps") or [] if isinstance(s, dict) for f in (s.get("files") or []) if isinstance(f, str)]


def _bid(entry: Any) -> str:
    return str(entry.get("id") or "") if isinstance(entry, dict) else str(entry or "")


class _Lock:
    """One build split at a time, across threads and processes: an flock on `.<id>.lock` in the splits folder. A
    process that dies lets go of it by itself, so a restart never finds a build locked for ever."""

    def __init__(self, name: str):
        self.path = splits_dir() / f".{name}.lock"
        self.fd: int | None = None

    def __enter__(self) -> "_Lock":
        import fcntl
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o644)
        fcntl.flock(self.fd, fcntl.LOCK_EX)
        return self

    def __exit__(self, *_: Any) -> None:
        import fcntl
        if self.fd is not None:
            fcntl.flock(self.fd, fcntl.LOCK_UN)
            os.close(self.fd)
            self.fd = None


def _split_keep(item: dict[str, Any], repo: Path, sha: str, split: Any, slots: int) -> dict[str, Any]:
    from . import queue_split
    got = _plain(split(item, repo, slots) or {})
    if not isinstance(got, dict):
        raise ValueError("the splitter answered no split")
    queue_split.keep(item["id"], got, sha, _plan_files(item))
    return got


def split_waiting(queue: list[Any], repo: Path | None = None, sha: str = "", split: Any = None,
                  slots: int | None = None, limit: int | None = None) -> list[dict[str, Any]]:
    """Split the queued builds that have no kept split yet, one at a time, in queue order, and keep each with main's
    commit and the files it uses. → [{id, state: split | kept | failed, why?}] (kept = another process split it while
    this one waited for the lock). A build the splitter fails on is skipped (it is split again on its turn)."""
    from . import queue_split, sched
    repo, split = Path(repo or root()), split or default_split
    slots = int(slots or sched.DEFAULT_SLOTS)
    sha = sha or main_sha(repo)
    out: list[dict[str, Any]] = []
    if not sha:
        return out
    for entry in queue_split.to_split_now(queue):
        if limit is not None and len(out) >= limit:
            break
        if not isinstance(entry, dict) or not entry.get("steps") or started_mark(_bid(entry)):
            continue
        bid = entry["id"]
        with _Lock(bid):
            if queue_split.kept(bid) is not None:
                out.append({"id": bid, "state": "kept"})
                continue
            try:
                _split_keep(entry, repo, sha, split, slots)
                out.append({"id": bid, "state": "split"})
            except Exception as e:  # noqa: BLE001 — never holds the queue: the build is split on its turn instead
                out.append({"id": bid, "state": "failed", "why": str(e)[:200]})
    return out


_BG: dict[str, Any] = {"thread": None}


def split_in_background(queue: list[Any], repo: Path | None = None, sha: str = "", split: Any = None,
                        slots: int | None = None) -> bool:
    """split_waiting in a thread of its own, one build at a time. False when one is still splitting (the next call
    picks up what is left) or nothing is waiting. Never takes a step slot."""
    import threading
    from . import queue_split
    t = _BG.get("thread")
    if t is not None and t.is_alive():
        return False
    if not queue_split.to_split_now(queue):
        return False
    t = threading.Thread(target=split_waiting, args=(list(queue),), kwargs={"repo": repo, "sha": sha, "split": split, "slots": slots},
                         name="pipeline-queue-split", daemon=True)
    _BG["thread"] = t
    t.start()
    return True


def turn(entry: dict[str, Any], repo: Path | None = None, sha: str = "", split: Any = None,
         slots: int | None = None) -> dict[str, Any]:
    """It is the build's turn: {id, how: use | split_again | split, split, changed, log: [lines]}. The kept split is
    used unless main changed files it uses since it was made (those files go in the log); with none kept it is split
    now. Under the build's lock, so a split running in the background for it is waited for, not done twice."""
    from . import queue_split, sched
    repo, split = Path(repo or root()), split or default_split
    slots = int(slots or sched.DEFAULT_SLOTS)
    bid = entry["id"]
    sha = sha or main_sha(repo)
    with _Lock(bid):
        how, got = queue_split.on_turn(bid, repo, sha)
        if how == "use":
            return {"id": bid, "how": "use", "split": got, "changed": [],
                    "log": [f"{bid}: its turn; the split made while it waited is used (main changed none of its files)"]}
        changed = list(got or []) if how == "split_again" else []
        new = _split_keep(entry, repo, sha, split, slots)
        if how == "split_again":
            line = (f"{bid}: its turn; split again because main changed {len(changed)} file{'' if len(changed) == 1 else 's'} it uses: "
                    + ", ".join(changed[:10]) + (" …" if len(changed) > 10 else "")) if changed else \
                   f"{bid}: its turn; split again because its kept split could not be checked against main"
        else:
            line = f"{bid}: its turn; split now (it had no kept split)"
        return {"id": bid, "how": how, "split": new, "changed": changed, "log": [line]}


def _mark(bid: str) -> Path:
    if not ID_RE.match(bid or ""):
        raise ValueError("a build id is required")
    return splits_dir() / f"{bid}.started"


def started_mark(bid: str) -> bool:
    """Whether the build was handed on to the driver already (it survives a restart)."""
    try:
        return _mark(bid).is_file()
    except ValueError:
        return False


def forget(bid: str) -> list[str]:
    """The queue is done with a build (it left the queue, landed or was recalled): its kept split and its mark go."""
    from . import queue_split
    out: list[str] = []
    try:
        if queue_split.drop(bid):
            out.append(f"split {bid}")
        m = _mark(bid)
    except ValueError:
        return out
    for f in (m, splits_dir() / f".{bid}.lock"):
        try:
            f.unlink()
            out.append(str(f))
        except FileNotFoundError:
            pass
    return out


def sched_build(bid: str, split: dict[str, Any] | None, item: dict[str, Any] | None = None, state: str = "") -> dict[str, Any]:
    """A build as sched.py reads it, from its split's steps (else the plan's): files, dependsOn (the split's `after`),
    minutes, and a state (`state` for every step when given, else each step's own, else waiting)."""
    steps = (split or {}).get("steps") or (item or {}).get("steps") or []
    out = []
    for s in steps:
        if not isinstance(s, dict) or not s.get("id"):
            continue
        st = state or {"running": "running", "done": "done", "failed": "failed"}.get(str(s.get("state") or s.get("status") or ""), "waiting")
        out.append({"id": s["id"], "files": list(s.get("files") or []), "dependsOn": list(s.get("dependsOn") or s.get("after") or []),
                    "minutes": s.get("minutes") or 0, "state": st})
    return {"id": bid, "steps": out}


def take(queue: list[Any], running: list[dict[str, Any]], hand: Any, repo: Path | None = None, sha: str = "",
         split: Any = None, slots: int | None = None, max_builds: int | None = None) -> dict[str, Any]:
    """Hand queued builds on to the driver while there are free slots. `running` = the builds already in the pipeline
    (sched shape, front first: {id, steps: [{id, files, dependsOn, state}]}); `queue` = Build Studio's queued builds in
    order; `hand(entry, split)` = the driver's take, → {ok, …}. A queued build that has a kept split is handed on as soon
    as sched.pick gives one of its steps a slot (the build in front first, files that do not meet a running build's,
    at most `max_builds` builds at once). The front build of the line with nothing running gets its turn even without a
    kept split (it is split now). → {handed: [{id, how, changed}], log: [lines], slotLine, waiting: [ids]}."""
    from . import queue_split, sched
    repo = Path(repo or root())
    slots = int(slots or sched.DEFAULT_SLOTS)
    sha = sha or main_sha(repo)
    on = {b["id"] for b in running if isinstance(b, dict) and b.get("id")}
    line = [b for b in running if isinstance(b, dict) and b.get("id")]
    waiting: list[dict[str, Any]] = []
    for entry in queue or []:
        bid = _bid(entry)
        if not isinstance(entry, dict) or not bid or bid in on or started_mark(bid):
            continue   # running already, or handed on before a restart: never started twice
        if entry.get("state") and entry["state"] not in queue_split.QUEUED:
            continue
        waiting.append(entry)
    builds = list(line)
    for i, entry in enumerate(waiting):
        got = queue_split.kept(entry["id"])
        if got is None and not (i == 0 and not line):
            continue   # still being split while it waits: it is not its turn before that
        builds.append(sched_build(entry["id"], got, entry, state="waiting"))
    def mine(bid: str) -> list[str]:
        return [st for b, st in sched.pick(builds, slots=slots, max_builds=max_builds) if b == bid]

    handed: list[dict[str, Any]] = []
    log: list[str] = []
    for entry in waiting:
        bid = entry["id"]
        if not mine(bid):
            continue   # no slot is its own yet: the front build has first call, or its files meet a running build's
        try:
            t = turn(entry, repo, sha, split, slots)
        except Exception as e:  # noqa: BLE001 — the splitter failed on its turn: it stays queued, the next pass tries again
            log.append(f"{bid}: its turn, but it could not be split: {str(e)[:200]}")
            continue
        log += t["log"]
        if t["how"] != "use":   # a new split: are its steps still clear of the running builds' files?
            new = sched_build(bid, t["split"], entry, state="waiting")
            builds = [new if b["id"] == bid else b for b in builds] if any(b["id"] == bid for b in builds) else [*builds, new]
        first = mine(bid)
        if not first:
            log.append(f"{bid}: after the new split its steps meet a running build's files; it waits for a slot")
            continue
        r = hand(entry, t["split"]) or {}
        if r.get("ok") is False:
            log.append(f"{bid}: the driver did not take it: {str(r.get('refused') or r.get('note') or '')[:200]}")
            continue
        m = _mark(bid)
        m.parent.mkdir(parents=True, exist_ok=True)
        m.touch()
        handed.append({"id": bid, "how": t["how"], "changed": t["changed"], "steps": first})
        # its first steps take their slots: the builds behind it see them as running (files and slots)
        builds = [b if b["id"] != bid else {**b, "steps": [{**st, "state": "running"} if st["id"] in first else st for st in b["steps"]]}
                  for b in builds]
    return {"handed": handed, "log": log, "slotLine": sched.why_empty(builds, slots=slots, max_builds=max_builds),
            "waiting": [e["id"] for e in waiting if e["id"] not in {h["id"] for h in handed}]}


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
