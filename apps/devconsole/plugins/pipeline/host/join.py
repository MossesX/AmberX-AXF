"""Joining two steps' changes: git first, a short Fable run when git cannot (Dec 31 2026).

Steps that change different parts of the same file start at the same time, each in a copy (worktree) of its own, for
every build. This is the piece that puts them together by themselves as each one ends:

- `put_in` merges a step's branch into the build's branch, **in a worktree of its own** (never in the build's or a
  step's folder).
  - Git joins it alone: `run_tests(files)` is called with just the files both sides changed, and it goes on.
  - Git cannot (or the tests of the joined files fail): `run_fable(ask)` is called once per file that clashed, with
    both changes (the two diffs against the common base) and what each was for (this step's title and text, and
    those of the step that was put in before it); its answer is taken as the joined file. Then `run_tests` on those
    files. **The step is never built again from the start.**
  - When the join fails too, `ok` is false and nothing on the build's branch has changed.
- **One at a time**: `put_in` calls for the same build wait in a queue behind a file lock (it holds over processes
  and threads), so three steps ending in the same minute are put in one after another and none is lost.
- `bring_in` brings the build's branch into a running step's copy without stopping it, with the step's uncommitted
  work kept safe. When it cannot be done cleanly the copy is left exactly as it was and the answer says so, so it is
  tried again at the step's end (by `put_in`).
- `touches` / `who_to_refresh`: which running steps a finished step touches (their file lists meet), so they get the
  newest work.

Nothing here starts a model or a test by itself: `run_fable` and `run_tests` are handed in by the caller
(together.py / runner.py). No data file: git is the record (`refs/pv1-in/<step id>` = the join commit of a step that
was put in; the lock is an empty file in the repository's own git folder).

What the callers hand in and get:

    run_tests(files)            or run_tests(files, worktree)     -> True / False / {"ok": bool, "note": str}
    run_fable(ask) -> the joined file's whole text (or {"text": …}); None / "" = it could not
        ask = {"file", "base", "ours", "theirs", "ours_diff", "theirs_diff", "markers", "why",
               "step": {"id", "title", "text"}, "before": [{"id", "title", "text"}, …], "prompt"}
        ours = the build's branch (what was put in before), theirs = this step; `prompt` is the same as plain words,
        ready to be sent to a short run.
"""
from __future__ import annotations

import fcntl
import fnmatch
import inspect
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator

from . import notes

LOCK_WAIT_S = 900        # how long a put_in waits for its turn before it gives up (nothing changed)
LOCK_POLL_S = 0.05
GIT_TIMEOUT_S = 180
WHO = ("-c", "user.name=AXF pipeline", "-c", "user.email=pipeline@devconsole.invalid")   # only when git has no name set
SHA_RE = re.compile(r"^[0-9a-f]{40,64}$")
STEP_LINE = "Pv1-Step:"   # the line a join commit carries, so a later clash knows which step a change came from
TEXT_MAX = 4000           # a step's text in a prompt, at most


# ── git ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _run(wt: Path | str, *args: str, text: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(wt), *args], capture_output=True, text=text, timeout=GIT_TIMEOUT_S)


def _git(wt: Path | str, *args: str) -> str:
    out = _run(wt, *args)
    if out.returncode != 0:
        raise RuntimeError(f"git {' '.join(args[:2])} failed: {(out.stderr or out.stdout).strip()[:300]}")
    return out.stdout.strip()


def _lines(wt: Path | str, *args: str) -> list[str]:
    return [x for x in _git(wt, *args).splitlines() if x.strip()]


def _who(wt: Path | str) -> tuple[str, ...]:
    """Flags that give a commit a name when the repository and the environment have none."""
    if os.environ.get("GIT_COMMITTER_NAME") and os.environ.get("GIT_COMMITTER_EMAIL"):
        return ()
    if _run(wt, "config", "user.name").stdout.strip() and _run(wt, "config", "user.email").stdout.strip():
        return ()
    return WHO


def _rev(wt: Path | str, name: str) -> str:
    out = _run(wt, "rev-parse", "--verify", "--quiet", f"{name}^{{commit}}")
    return out.stdout.strip() if out.returncode == 0 else ""


def _branch_rev(wt: Path | str, name: str) -> str:
    """A branch's commit: the local branch first (a name alone could also be a tag), else whatever the name means."""
    short = name[len("refs/heads/"):] if name.startswith("refs/heads/") else name
    return _rev(wt, f"refs/heads/{short}") or _rev(wt, name)


