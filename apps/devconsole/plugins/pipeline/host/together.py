"""Putting side-by-side steps together: joined as each one ends, clashes counted, nothing held up.

The splitter's file list is a forecast. Steps run side by side, and two of them will sometimes change the same file.
Until Dec 31 2026 the step that ended second was then **built again from the start** on top of the first one (a
re-run after a clash), and the merge ran inside the pass that starts steps. Both are gone:

- **Every step of a build with more than one step works in a copy (worktree) of its own** (`make`, `apart`):
  `<data>/worktrees/<build id>-step-<step id>`, on its own branch `claude/pv1-<build id>-step-<step id>`, made off the
  build's branch as it stands then. For every build that starts now (`noRounds`), whoever designed its steps and
  whatever files they name: two steps that change different parts of the same file start at the same time. A build
  with one step works in the build's worktree; a build still in rounds (one that was running on Dec 30 2026) gives a
  copy to every step whose round holds another, as before.
- **A finished step is put in in the background** (`start_put_in(build, step)`, returns at once): a process of its
  own (or a thread, when the caller hands in its own `run_fable` / `run_tests`), one at a time per build behind the
  join's lock (join.put_in), never inside the pass that starts steps. Three steps ending in the same minute are put in
  one after another and none is lost.
  - Git joins it alone: the tests of just the files both changed run (`tests_run`: step_checks.quick_check, one minute
    at most) and it goes on.
  - Git cannot: a short run on Fable (`fable_run`: the pipeline's one-shot Fable session, splitter.ask) gets both
    changes and what each step was for, and joins them. **The step is never built again from the start.**
  - The join fails too (no answer, or the joined files' tests fail): the build's branch is exactly as it was and the
    step's work stays on its own branch, kept under `refs/pv1-kept/<step id>`. It is tried again on the next pass,
    JOIN_MAX times in all; after that the step is failed with the reason. Never a re-run.
- **Every clash is counted on its file** (clashes.record): each file both sides changed, with how it was joined
  (git | fable | failed). `clash_counts(build)` is the build's count per file; a file that keeps clashing is on the
  list of files to split (clashes.to_split, read by the splitter).
- **Every running step still sees the newest work** (`refresh`): after a step is put in, the build's branch is
  brought into the copies of the running steps it touches (join.who_to_refresh), without stopping them: the runner's
  `refresh_running` when runner.py has one, else join.bring_in on their copies. What came in that way is never taken
  for the running step's own work (`refs/remotes/pv1-seen/<build id>`, read by launcher.own_changes).
- **Checks may start before the last step is done** (`parts_ready(build)`): which steps are in the build's branch
  now, and the commit that holds them, so it can be pushed for checks.
- `bring` is what the pass calls for an ended step: it starts the put-in (or reads how it went) and never waits for
  it longer than GRACE_S; while a put-in is going it raises (the pass lists the step as waiting, and starts others).
- The status and notes files every step writes (notes.py) never clash (join.put_in settles them); a step's own notes
  file, which git never commits, is carried into the build's worktree (`carry_notes`).
- **What a step changed beyond its forecast is kept** (`beyond`), as before.

No data file: git is the record. `refs/pv1-in/<step id>` = the join commit of a step that was put in;
`refs/pv1-join/<step id>/<n>` = how its n-th put-in went (a small blob); a put-in that is going holds a lock file in
the repository's own git folder (`pv1-join/`), which a process that dies lets go of by itself. Run names and refs of
re-runs after a clash (`refs/pv1-clash/…`, `-c<n>`) are still read, so a build that was mid re-run when this landed
is found, stopped and cleaned up as before; none is made any more.
"""
from __future__ import annotations

import fcntl
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator

from . import clashes as clash_log
from . import join, launcher, notes

CLASH_MAX = 3          # the re-runs after a clash a step could have had (none is made any more; their names are still read)
JOIN_MAX = 3           # put-ins tried per step; when the last one fails too the step is failed with the reason
GRACE_S = 5.0          # how long `bring` waits for a put-in it started: git alone is done by then, a Fable run is not
FABLE_S = 300          # the short Fable run that joins one file
TESTS_S = 60           # the tests of just the joined files: one minute at most (Brett, Dec 31 2026)
JOINER = "AXF_PIPELINE_JOINER"   # tests / override: a shell command that reads the join prompt on stdin and prints the file; `off` = no Fable run
CHILD = "import sys; sys.path.insert(0, sys.argv[1]); from host import together; raise SystemExit(together.main(sys.argv[2:]))"
WAKE = "AXF_PIPELINE_WAKE"       # a shell command run when a put-in ends (the driver's wake, so the next step starts at once)
MARK = "This step is run again after a clash."
NODE_SUFFIXES = (".js", ".mjs", ".cjs")


# ── where a step works ──────────────────────────────────────────────────────────────────────────────────────────────

def build_dir(bid: str) -> Path:
    return launcher.data_dir() / "worktrees" / bid


def step_dir(bid: str, sid: str) -> Path:
    return launcher.data_dir() / "worktrees" / f"{bid}-step-{sid}"


def step_branch(bid: str, sid: str) -> str:
    return f"claude/pv1-{bid}-step-{sid}"


def apart(item: dict[str, Any], group: list[str], no_rounds: bool = False) -> bool:
    """Whether a step that starts now works in a worktree of its own. `group` = the round the splitter put it in
    (its own id included). No rounds (every build that starts now, whoever designed its steps): every step of a build
    with more than one step, since another step may start beside it at any moment and two steps on the same file no
    longer wait for each other. In rounds (a build that was already running on Dec 30 2026): a step whose round
    holds another."""
    if no_rounds:
        return len(item.get("steps") or []) > 1
    return len(group) > 1