def _is_ancestor(wt: Path | str, a: str, b: str) -> bool:
    return _run(wt, "merge-base", "--is-ancestor", a, b).returncode == 0


def _show(wt: Path | str, rev: str, f: str) -> str | None:
    """A file's text at a commit; None when it is not there (or is not text)."""
    out = _run(wt, "show", f"{rev}:{f}", text=False)
    if out.returncode != 0:
        return None
    try:
        return out.stdout.decode("utf-8")
    except UnicodeDecodeError:
        return None


def _common_dir(repo: Path | str) -> Path:
    p = Path(_git(repo, "rev-parse", "--git-common-dir"))
    return p if p.is_absolute() else (Path(repo) / p).resolve()


def _holder(repo: Path | str, branch: str) -> Path | None:
    """The worktree that has a branch checked out, if any (a branch can be checked out in one place only)."""
    want = branch if branch.startswith("refs/heads/") else f"refs/heads/{branch}"
    cur: Path | None = None
    for ln in _git(repo, "worktree", "list", "--porcelain").splitlines():
        if ln.startswith("worktree "):
            cur = Path(ln[len("worktree "):])
        elif ln.startswith("branch ") and ln[len("branch "):] == want and cur is not None and cur.is_dir():
            return cur
    return None


# ── quick look at a joined file ─────────────────────────────────────────────────────────────────────────────────────

def _markers(text: str) -> bool:
    ls = text.splitlines()
    return any(x.startswith("<<<<<<< ") for x in ls) and any(x.startswith(">>>>>>> ") for x in ls)


def _wrong(name: str, text: str) -> str:
    """'' when a joined file passes the quick look for its kind, else what is wrong in a few words: merge markers in
    any text, a .json that no longer parses, a .py that no longer compiles. The real tests are `run_tests`."""
    if _markers(text):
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
    return ""


def _fine_before(wt: Path, f: str, *revs: str) -> bool:
    """Whether every side's own version of a file passed the quick look (a file already broken on its own side is
    not the join's fault)."""
    for r in revs:
        t = _show(wt, r, f)
        if t is not None and _wrong(f, t):
            return False
    return True


# ── who touches whom ────────────────────────────────────────────────────────────────────────────────────────────────

def _files(step: Any) -> list[str]:
    raw = step.get("files") if isinstance(step, dict) else step
    out = []
    for x in raw or []:
        p = str(x or "").strip().replace("\\", "/")
        while p.startswith("./"):
            p = p[2:]
        if p:
            out.append(p)
    return out


def _meet(a: str, b: str) -> bool:
    """Two entries of file lists meet: the same path, a folder and something in it, or a pattern that matches."""
    if a == b:
        return True
    for x, y in ((a, b), (b, a)):
        if any(c in x for c in "*?["):
            if fnmatch.fnmatch(y, x) or fnmatch.fnmatch(y.rstrip("/"), x.rstrip("/")):
                return True
        elif y.startswith(x.rstrip("/") + "/"):
            return True
    return a.rstrip("/") == b.rstrip("/")


def touches(step_a: Any, step_b: Any) -> bool:
    """True when two steps' file lists meet (the same file, a folder and a file in it, or a pattern that matches).
    A step is a dict with `files` (or the list itself). A step with no list may change anything, so it touches every
    other step; a step never touches itself."""
    if isinstance(step_a, dict) and isinstance(step_b, dict) and step_a.get("id") and step_a.get("id") == step_b.get("id"):
        return False
    fa, fb = _files(step_a), _files(step_b)
    if not fa or not fb:
        return True
    return any(_meet(x, y) for x in fa for y in fb)


def who_to_refresh(done_step: Any, running_steps: Any) -> list[Any]:
    """The running steps a finished step touches: the ones to bring the build's branch into (`bring_in`), in the
    order given."""
    return [s for s in running_steps or [] if touches(done_step, s)]


# ── one at a time ───────────────────────────────────────────────────────────────────────────────────────────────────