def place(bid: str, sid: str) -> Path:
    """Where a step's run works: its own worktree when it has one (it runs side by side), else the build's."""
    d = step_dir(bid, sid)
    return d if d.is_dir() else build_dir(bid)


def clash_ref(sid: str, n: int) -> str:
    return f"refs/pv1-clash/{sid}/{n}"


def in_ref(sid: str) -> str:
    return f"refs/pv1-in/{sid}"


def note_file(bid: str, sid: str) -> Path:
    return launcher.data_dir() / "briefs" / f"{bid}-{sid}-clash.md"


def _refs(prefix: str) -> list[str]:
    try:
        return launcher._git(launcher.root(), "for-each-ref", "--format=%(refname)", prefix)
    except (RuntimeError, OSError, subprocess.TimeoutExpired):
        return []


def join_ref(sid: str, n: int | str) -> str:
    return f"refs/pv1-join/{sid}/{n}"


def kept_ref(sid: str) -> str:
    return f"refs/pv1-kept/{sid}"


def seen_ref(bid: str) -> str:
    """The build's branch as it was last brought into running steps' copies. Under refs/remotes so that
    launcher.own_changes (`--remotes`) reads those commits as merged in, never as the running step's own work."""
    return f"refs/remotes/pv1-seen/{bid}"


def build_branch(bid: str) -> str:
    return f"claude/pv1-{bid}"


def clashes(sid: str) -> int:
    """How many times a step was run again after a clash (its kept commits under refs/pv1-clash/<step>/). Always 0
    for a step of today: a clash is joined, never run again. Read for builds from before Dec 31 2026."""
    if not launcher.ID_RE.match(sid or ""):
        return 0
    return len(_refs(f"refs/pv1-clash/{sid}/"))


def run_base(bid: str, sid: str, n: int | None = None) -> str:
    """A step's run name: `pv1-<build>-<step>`, and `…-c<n>` for its n-th run after a clash (cut so the mark and a
    retry stage after it both survive the launcher's 48 characters)."""
    n = clashes(sid) if n is None else n
    full = f"pv1-{bid}-{sid}"
    if not n:
        return full[:launcher.NAME_MAX]
    suf = f"-c{n}"
    return full[:launcher.NAME_MAX - 4 - len(suf)] + suf


def brief_path(bid: str, sid: str, n: int | None = None) -> Path:
    n = clashes(sid) if n is None else n
    return launcher.data_dir() / "briefs" / (f"{bid}-{sid}-c{n}.md" if n else f"{bid}-{sid}.md")


def names(bid: str, sid: str) -> list[str]:
    """Every run-name base a step can have: its first run and its runs after a clash."""
    return [run_base(bid, sid, n) for n in range(0, CLASH_MAX + 1)]


def with_clash(bid: str, sid: str, brief: str) -> str:
    """A step's brief with its clash note at the end, when it is being run again after a clash."""
    f = note_file(bid, sid)
    if not brief.strip() or MARK in brief or not f.is_file():
        return brief
    return brief.rstrip() + "\n\n" + f.read_text().strip() + "\n"


# ── git ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _try(wt: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(wt), *args], capture_output=True, text=True, timeout=120)


def _head(wt: Path) -> str:
    return launcher._git(wt, "rev-parse", "HEAD")[0]


def checkpoint(wt: Path, message: str) -> str:
    """Commit whatever the worktree holds that is not committed yet (nothing = no commit). → its head."""
    if launcher._git(wt, "status", "--porcelain"):
        launcher._git(wt, "add", "-A")
        launcher._git(wt, "commit", "-q", "--no-verify", "-m", message)
    return _head(wt)


def make(bid: str, sid: str) -> Path:
    """The step's own worktree, made off the build's branch as it stands now (what earlier rounds left there is
    committed first). One that is already there is kept as it is."""
    swt = step_dir(bid, sid)
    if swt.is_dir():
        return swt
    bwt = build_dir(bid)
    launcher.exclude_own_files(bwt)
    checkpoint(bwt, "Work so far, before the next steps run side by side")
    _try(bwt, "worktree", "prune")
    out = _try(bwt, "worktree", "add", "-B", step_branch(bid, sid), str(swt), "HEAD")
    if out.returncode != 0:
        raise RuntimeError(f"git worktree add (the step's own) failed: {out.stderr.strip()[:200]}")
    return swt


def carry_notes(bid: str, sid: str) -> list[str]:
    """Copy the status and notes files a step wrote in its own worktree (`_claude/builds/notes/…`) into the build's
    worktree. Git never commits that folder, so a merge does not carry them: without this a step's notes would go
    with its worktree. A file that is already there with other words keeps both (the step's lines are added)."""
    swt, bwt, out = step_dir(bid, sid), build_dir(bid), []
    src = swt / notes.NOTES_DIR
    if not src.is_dir():
        return out
    for f in sorted(x for x in src.rglob("*") if x.is_file()):
        rel = f.relative_to(swt)
        to = bwt / rel
        body = f.read_text(errors="replace")
        if to.is_file():
            have = to.read_text(errors="replace")
            mine = rel.name == f"{sid}.md"   # the step's own file: its latest words stand
            if have == body or (not mine and body.strip() in have):
                continue
            if not mine:
                body = have.rstrip() + "\n\n" + body
        to.parent.mkdir(parents=True, exist_ok=True)
        to.write_text(body)
        out.append(str(rel))
    return out


def drop(bid: str, sid: str) -> list[str]:
    """Remove a step's own worktree and branch once its work is in the build's branch; its logs go to the build's
    worktree first (they are the launcher's own files, never in git)."""
    swt, bwt, gone = step_dir(bid, sid), build_dir(bid), []
    if swt.is_dir():
        for pat in ("pv1-*.log", "pv1-*.jsonl"):
            for f in swt.glob(pat):
                try:
                    shutil.move(str(f), str(bwt / f.name))
                except OSError:
                    pass
        if _try(launcher.root(), "worktree", "remove", "--force", str(swt)).returncode == 0:
            gone.append(str(swt))
    if _try(launcher.root(), "branch", "-D", step_branch(bid, sid)).returncode == 0:
        gone.append(step_branch(bid, sid))
    return gone


def clear_step(bid: str, sid: str) -> list[str]:
    """Remove what a step's earlier trip left of its put-ins and clashes: the kept commits' refs, its brought-in ref,
    how its put-ins went, its clash note. Called on a step's first try and when a build is stopped or has landed."""
    gone = []
    if launcher.ID_RE.match(sid or ""):
        for r in [*_refs(f"refs/pv1-clash/{sid}/"), *_refs(in_ref(sid)), *_refs(f"refs/pv1-join/{sid}/"), *_refs(kept_ref(sid))]:
            if _try(launcher.root(), "update-ref", "-d", r).returncode == 0:
                gone.append(r)
    try:
        note_file(bid, sid).unlink()
        gone.append(str(note_file(bid, sid)))
    except OSError:
        pass
    return gone


def clear_build(item: dict[str, Any]) -> list[str]:
    gone: list[str] = []
    bid = str(item.get("id") or "")
    for st in item.get("steps") or []:
        gone += clear_step(bid, str(st.get("id") or ""))
    if launcher.ID_RE.match(bid):
        for r in _refs(seen_ref(bid)):
            if _try(launcher.root(), "update-ref", "-d", r).returncode == 0:
                gone.append(r)
        for f in _run_dir().glob(f"{bid}-step-*.run"):
            f.unlink(missing_ok=True)
    return gone


def markers(item: dict[str, Any]) -> list[str]:
    """The clash, put-in and brought-in refs a build still has in the repo ([] = none)."""
    out: list[str] = []
    for st in item.get("steps") or []:
        sid = str(st.get("id") or "")
        if launcher.ID_RE.match(sid):
            out += [*_refs(f"refs/pv1-clash/{sid}/"), *_refs(in_ref(sid)), *_refs(f"refs/pv1-join/{sid}/"), *_refs(kept_ref(sid))]
    bid = str(item.get("id") or "")
    return out + (_refs(seen_ref(bid)) if launcher.ID_RE.match(bid) else [])


# ── the quick checks ────────────────────────────────────────────────────────────────────────────────────────────────

def check(name: str, data: bytes) -> str:
    """'' when a file's content passes the quick check for its kind, else what is wrong in a few words. Quick means
    quick: no build, no test run. Merge markers in any text; .json parses; .py compiles; .js/.mjs/.cjs pass node --check."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return ""   # not text: nothing a quick check can say
    lines = text.splitlines()
    if any(ln.startswith("<<<<<<< ") for ln in lines) and any(ln.startswith(">>>>>>> ") for ln in lines):
        return "merge markers were left in it"
    suf = Path(name).suffix.lower()
    if suf == ".json":
        try:
            json.loads(text)
        except ValueError as e:
            return f"it is no longer valid JSON ({str(e)[:80]})"
    elif suf == ".py":
        try:
            compile(text, name, "exec")
        except (SyntaxError, ValueError) as e:
            return f"it no longer compiles ({str(e)[:80]})"
    elif suf in NODE_SUFFIXES and shutil.which("node"):
        with tempfile.NamedTemporaryFile(suffix=suf, delete=False) as t:
            t.write(data)
        try:
            out = subprocess.run(["node", "--check", t.name], capture_output=True, text=True, timeout=60)
            if out.returncode != 0:
                last = (out.stderr.strip().splitlines() or ["syntax error"])[-1]
                return f"it no longer parses ({last[:80]})"
        except (OSError, subprocess.TimeoutExpired):
            return ""
        finally:
            Path(t.name).unlink(missing_ok=True)
    return ""


def _rev(name: str) -> str:
    out = _try(launcher.root(), "rev-parse", "--verify", "--quiet", f"{name}^{{commit}}")
    return out.stdout.strip() if out.returncode == 0 else ""


def _is_in(a: str, b: str) -> bool:
    return bool(a and b) and _try(launcher.root(), "merge-base", "--is-ancestor", a, b).returncode == 0


def _step(item: dict[str, Any], sid: str) -> dict[str, Any]:
    st = next((s for s in item.get("steps") or [] if s.get("id") == sid), None)
    if st is None or not launcher.ID_RE.match(str(item.get("id") or "")) or not launcher.ID_RE.match(sid or ""):
        raise ValueError(f"{item.get('id')} has no step {sid}")
    return st


def _about(st: dict[str, Any]) -> dict[str, Any]:
    """A step as a join is told about it: what it was for, and the files it names."""
    return {"id": str(st.get("id") or ""), "title": str(st.get("title") or "").strip(),
            "text": str(st.get("text") or st.get("brief") or ""), "files": list(st.get("files") or []),
            "status": str(st.get("status") or "")}


# ── what a join is handed: the short Fable run, and the tests of just the joined files ──────────────────────────────

def _unfence(text: str) -> str:
    """The joined file out of a model's answer: a code fence around the whole answer is taken off."""
    ls = text.strip("\n").splitlines()
    if len(ls) >= 2 and ls[0].startswith("```") and ls[-1].strip() == "```":
        ls = ls[1:-1]
    return "\n".join(ls)