def lock_file(repo: Path | str, build_branch: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", build_branch).strip("_") or "build"
    return _common_dir(repo) / "pv1-join" / f"{safe}.lock"


@contextmanager
def _turn(repo: Path | str, build_branch: str, wait_s: float) -> Iterator[bool]:
    """A build's put_in queue: holds the build's lock file for the caller (True), or says it could not get its turn
    in time (False). A lock on a file of its own, so it holds over processes and over threads of one process, and a
    process that dies lets go of it by itself."""
    f = lock_file(repo, build_branch)
    f.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(f), os.O_RDWR | os.O_CREAT, 0o644)
    got = False
    try:
        end = time.monotonic() + max(0.0, wait_s)
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                got = True
                break
            except OSError:
                if time.monotonic() >= end:
                    break
                time.sleep(LOCK_POLL_S)
        yield got
    finally:
        if got:
            fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)


# ── what a clash is handed to Fable with ────────────────────────────────────────────────────────────────────────────

def _about(step: Any) -> dict[str, str]:
    s = step if isinstance(step, dict) else {}
    return {"id": str(s.get("id") or ""), "title": str(s.get("title") or ""), "text": str(s.get("text") or "")}


def _before(wt: Path, base: str, ours: str, f: str, others: list[Any]) -> list[dict[str, str]]:
    """The steps put in before this one that changed a file: read from the join commits on the build's branch (their
    `Pv1-Step:` line), else the steps whose file list names it, else the last one put in."""
    by_id = {str(o.get("id")): o for o in others if isinstance(o, dict) and o.get("id")}
    ids: list[str] = []
    try:
        log = _git(wt, "log", "--format=%B%x00", f"{base}..{ours}", "--", f)
    except RuntimeError:
        log = ""
    for body in log.split("\x00"):
        for ln in body.splitlines():
            if ln.startswith(STEP_LINE):
                sid = ln[len(STEP_LINE):].strip()
                if sid in by_id and sid not in ids:
                    ids.append(sid)
    found = [by_id[i] for i in reversed(ids)]   # oldest first
    if not found:
        found = [o for o in others if isinstance(o, dict) and any(_meet(f, x) for x in _files(o))]
    if not found and others:
        found = [o for o in others[-1:] if isinstance(o, dict)]
    return [_about(o) for o in found]


def _cut(text: str, cap: int = TEXT_MAX) -> str:
    text = text.strip()
    return text if len(text) <= cap else text[:cap].rstrip() + "\n[…]"


def prompt_for(ask: dict[str, Any]) -> str:
    """The clash in plain words for a short run: both changes, what each was for, and what to answer."""
    step, before = ask["step"], ask["before"]
    out = [
        f"Two steps of one build changed the same part of `{ask['file']}`, and git could not put the two changes together."
        if not ask.get("why") else
        f"Two steps of one build changed `{ask['file']}`. Git put the two changes together, but the result is not right: {ask['why']}.",
        "Join them: write the one file that holds what both steps did. Nothing either step added may be lost; where "
        "both changed the same line, write the line that does what both were for.",
        "Answer with the whole joined file and nothing else: no explanation, no code fence, no merge markers.",
        "",
        "## The change that was put in first",
    ]
    for b in before or [{"id": "", "title": "(an earlier step of this build)", "text": ""}]:
        out += [f"What it was for: {b['title']}".rstrip(), _cut(b["text"])]
    out += ["", "```diff", ask["ours_diff"].rstrip(), "```", "", "## The change that is being put in now",
            f"What it was for: {step['title']}".rstrip(), _cut(step["text"]), "", "```diff", ask["theirs_diff"].rstrip(), "```", "",
            "## The file before either change", "", "```", (ask["base"] or "").rstrip(), "```"]
    if ask.get("markers"):
        out += ["", "## The file as git left it" + (" (the parts it could not join are marked)" if _markers(ask["markers"]) else ""),
                "", "```", ask["markers"].rstrip(), "```"]
    return "\n".join(x for x in out if x is not None) + "\n"


def _ask(wt: Path, f: str, base: str, ours: str, theirs: str, step: Any, others: list[Any], why: str = "") -> dict[str, Any]:
    p = wt / f
    try:
        left = p.read_text() if p.is_file() else ""
    except (UnicodeDecodeError, OSError):
        left = ""
    ask: dict[str, Any] = {
        "file": f,
        "base": _show(wt, base, f) or "",
        "ours": _show(wt, ours, f) or "",
        "theirs": _show(wt, theirs, f) or "",
        "ours_diff": _run(wt, "diff", base, ours, "--", f).stdout,
        "theirs_diff": _run(wt, "diff", base, theirs, "--", f).stdout,
        "markers": left,
        "why": why,
        "step": _about(step),
        "before": _before(wt, base, ours, f, others),
    }
    ask["prompt"] = prompt_for(ask)
    return ask


def _answer(got: Any) -> str | None:
    """The joined text out of what run_fable gave back: the text itself, or {"text": …}; None when it could not."""
    if isinstance(got, dict):
        if got.get("ok") is False:
            return None
        got = got.get("text")
    if not isinstance(got, str) or not got.strip():
        return None
    return got


def _tests(run_tests: Callable[..., Any] | None, files: list[str], wt: Path) -> tuple[bool, str]:
    """Run the caller's tests of just these files, on the joined tree. → (passed, what it said)."""
    if run_tests is None or not files:
        return True, ""
    try:
        try:
            params = [p for p in inspect.signature(run_tests).parameters.values()
                      if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD, p.VAR_POSITIONAL)]
            two = len(params) >= 2 or any(p.kind == p.VAR_POSITIONAL for p in params)
        except (TypeError, ValueError):
            two = False
        got = run_tests(list(files), wt) if two else run_tests(list(files))
    except Exception as e:  # noqa: BLE001 - a test runner that breaks is a failed test, never a lost join
        return False, f"the tests could not be run ({type(e).__name__}: {str(e)[:160]})"
    if isinstance(got, dict):
        return bool(got.get("ok")), str(got.get("note") or "")
    return (got is None or bool(got)), ""


# ── status and notes files never clash ──────────────────────────────────────────────────────────────────────────────

def _settle_notes(wt: Path, files: list[str], base: str, ours: str, theirs: str) -> list[str]:
    """Settle a conflict in a status or notes file (never a clash): both sides' lines are kept; a generated file, or
    one git can't union, keeps the build's side (the pipeline makes it again). → the files settled."""
    done = []
    for f in files:
        if not notes.is_notes(f):
            continue
        ok = False
        if f not in notes.GENERATED:
            parts = [_run(wt, "show", f"{r}:{f}", text=False) for r in (ours, base, theirs)]
            if all(p.returncode == 0 for p in parts):
                with tempfile.TemporaryDirectory() as td:
                    ps = []
                    for i, p in enumerate(parts):
                        q = Path(td) / str(i)
                        q.write_bytes(p.stdout)
                        ps.append(str(q))
                    out = subprocess.run(["git", "merge-file", "--union", "-p", *ps], capture_output=True, timeout=60)
                    if out.returncode == 0:
                        (wt / f).write_bytes(out.stdout)
                        ok = True
        if not ok and _run(wt, "checkout", "--ours", "--", f).returncode != 0:
            _run(wt, "rm", "-q", "--", f)   # the build's side has no such file
            done.append(f)
            continue
        _git(wt, "add", "--", f)
        done.append(f)
    return done


# ── putting a step in ───────────────────────────────────────────────────────────────────────────────────────────────

def _result(ok: bool, how: str, files: list[str], clashed: list[str], note: str, **more: Any) -> dict[str, Any]:
    return {"ok": ok, "how": how, "files": files, "clashed": clashed, "note": note, **more}


def _move(repo: Path, build_branch: str, old: str, new: str) -> str:
    """Move the build's branch from `old` to the join commit. Where the branch is checked out (the build's own
    worktree) it is fast-forwarded there, so that folder's files follow; else the ref is moved, and only if it still
    is where the join started. → '' or why it could not."""
    short = build_branch[len("refs/heads/"):] if build_branch.startswith("refs/heads/") else build_branch
    holder = _holder(repo, short)
    if holder is not None:
        out = _run(holder, "merge", "--ff-only", "--quiet", new)
        if out.returncode != 0:
            # git may have moved the folder's index and files before it found it could not move the branch (a ref
            # another git holds): put the folder back on its own commit, keeping any change of its own, so a join that
            # failed leaves the build's folder exactly as it was
            if _run(holder, "rev-parse", "HEAD").stdout.strip() == old:
                _run(holder, "read-tree", "-m", "-u", new, old)
            return f"the build's folder could not take it ({(out.stderr or out.stdout).strip().splitlines()[-1][:200] if (out.stderr or out.stdout).strip() else 'git merge --ff-only failed'})"
        return ""
    out = _run(repo, "update-ref", f"refs/heads/{short}", new, old)
    if out.returncode != 0:
        return f"the build's branch moved while the step was being put in ({out.stderr.strip()[:200]})"
    return ""