def fable_run(ask: dict[str, Any]) -> str | None:
    """The short run on Fable that joins one file two steps both changed: `ask["prompt"]` (both changes, what each
    was for) goes through the pipeline's own one-shot Fable session (splitter.ask: a login copy, the worker routing,
    no tools), its answer is the joined file. None = it could not. JOINER = a shell command instead (tests; `off` =
    no run). Where AXF_PIPELINE_SPLITTER is set (a test's stand-in for the splitter's model) and JOINER is not, no
    run is made: a split answer is never taken for a joined file."""
    cmd = os.environ.get(JOINER, "")
    text = ""
    if cmd == "off":
        return None
    if cmd:
        try:
            r = subprocess.run(["bash", "-c", cmd], input=ask["prompt"], capture_output=True, text=True, timeout=FABLE_S)
        except subprocess.TimeoutExpired:
            return None
        if r.returncode != 0:
            return None
        text = r.stdout
    else:
        from . import splitter
        if os.environ.get("AXF_PIPELINE_SPLITTER", ""):
            return None
        text, err = splitter.ask(ask["prompt"], launcher.root(), FABLE_S)
        if err:
            return None
    text = _unfence(text)
    if not text.strip():
        return None
    old = ask.get("ours") or ask.get("theirs") or ""
    return text.rstrip("\n") + "\n" if (not old or old.endswith("\n")) else text.rstrip("\n")


def _link_packages(files: list[str], wt: Path, bwt: Path) -> None:
    """Let the join's own worktree find the packages the build's worktree has (node_modules is never in git): a link
    beside every folder on the way to a joined file. The join's worktree is removed after the join, links and all."""
    seen: set[Path] = set()
    for f in files:
        for d in [Path(f).parent, *Path(f).parent.parents]:
            if d in seen:
                continue
            seen.add(d)
            have, want = bwt / d / "node_modules", wt / d / "node_modules"
            if have.exists() and not want.exists() and (wt / d).is_dir():
                try:
                    want.symlink_to(have.resolve(), target_is_directory=True)
                except OSError:
                    pass


def tests_run(files: list[str], wt: Path | str, before: list[Path] | None = None) -> dict[str, Any]:
    """The tests of just the files two steps both changed, on the joined tree: one minute at most, all told
    (step_checks.quick_check: the test file itself, or the one beside the file). → {"ok", "note"}. A .js / .mjs /
    .cjs file must still parse. No test file for them = nothing to run = ok. Tests that were already red before the
    join, in the step's own copy or in the build's worktree (`before`), are not the join's doing: the tests run once,
    at the end, on the finished build."""
    from . import step_checks
    wt, before = Path(wt), [b for b in before or [] if b.is_dir()]
    t0 = time.monotonic()
    for f in files:
        p = wt / f
        if p.is_file() and p.suffix.lower() in NODE_SUFFIXES:
            why = check(f, p.read_bytes())
            if why and all(not (b / f).is_file() or not check(f, (b / f).read_bytes()) for b in before):
                return {"ok": False, "note": f"{f}: {why}"}
    for b in before[-1:]:
        _link_packages(files, wt, b)
    step = {"quickCheck": {"files": list(files), "why": "the files two steps both changed"}}
    got = step_checks.quick_check(step, wt, TESTS_S)
    if not got["ran"] or got["ok"]:
        return {"ok": True, "note": got["out"][-300:]}
    for b in before:
        left = TESTS_S - (time.monotonic() - t0)
        if got["stopped"] or left < 5:
            break
        was = step_checks.quick_check(step, b, left)
        if was["ran"] and not was["ok"] and not was["stopped"]:
            return {"ok": True, "note": "the tests of these files were already red before the join; they run again once, at the end"}
    return {"ok": False, "note": got["out"][-300:]}


# ── one put-in at a time, and which are going ───────────────────────────────────────────────────────────────────────

def _run_dir() -> Path:
    """Where the put-ins' lock files are: beside the join's own lock, in the repository's git folder."""
    try:
        return join.lock_file(launcher.root(), "x").parent
    except (RuntimeError, OSError, subprocess.TimeoutExpired):
        return launcher.data_dir() / "worktrees" / ".pv1-join"


def _hold(bid: str, sid: str) -> int | None:
    """Take the lock that says a step is being put in: its open file (held until it is closed, or the process that
    has it ends), or None when a put-in of that step is going already."""
    f = _run_dir() / f"{bid}-step-{sid}.run"
    f.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(f), os.O_RDWR | os.O_CREAT, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        return None
    return fd


def putting(bid: str, sid: str) -> bool:
    """Whether a put-in of this step is going right now (in this process or another)."""
    fd = _hold(bid, sid)
    if fd is None:
        return True
    os.close(fd)
    return False


def wait_put_in(bid: str, sid: str, timeout: float = GRACE_S) -> bool:
    """Wait at most `timeout` seconds for a step's put-in to end. → True when none is going (any more)."""
    end = time.monotonic() + max(0.0, timeout)
    while putting(bid, sid):
        if time.monotonic() >= end:
            return False
        time.sleep(0.05)
    return True


@contextmanager
def _one_at_a_time(bid: str) -> Iterator[None]:
    """A build's put-ins, one after another: from the step's last commit to the refresh of the running copies."""
    f = _run_dir() / f"{bid}.together.lock"
    f.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(f), os.O_RDWR | os.O_CREAT, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


# ── how a put-in went (kept in git: a small blob under refs/pv1-join/<step>/) ───────────────────────────────────────

def _keep(sid: str, key: int | str, res: dict[str, Any]) -> None:
    root = launcher.root()
    out = subprocess.run(["git", "-C", str(root), "hash-object", "-w", "--stdin"], input=json.dumps(res), capture_output=True, text=True, timeout=60)
    if out.returncode == 0 and out.stdout.strip():
        _try(root, "update-ref", join_ref(sid, key), out.stdout.strip())


def results(sid: str) -> list[dict[str, Any]]:
    """How this step's put-ins went, oldest first: {ok, how: git | fable | failed, files, both, clashed, note, kept,
    base, commit, try (a failed join's number; trouble on the way is no try), at}."""
    out = []
    if not launcher.ID_RE.match(sid or ""):
        return out
    for r in _refs(f"refs/pv1-join/{sid}/"):
        got = _try(launcher.root(), "cat-file", "-p", r)
        try:
            d = json.loads(got.stdout) if got.returncode == 0 else None
        except ValueError:
            d = None
        if isinstance(d, dict):
            out.append({**d, "ref": r})
    return sorted(out, key=lambda d: float(d.get("at") or 0))


def clash_counts(item: dict[str, Any] | str) -> dict[str, int]:
    """The build's count of clashes per file ({path: count}; clashes.for_build)."""
    bid = str(item.get("id") if isinstance(item, dict) else item or "")
    try:
        return clash_log.for_build(bid)
    except (OSError, ValueError):
        return {}


def _count(bid: str, got: dict[str, Any], first: bool) -> list[str]:
    """Count a put-in's clashes: every file both sides changed, with how it was joined. A join that failed counts
    the files it could not join once per piece of work (`first`), however often it is tried again."""
    both, clashed = list(got.get("files") or []), list(got.get("clashed") or [])
    if got.get("ok"):
        hows = {f: "fable" if got.get("how") == "fable" and (f in clashed or not clashed) else "git" for f in sorted(set(both) | set(clashed))}
    else:
        hows = {f: "failed" for f in (clashed or both)} if first else {}
    done = []
    for f, how in hows.items():
        try:
            clash_log.record(bid, f, how)
            done.append(f)
        except (OSError, ValueError):
            pass   # a count that could not be written never fails a put-in
    return done


# ── the newest work in the running steps' copies ────────────────────────────────────────────────────────────────────

def refresh(item: dict[str, Any], sid: str) -> list[dict[str, Any]]:
    """After a step was put in: bring the build's branch into the copies of the running steps it touches (their file
    lists meet: join.who_to_refresh), without stopping them. The runner's `refresh_running` when runner.py has one,
    else join.bring_in on each copy. → [{step, ok, note, clashed}] (a copy that could not take it is left as it was
    and gets it at its end). The commits that come in are marked as seen, so they never count as that step's work."""
    bid = str(item["id"])
    done = _about(_step(item, sid))
    running = [_about(s) for s in item.get("steps") or []
               if s.get("id") != sid and s.get("status") == "running" and launcher.ID_RE.match(str(s.get("id") or "")) and step_dir(bid, str(s["id"])).is_dir()]
    # a step whose own put-in is going or waiting its turn has ended: it is joined there, with its tests, not here
    who = [w for w in join.who_to_refresh(done, running) if not putting(bid, w["id"])]
    tip = _rev(f"refs/heads/{build_branch(bid)}")
    if not who or not tip:
        return []
    _try(launcher.root(), "update-ref", seen_ref(bid), tip)
    meet = {w["id"]: _meet(step_dir(bid, w["id"]), tip) for w in who}
    out: list[dict[str, Any]] = []
    from . import runner
    theirs = getattr(runner, "refresh_running", None)
    if callable(theirs):
        try:
            got = theirs({**done, "build": bid})
            # only the copies the runner really answered for are its own (it knows the runs of its own process); the
            # others are brought up to date here
            rows = {str(g.get("id") or ""): g for g in got or [] if isinstance(g, dict)}
            out = [{"step": w["id"], "ok": _is_in(tip, _head(step_dir(bid, w["id"]))), "by": "runner", "note": str(rows[w["id"]].get("note") or "")[:300],
                    "clashed": list(rows[w["id"]].get("clashed") or [])} for w in who if w["id"] in rows]
        except Exception:  # noqa: BLE001 - the runner's refresh not taking this call is no reason to leave the copies behind
            out = []
    for w in [w for w in who if w["id"] not in {o["step"] for o in out}]:
        try:
            got = join.bring_in(step_dir(bid, w["id"]), build_branch(bid))
        except Exception as e:  # noqa: BLE001 - a copy that could not be refreshed gets the work at its end
            got = {"ok": False, "note": f"{type(e).__name__}: {str(e)[:200]}", "clashed": []}
        out.append({"step": w["id"], "ok": bool(got.get("ok")), "note": str(got.get("note") or ""), "clashed": list(got.get("clashed") or [])})
    for o in out:   # git joined the two steps' changes in the copy: that is a clash on those files too, joined by git
        if o["ok"]:
            o["counted"] = _count(bid, {"ok": True, "how": "git", "files": meet.get(o["step"]) or []}, True)
    return out


def _meet(swt: Path, tip: str) -> list[str]:
    """The files a running step's copy has changed itself (committed or not) that the build's branch brings too."""
    try:
        head = _head(swt)
        if _is_in(tip, head):
            return []
        mb = launcher._git(swt, "merge-base", head, tip)[0]
        own = set(launcher._git(swt, "diff", "--name-only", mb)) | set(launcher._git(swt, "ls-files", "--others", "--exclude-standard"))
        return sorted(f for f in set(launcher._git(swt, "diff", "--name-only", mb, tip)) & own if not notes.is_notes(f))
    except (RuntimeError, OSError, IndexError, subprocess.TimeoutExpired):
        return []