def put_in(repo: Path | str, build_branch: str, step_branch: str, step: dict[str, Any], others: list[dict[str, Any]] | None,
           run_fable: Callable[[dict[str, Any]], Any] | None = None, run_tests: Callable[..., Any] | None = None,
           wait_s: float = LOCK_WAIT_S) -> dict[str, Any]:
    """Put a step's branch into the build's branch. → {"ok", "how": "git" | "fable" | "failed", "files": [paths both
    changed], "clashed": [paths git could not join], "note", "commit"}.

    `step` = this step ({id, title, text, files}); `others` = the steps that were put in before it, oldest first.
    The merge is made in a worktree of its own, under the build's lock, so calls for one build are taken one after
    another. Git joins it alone → `run_tests` on just the files both sides changed. Git cannot, or those tests fail →
    `run_fable` per clashed file (both diffs against the common base, what each step was for), its answer is the
    joined file, then `run_tests` on those files. The step is never built again from the start; when the join fails
    too, `ok` is false and the build's branch is exactly where it was."""
    repo = Path(repo)
    others = [o for o in (others or []) if isinstance(o, dict)]
    sid = str((step or {}).get("id") or "")
    with _turn(repo, build_branch, wait_s) as mine:
        if not mine:
            return _result(False, "failed", [], [], f"another step of this build was still being put in after {int(wait_s)} s; nothing changed")
        ours, theirs = _branch_rev(repo, build_branch), _branch_rev(repo, step_branch)
        if not ours or not theirs:
            missing = build_branch if not ours else step_branch
            return _result(False, "failed", [], [], f"there is no branch {missing}; nothing changed")
        if _is_ancestor(repo, theirs, ours):
            return _result(True, "git", [], [], "the build's branch already holds this step's work", commit=ours)
        base = _run(repo, "merge-base", ours, theirs).stdout.strip()
        if not base:
            return _result(False, "failed", [], [], "the step's branch and the build's branch share no history; nothing changed")
        mine_files = set(_lines(repo, "diff", "--name-only", base, theirs))
        both = sorted(f for f in _lines(repo, "diff", "--name-only", base, ours) if f in mine_files and not notes.is_notes(f))

        tmp = Path(tempfile.mkdtemp(prefix="pv1-join-"))
        wt = tmp / "wt"
        try:
            _git(repo, "worktree", "add", "--quiet", "--detach", str(wt), ours)
            return _join(repo, wt, build_branch, step_branch, step or {}, sid, others, base, ours, theirs, both, run_fable, run_tests)
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
            return _result(False, "failed", both, [], f"the join could not be made ({str(e)[:240]}); nothing changed")
        finally:
            _run(repo, "worktree", "remove", "--force", str(wt))
            shutil.rmtree(tmp, ignore_errors=True)
            _run(repo, "worktree", "prune")


def _join(repo: Path, wt: Path, build_branch: str, step_branch: str, step: dict[str, Any], sid: str, others: list[dict[str, Any]],
          base: str, ours: str, theirs: str, both: list[str],
          run_fable: Callable[[dict[str, Any]], Any] | None, run_tests: Callable[..., Any] | None) -> dict[str, Any]:
    who = _who(wt)
    title = str(step.get("title") or "").strip()
    message = f"Put in step {sid or step_branch}" + (f": {title}" if title else "") + (f"\n\n{STEP_LINE} {sid}" if sid else "")
    merge = _run(wt, *who, "merge", "--no-ff", "--no-commit", theirs)
    clashed = sorted(set(_lines(wt, "diff", "--name-only", "--diff-filter=U")))
    if merge.returncode != 0 and not clashed:
        return _result(False, "failed", both, [], f"git could not start the merge ({(merge.stderr or merge.stdout).strip()[:200]}); nothing changed")
    if clashed:
        settled = _settle_notes(wt, clashed, base, ours, theirs)
        clashed = [f for f in clashed if f not in settled]

    how, why = "git", {}
    if not clashed:
        # git joined it alone: a quick look at what both changed, then the tests of just those files
        for f in both:
            p = wt / f
            if p.is_file():
                try:
                    bad = _wrong(f, p.read_text())
                except (UnicodeDecodeError, OSError):
                    bad = ""
                if bad and _fine_before(wt, f, ours, theirs):
                    why[f] = bad
        if not why:
            passed, said = _tests(run_tests, both, wt)
            if not passed:
                why = {f: "the tests of the joined files fail" + (f" ({said[:200]})" if said else "") for f in both}
        if not why:
            _git(wt, *who, "commit", "--quiet", "--no-verify", "--allow-empty", "-m", message)
            return _land(repo, wt, build_branch, sid, ours, "git", both, [],
                         f"git put it together by itself ({len(both)} file{'' if len(both) == 1 else 's'} both changed)" if both
                         else "git put it together by itself (no file both changed)")

    # git cannot (or what it made is not right): a short run on Fable joins each file, with both changes and what each was for
    todo = clashed or sorted(why)
    if run_fable is None:
        return _result(False, "failed", both, clashed, f"git could not join {_list(todo)} and no Fable run was given; nothing changed")
    for f in todo:
        ask = _ask(wt, f, base, ours, theirs, step, others, why.get(f, ""))
        try:
            joined = _answer(run_fable(ask))
        except Exception as e:  # noqa: BLE001 - a run that breaks is a failed join, never a half one
            return _result(False, "failed", both, clashed, f"the Fable run for {f} broke ({type(e).__name__}: {str(e)[:160]}); nothing changed")
        if joined is None:
            return _result(False, "failed", both, clashed, f"the Fable run gave no joined text for {f}; nothing changed")
        bad = _wrong(f, joined)
        if bad and _fine_before(wt, f, ours, theirs):
            return _result(False, "failed", both, clashed, f"the Fable run's joined {f} is not right: {bad}; nothing changed")
        p = wt / f
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(joined)
        _git(wt, "add", "--", f)
    how = "fable"
    test_files = sorted(set(todo) | set(both))
    passed, said = _tests(run_tests, test_files, wt)
    if not passed:
        return _result(False, "failed", both, clashed,
                       f"joined by a Fable run, but the tests of {_list(test_files)} fail" + (f" ({said[:200]})" if said else "") + "; nothing changed")
    _git(wt, *who, "commit", "--quiet", "--no-verify", "--allow-empty", "-m", message)
    return _land(repo, wt, build_branch, sid, ours, how, both, clashed,
                 f"git could not join {_list(todo)}; a short Fable run joined {'it' if len(todo) == 1 else 'them'} from both changes"
                 if clashed else f"git's own join of {_list(todo)} was not right; a short Fable run joined {'it' if len(todo) == 1 else 'them'}")


def _land(repo: Path, wt: Path, build_branch: str, sid: str, ours: str, how: str, both: list[str], clashed: list[str], note: str) -> dict[str, Any]:
    new = _git(wt, "rev-parse", "HEAD")
    bad = _move(repo, build_branch, ours, new)
    if bad:
        return _result(False, "failed", both, clashed, f"{bad}; nothing changed")
    if sid and re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$", sid):
        _run(repo, "update-ref", f"refs/pv1-in/{sid}", new)
    return _result(True, how, both, clashed, note, commit=new)


def _list(xs: list[str], cap: int = 5) -> str:
    return ", ".join(xs[:cap]) + (f" and {len(xs) - cap} more" if len(xs) > cap else "")


# ── the newest work in a running step's copy ────────────────────────────────────────────────────────────────────────

def _busy(wt: Path) -> str:
    """What git is in the middle of in a worktree ('' = nothing): a merge, rebase, cherry-pick or revert of the
    step's own must not be cut across."""
    gd = Path(_git(wt, "rev-parse", "--absolute-git-dir"))
    for name, what in (("MERGE_HEAD", "a merge"), ("rebase-merge", "a rebase"), ("rebase-apply", "a rebase"),
                       ("CHERRY_PICK_HEAD", "a cherry-pick"), ("REVERT_HEAD", "a revert")):
        if (gd / name).exists():
            return what
    return ""