# ── putting a step in ───────────────────────────────────────────────────────────────────────────────────────────────

def _in_before(item: dict[str, Any], sid: str) -> list[dict[str, Any]]:
    """The steps that were put in before this one, oldest first (what a clash is told the other change was for)."""
    got = []
    for st in item.get("steps") or []:
        x = str(st.get("id") or "")
        if x == sid or not launcher.ID_RE.match(x) or not _refs(in_ref(x)):
            continue
        when = _try(launcher.root(), "log", "-1", "--format=%ct", in_ref(x)).stdout.strip()
        got.append((int(when) if when.isdigit() else 0, _about(st)))
    return [a for _, a in sorted(got, key=lambda t: t[0])]


def _wake() -> None:
    cmd = os.environ.get(WAKE, "")
    if cmd:
        try:
            subprocess.Popen(["bash", "-c", cmd], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        except OSError:
            pass


def put_in_now(item: dict[str, Any], sid: str, run_fable: Callable[[dict[str, Any]], Any] | None = None,
               run_tests: Callable[..., Any] | None = None) -> dict[str, Any]:
    """Put a finished step's work into the build's branch, here and now (what the background of `start_put_in`
    runs; it takes as long as the join takes). The step's work is committed on its branch, then join.put_in: git
    first, the tests of just the files both changed, a short Fable run when git cannot. Then every clash is counted
    on its file, the step's notes are carried over and the running steps it touches get the newest work.
    → {ok, how, files, both, clashed, note, kept, base, commit, try, refreshed, at}; it is also kept (`results`).
    A failed join changes nothing on the build's branch, and nothing is ever built again."""
    bid = str(item["id"])
    st = _step(item, sid)
    title = str(st.get("title") or sid).strip()[:100]
    bwt, swt = build_dir(bid), step_dir(bid, sid)
    asked = {"fable": 0, "tests": 0}
    fable = run_fable or fable_run

    def with_fable(ask: dict[str, Any]) -> Any:
        asked["fable"] += 1
        return fable(ask)

    def with_tests(files: list[str], wt: Path) -> Any:
        asked["tests"] += 1
        if run_tests is None:
            return tests_run(files, wt, [swt, bwt])
        return _call_tests(run_tests, files, wt)

    res: dict[str, Any] = {"ok": False, "how": "failed", "files": [], "both": [], "clashed": [], "note": "", "kept": "", "base": "", "commit": "", "try": 0, "refreshed": []}
    key: int | str = "trouble"
    try:
        with _one_at_a_time(bid):
            kept = checkpoint(swt, f"Step: {title}") if swt.is_dir() else _rev(f"refs/heads/{step_branch(bid, sid)}")
            if bwt.is_dir():
                checkpoint(bwt, "Work so far, before a step is put in")
            base = _rev(f"refs/heads/{build_branch(bid)}")
            res.update(kept=kept, base=base)
            fork = _try(launcher.root(), "merge-base", base, kept).stdout.strip() if base and kept else ""
            if fork and not _is_in(kept, base):
                res["files"] = sorted(launcher._git(launcher.root(), "diff", "--name-only", fork, kept))
            got = join.put_in(launcher.root(), build_branch(bid), step_branch(bid, sid), _about(st), _in_before(item, sid), with_fable, with_tests)
            res.update(ok=bool(got.get("ok")), how=str(got.get("how") or "failed"), both=list(got.get("files") or []),
                       clashed=list(got.get("clashed") or []), note=str(got.get("note") or ""), commit=str(got.get("commit") or ""))
            if res["ok"]:
                key = "in"
                if not _refs(in_ref(sid)) and res["commit"]:
                    _try(launcher.root(), "update-ref", in_ref(sid), res["commit"])
                _try(launcher.root(), "update-ref", "-d", kept_ref(sid))
                res["counted"] = _count(bid, got, True)
                carry_notes(bid, sid)
                res["refreshed"] = refresh(item, sid)
            elif res["clashed"] or asked["fable"] or asked["tests"]:
                # a join that was really tried and failed: one of the step's JOIN_MAX put-ins. Its work is kept.
                tries = [r for r in results(sid) if r.get("try") and r.get("kept") == kept]
                key = res["try"] = len(tries) + 1
                if kept:
                    _try(launcher.root(), "update-ref", kept_ref(sid), kept)
                res["counted"] = _count(bid, got, not tries)
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
        res["note"] = f"its work could not be put in yet ({type(e).__name__}: {str(e)[:240]}); nothing changed"
    res["at"] = time.time()
    try:
        _keep(sid, key, res)
    except (OSError, subprocess.TimeoutExpired):
        pass
    return res


def _call_tests(run_tests: Callable[..., Any], files: list[str], wt: Path) -> Any:
    """Call a handed-in run_tests as join.put_in would: with the joined tree when it takes two things."""
    import inspect
    try:
        ps = [p for p in inspect.signature(run_tests).parameters.values() if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD, p.VAR_POSITIONAL)]
        two = len(ps) >= 2 or any(p.kind == p.VAR_POSITIONAL for p in ps)
    except (TypeError, ValueError):
        two = False
    return run_tests(list(files), wt) if two else run_tests(list(files))


def start_put_in(build: dict[str, Any], step: dict[str, Any] | str, run_fable: Callable[[dict[str, Any]], Any] | None = None,
                 run_tests: Callable[..., Any] | None = None, on_done: Callable[[dict[str, Any]], Any] | None = None,
                 detach: bool | None = None) -> dict[str, Any]:
    """Start putting a finished step into the build's branch, in the background, and **return at once**:
    {started, how: process | thread, pid?, note} or {started: False, going: True} when that step's put-in is going
    already. Never inside the pass that starts steps: a process of its own that outlives the pass (the default), or a
    thread when the caller hands in its own `run_fable` / `run_tests` / `on_done` (a long-lived caller, a test).
    Put-ins of one build take their turn behind the join's lock. How it went: `results`, `putting`, `wait_put_in`,
    `parts_ready`; when it ends, WAKE is run (the driver starts the next step at once) and `on_done(result)` is called."""
    bid = str(build["id"])
    sid = str(step.get("id") if isinstance(step, dict) else step or "")
    _step(build, sid)
    fd = _hold(bid, sid)
    if fd is None:
        return {"started": False, "going": True, "note": "this step is being put in already"}
    small = {"id": bid, "steps": [_about(s) for s in build.get("steps") or []]}
    if detach is None:
        detach = run_fable is None and run_tests is None and on_done is None
    if detach:
        bwt = build_dir(bid)
        log = None
        try:
            log = open(bwt / f"pv1-join-{sid}.log", "ab") if bwt.is_dir() else None   # one of the launcher's own files: never in git
            proc = subprocess.Popen([sys.executable, "-c", CHILD, str(Path(__file__).resolve().parents[1]), "put-in", str(fd)], stdin=subprocess.PIPE,
                                    stdout=log or subprocess.DEVNULL, stderr=log or subprocess.DEVNULL, start_new_session=True, pass_fds=[fd])
            try:
                proc.stdin.write(json.dumps({"build": small, "step": sid}).encode())
                proc.stdin.close()
            except OSError:
                pass
        finally:
            os.close(fd)   # the process holds its own copy of the lock until it ends
            if log is not None:
                log.close()
        return {"started": True, "how": "process", "pid": proc.pid, "note": "the step is being put in, in a process of its own"}

    def work() -> None:
        try:
            res = put_in_now(small, sid, run_fable, run_tests)
        finally:
            os.close(fd)
        _wake()
        if on_done is not None:
            try:
                on_done(res)
            except Exception:  # noqa: BLE001 - the caller's own hook never undoes a put-in
                pass

    threading.Thread(target=work, name=f"pv1-put-in-{sid}", daemon=False).start()
    return {"started": True, "how": "thread", "note": "the step is being put in, in a thread of its own"}


def parts_ready(build: dict[str, Any]) -> dict[str, Any]:
    """Which finished parts can already be pushed for checks: {branch, head, steps: [ids whose work the build's branch
    holds], putting: [ids being put in now], left: [ids not in yet], all: every step is in, ready: there is something
    to push}. A put-in moves the build's branch in one go, so `head` is always whole steps: it can be pushed and
    checked while other steps still run."""
    bid = str(build["id"])
    head = _rev(f"refs/heads/{build_branch(bid)}")
    steps, going, left = [], [], []
    for st in build.get("steps") or []:
        sid = str(st.get("id") or "")
        if not launcher.ID_RE.match(sid):
            continue
        ref = _refs(in_ref(sid))
        own = step_dir(bid, sid).is_dir()
        if (ref and _is_in(_rev(ref[0]), head)) or (not own and st.get("status") in ("done", "skipped")):
            steps.append(sid)
        elif own and putting(bid, sid):
            going.append(sid)
        else:
            left.append(sid)
    return {"branch": build_branch(bid), "head": head, "steps": steps, "putting": going, "left": left,
            "all": bool(steps) and not going and not left, "ready": bool(head and steps)}


def _who(item: dict[str, Any], sid: str, files: list[str], fork: str = "") -> list[str]:
    """The steps already put in whose own work changed one of these files (the ones a clash is with). A step whose
    work this one was already made on top of (`fork` holds it) is not one of them."""
    out = []
    for st in item.get("steps") or []:
        x = str(st.get("id") or "")
        if x == sid or not launcher.ID_RE.match(x):
            continue
        ref = _refs(in_ref(x))
        if not ref or (fork and _try(launcher.root(), "merge-base", "--is-ancestor", ref[0], fork).returncode == 0):
            continue
        try:
            theirs = set(launcher._git(launcher.root(), "diff", "--name-only", f"{ref[0]}^1", ref[0]))
        except RuntimeError:
            continue
        if theirs & set(files):
            out.append(x)
    return out


def _where(item: dict[str, Any], sid: str) -> dict[str, Any]:
    """Where a finished step stands: {state: in | final | open, head, base, last (how its last put-in went), tries}."""
    bid = str(item["id"])
    swt = step_dir(bid, sid)
    base = _rev(f"refs/heads/{build_branch(bid)}")
    if swt.is_dir():
        head, dirty = _head(swt), bool(launcher._git(swt, "status", "--porcelain"))
    else:
        head, dirty = _rev(f"refs/heads/{step_branch(bid, sid)}"), False
    rs = results(sid)
    last = rs[-1] if rs else {}
    tries = [r for r in rs if r.get("try") and r.get("kept") == head]
    if not dirty and (_is_in(head, base) if head else bool(_refs(in_ref(sid)))):
        return {"state": "in", "head": head, "base": base, "last": next((r for r in reversed(rs) if r.get("ok")), {}), "tries": len(tries)}
    return {"state": "final" if not dirty and len(tries) >= JOIN_MAX else "open", "head": head, "base": base, "last": last, "tries": len(tries)}