def bring_in(worktree: Path | str, build_branch: str) -> dict[str, Any]:
    """Bring the build's branch into a running step's copy without stopping it. → {"ok", "clashed": [...], "note",
    "changed": [files the copy got]}.

    The step's uncommitted work is kept safe. Where it does not meet what comes in, git merges around it and it is
    never touched. Where it does, it is set aside as a stash commit of its own (never on the shared stash list), the
    branch is merged, and it is put back. When it cannot be done cleanly (the step's committed work clashes with the
    branch, its uncommitted work cannot be put back on top, a file it has not added yet would be written over, or it
    is in the middle of a merge of its own) the copy is left exactly as it was and `ok` is false with the files in
    `clashed`, so it is tried again at the step's end (`put_in`)."""
    wt = Path(worktree)

    def no(clashed: list[str], note: str) -> dict[str, Any]:
        return {"ok": False, "clashed": sorted(clashed), "changed": [], "note": note + "; the copy is as it was, it is tried again at the step's end"}

    try:
        tip = _branch_rev(wt, build_branch)
        if not tip:
            return no([], f"there is no branch {build_branch}")
        head = _git(wt, "rev-parse", "HEAD")
        if _is_ancestor(wt, tip, head):
            return {"ok": True, "clashed": [], "changed": [], "note": "the copy already holds the newest work"}
        doing = _busy(wt)
        if doing:
            return no([], f"the step is in the middle of {doing}")
        who = _who(wt)

        # what the merge would do, worked out without touching the copy
        tree = _run(wt, *who, "merge-tree", "--write-tree", "--name-only", "--no-messages", head, tip)
        out = tree.stdout.splitlines()
        if tree.returncode == 1:
            return no([x for x in out[1:] if x.strip()], "the step's own committed work clashes with the build's branch")
        if tree.returncode != 0 or not out:
            return no([], f"git could not work out the merge ({tree.stderr.strip()[:160]})")
        incoming = set(_lines(wt, "diff", "--name-only", head, out[0]))
        dirty = set(_lines(wt, "diff", "--name-only", "HEAD"))
        staged = set(_lines(wt, "diff", "--name-only", "--cached", "HEAD"))
        untracked = set(_lines(wt, "ls-files", "--others", "--exclude-standard"))
        over = sorted(incoming & untracked)
        if over:
            return no(over, f"the build's branch brings {_list(over)}, which the step has made but not added yet")
        changed = sorted(incoming)
        message = f"Bring {build_branch} into the step's copy"

        if not (incoming & dirty) and not staged:
            # the step's uncommitted work is nowhere near what comes in: git merges around it, untouched
            m = _run(wt, *who, "merge", "--quiet", "--no-edit", "-m", message, tip)
            if m.returncode == 0:
                return {"ok": True, "clashed": [], "changed": changed, "note": f"the copy got the newest work ({len(changed)} file{'' if len(changed) == 1 else 's'}); the step's uncommitted work was not touched"}
            if _busy(wt):
                _run(wt, "merge", "--abort")
            if _git(wt, "rev-parse", "HEAD") != head:
                _run(wt, "reset", "--quiet", "--merge", head)
            return no(sorted(incoming & dirty), f"git would not merge ({(m.stderr or m.stdout).strip()[:160]})")

        # the uncommitted work meets what comes in: set it aside, merge, put it back; undo all of it when that fails
        snap = _git(wt, *who, "stash", "create", "pv1 bring_in")
        if not snap:
            return no(sorted(incoming & dirty), "the step's uncommitted work could not be set aside")
        _git(wt, "reset", "--quiet", "--hard", head)

        def undo() -> None:
            if _busy(wt):
                _run(wt, "merge", "--abort")
            _run(wt, "reset", "--quiet", "--hard", head)
            if _run(wt, "stash", "apply", "--quiet", "--index", snap).returncode != 0:
                _run(wt, "reset", "--quiet", "--hard", head)
                _git(wt, "stash", "apply", "--quiet", snap)

        m = _run(wt, *who, "merge", "--quiet", "--no-edit", "-m", message, tip)
        if m.returncode != 0:
            undo()
            return no(sorted(incoming & dirty), f"git would not merge ({(m.stderr or m.stdout).strip()[:160]})")
        back = _run(wt, "stash", "apply", "--quiet", "--index", snap)
        if back.returncode != 0:
            _run(wt, "reset", "--quiet", "--hard")
            back = _run(wt, "stash", "apply", "--quiet", snap)
        if back.returncode != 0:
            unmerged = set(_run(wt, "diff", "--name-only", "--diff-filter=U").stdout.split("\n")) - {""}
            undo()
            return no(sorted(unmerged or incoming & (dirty | staged)), "the step's uncommitted work changes the same lines the build's branch does")
        return {"ok": True, "clashed": [], "changed": changed,
                "note": f"the copy got the newest work ({len(changed)} file{'' if len(changed) == 1 else 's'}); the step's uncommitted work was set aside and put back"}
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        return no([], f"the build's branch could not be brought in ({str(e)[:200]})")