def bring(item: dict[str, Any], sid: str, grace_s: float | None = None) -> dict[str, Any]:
    """What the pass calls for a side-by-side step whose run has ended well. It starts the step's put-in in the
    background (`start_put_in`) or reads how it went, and never waits for it longer than `grace_s` (GRACE_S: git alone
    is done by then).
    → {state: in, files, both: [files both changed], settled: [], head, how: git | fable, note} once the build's
      branch holds the step's work;
    | {state: clash, kind: conflict, files, why, with: [step ids], kept: <the step's commit>, base: <the build's
       head, untouched>, note} only when JOIN_MAX put-ins of this work have failed: the caller fails the step with the
       reason (`again` says so). The step is never run again.
    Raises RuntimeError while the put-in is going or is to be tried again (the pass lists the step as waiting and goes
    on with the others; nothing is held up, nothing is changed that the next pass can't read again)."""
    bid = str(item["id"])
    _step(item, sid)
    if putting(bid, sid):
        raise RuntimeError("it is being put together with the build's branch in the background; the other steps go on")
    w = _where(item, sid)
    if w["state"] == "open":
        start_put_in(item, sid)
        if not wait_put_in(bid, sid, GRACE_S if grace_s is None else grace_s):
            raise RuntimeError("it is being put together with the build's branch in the background; the other steps go on")
        w = _where(item, sid)
    last = w["last"]
    if w["state"] == "in":
        carry_notes(bid, sid)
        mine = last if last.get("kept") == w["head"] else {}
        return {"state": "in", "files": list(mine.get("files") or []), "both": [f for f in mine.get("both") or [] if not notes.is_notes(f)],
                "settled": [], "head": w["base"], "how": mine.get("how") or "git", "note": mine.get("note") or "", **({} if mine else {"already": True})}
    if w["state"] == "final":
        files = sorted(last.get("clashed") or last.get("both") or [])
        fork = _try(launcher.root(), "merge-base", w["base"], w["head"]).stdout.strip() if w["base"] and w["head"] else ""
        return {"state": "clash", "kind": "conflict", "files": files, "why": {f: str(last.get("note") or "it could not be joined") for f in files},
                "with": _who(item, sid, files, fork), "kept": w["head"], "base": w["base"], "note": str(last.get("note") or "")}
    said = str(last.get("note") or "no word on why")
    if last.get("try"):
        raise RuntimeError(f"put-in {w['tries']} of {JOIN_MAX} could not join it ({said[:200]}); it is tried again, the step is not built again")
    raise RuntimeError(said[:300])


def again(item: dict[str, Any], sid: str, c: dict[str, Any], since: str = "") -> dict[str, Any]:
    """There is no running a step again after a clash any more (Dec 31 2026): a clash is joined by git or by a short
    Fable run, and a step whose work could not be joined in JOIN_MAX put-ins is failed with the reason, its work
    kept (refs/pv1-kept/<step id>) and the build's branch untouched. Kept for the pass that calls it after `bring`
    answered `clash`: it always raises RuntimeError with `.limit = True`, which is how that caller fails the step."""
    e = RuntimeError(f"its work could not be put together with the other steps' work in {JOIN_MAX} put-ins"
                     + (f" ({str(c.get('note'))[:200]})" if c.get("note") else "") + "; the step was not built again from the start")
    e.limit = True   # type: ignore[attr-defined]
    raise e


def _num(item: dict[str, Any], sid: str) -> str:
    for n, s in enumerate(item.get("steps") or [], 1):
        if s.get("id") == sid:
            return f"step {n} ({str(s.get('title') or sid).strip()[:60]})"
    return f"step {sid}"


def _mins(seconds: float) -> str:
    m = max(0, int(round(seconds / 60)))
    return "under a minute" if m < 1 else f"{m} min"


def in_note(item: dict[str, Any], sid: str, n: int, took_s: float) -> str:
    """The log line when a step that ran again after a clash is in (a build from before Dec 31 2026)."""
    return (f"{_num(item, sid)[:1].upper() + _num(item, sid)[1:]} ran again after the clash and is in now: "
            f"the re-run took {_mins(took_s)} ({n} re-run{'' if n == 1 else 's'} after a clash in all, none counted as a try).")


def took_s(bid: str, sid: str, end: dict[str, Any] | None, now: float | None = None) -> float:
    """How long the step's current run (its first try's brief to the end line) took, in seconds."""
    try:
        start = brief_path(bid, sid).stat().st_mtime
    except OSError:
        return 0.0
    at = launcher._at((end or {}).get("at")) if hasattr(launcher, "_at") else 0.0
    return max(0.0, (at or (time.time() if now is None else now)) - start)


def beyond(step: dict[str, Any], files: list[str]) -> list[str]:
    """The files a step changed beyond the splitter's forecast (its list is the splitter's; a plan's own list is a
    fence, never a forecast). Status and notes files are no step's files."""
    listed = list(step.get("files") or [])
    if step.get("filesFrom") != "splitter" or not listed:
        return []
    return [f for f in files if not notes.is_notes(f) and not launcher._within(f, listed)]


def main(argv: list[str]) -> int:
    """`put-in <lock fd>`: the process `start_put_in` starts (CHILD). The build and the step come on stdin; the
    lock it was handed is held until this process ends."""
    if argv[:1] != ["put-in"]:
        print("usage: put-in <lock fd>   (started by start_put_in; the build and step come on stdin)")
        return 2
    job = json.loads(sys.stdin.read())
    os.environ.pop("AXF_PIPELINE_PASS_ENDS", None)   # this process outlives the pass: its Fable run is not cut to the pass's end
    res = put_in_now(job["build"], str(job["step"]))
    print(f"{time.strftime('%Y-%m-%dT%H:%M:%S')} put-in of {job['step']}: {res['how']}: {res['note']}", flush=True)
    _wake()
    return 0 if res["ok"] else 1

