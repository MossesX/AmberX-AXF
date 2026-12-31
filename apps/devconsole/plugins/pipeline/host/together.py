"""Bringing side-by-side steps together: two steps that changed the same file are caught, and nothing is lost.

The splitter's file list is a forecast. Steps that share no forecast file run side by side, and a step will sometimes
change a file it did not name. Until Dec 27 2026 the steps of one round all worked in the build's one worktree: nobody
could tell afterwards which step had changed what, and a step that wrote a whole file replaced another step's work
without a word. So:

- **A step that runs side by side works in a worktree of its own** (`make`): `<data>/worktrees/<build id>-step-<step
  id>`, on its own branch `claude/pv1-<build id>-step-<step id>`, made off the build's branch as it stands then (what
  earlier rounds left is committed there first, `checkpoint`). A step that runs alone works in the build's worktree, as
  before. Everything else is unchanged: the same brief, launcher, start ref, retry ladder and file check, in that folder.
  Since Dec 30 2026 a build with no rounds (`noRounds: true` on its record, host/runner.py) starts a step as soon as
  the steps it needs are finished, so another step may start beside it at any moment: **every step of such a build
  with more than one step gets a worktree of its own** (`apart`), whatever round it was put in. A build with one step
  works in the build's worktree; a build still in rounds chooses as before (its round holds another step).
- **When its run has ended well, the step is brought in** (`bring`, called by `collect` in the order the runs ended):
  its work is committed on its branch and merged into the build's branch, so what each step really changed is compared.
  - Different files, or changes to one file that git merges cleanly and that still pass the **quick checks** (`check`:
    no merge markers, a `.json` still parses, a `.py` still compiles, a `.js` / `.mjs` / `.cjs` still passes
    `node --check`; a file that was already broken on its own side is not the merge's fault): the merge stays, the
    step is done, its worktree and branch are removed (its logs and its notes file, which git never commits, are
    moved to the build's worktree first: `carry_notes`).
  - A **real conflict** (git can't merge a file both changed, or the merged file fails a quick check both sides
    passed): the merge is undone, so the step that finished first is kept exactly as it was. The other step's work is
    kept too, as a commit under `refs/pv1-clash/<step id>/<n>` (never dropped, never overwritten); its worktree is put
    on the build's branch as it stands now and the step **runs again on top of it** (`again`), its brief ending with
    what clashed and where its first work is. That re-run is counted on its own (`clashes`), never as one of the
    step's normal tries: the retry ladder starts over for it. After CLASH_MAX re-runs the step is failed with the reason.
  - The status and notes files every step writes (notes.py) never clash: a conflict in one is settled here (both
    sides' lines kept; a generated file keeps the build's side, the pipeline makes it again at the PR).
- **The log says it in plain words** (`clash_note`, `in_note`): what clashed, which step ran again, what it cost in time.
- **What a step changed beyond its forecast is kept** (`beyond`): the files a step with a splitter's list changed
  outside it are reported with the step, and Build Studio keeps them so the next split of a similar step knows better.

No data file: git is the record (the refs above, `refs/pv1-in/<step id>` = the commit of a step that was brought in),
and the clash note of a re-run is a brief file like every other (`<data>/briefs/<build id>-<step id>-clash.md`).
"""
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

from . import launcher, notes

CLASH_MAX = 3          # re-runs after a clash, per step; one more clash fails the step with the reason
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
    (its own id included). No rounds: every step of a build with more than one step, since another step may start
    beside it at any moment. In rounds (a build that was already running): only a step whose round holds another."""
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


def clashes(sid: str) -> int:
    """How many times a step was run again after a clash (its kept commits under refs/pv1-clash/<step>/)."""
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
    """Remove what a step's earlier trip left of its clashes: the kept commits' refs, its brought-in ref, its clash
    note. Called on a step's first try and when a build is stopped or has landed."""
    gone = []
    if launcher.ID_RE.match(sid or ""):
        for r in [*_refs(f"refs/pv1-clash/{sid}/"), *_refs(in_ref(sid))]:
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
    for st in item.get("steps") or []:
        gone += clear_step(str(item.get("id") or ""), str(st.get("id") or ""))
    return gone


def markers(item: dict[str, Any]) -> list[str]:
    """The clash and brought-in refs a build still has in the repo ([] = none)."""
    out: list[str] = []
    for st in item.get("steps") or []:
        sid = str(st.get("id") or "")
        if launcher.ID_RE.match(sid):
            out += [*_refs(f"refs/pv1-clash/{sid}/"), *_refs(in_ref(sid))]
    return out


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


def _at_rev(wt: Path, rev: str, f: str) -> bytes | None:
    out = subprocess.run(["git", "-C", str(wt), "show", f"{rev}:{f}"], capture_output=True, timeout=60)
    return out.stdout if out.returncode == 0 else None


def broken(bwt: Path, ours: str, theirs: str, files: list[str]) -> dict[str, str]:
    """The files both sides changed that fail a quick check once merged though each side's own version passed it."""
    bad: dict[str, str] = {}
    for f in files:
        p = bwt / f
        if not p.is_file():
            continue
        why = check(f, p.read_bytes())
        if not why:
            continue
        a, b = _at_rev(bwt, ours, f), _at_rev(bwt, theirs, f)
        if (a is None or not check(f, a)) and (b is None or not check(f, b)):
            bad[f] = why
    return bad


# ── bringing a step in ──────────────────────────────────────────────────────────────────────────────────────────────

def _settle_notes(bwt: Path, files: list[str], base: str, ours: str, theirs: str) -> list[str]:
    """Settle a conflict in a status or notes file (never a clash): both sides' lines are kept (git merge-file
    --union); a generated file, or one git can't union, keeps the build's side (the pipeline makes it again)."""
    done = []
    for f in files:
        ok = False
        if f not in notes.GENERATED:
            parts = [_at_rev(bwt, r, f) for r in (ours, base, theirs)]
            if all(p is not None for p in parts):
                with tempfile.TemporaryDirectory() as td:
                    ps = []
                    for i, p in enumerate(parts):
                        q = Path(td) / f"{i}"
                        q.write_bytes(p or b"")
                        ps.append(str(q))
                    out = subprocess.run(["git", "merge-file", "--union", "-p", *ps], capture_output=True, timeout=60)
                    if out.returncode == 0:
                        (bwt / f).write_bytes(out.stdout)
                        ok = True
        if not ok and _try(bwt, "checkout", "--ours", "--", f).returncode != 0:
            _try(bwt, "rm", "-q", "--", f)   # the build's side has no such file
            done.append(f)
            continue
        launcher._git(bwt, "add", "--", f)
        done.append(f)
    return done


def _who(item: dict[str, Any], sid: str, files: list[str], fork: str = "") -> list[str]:
    """The steps already brought in whose own work changed one of these files (the ones a clash is with). A step whose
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


def bring(item: dict[str, Any], sid: str) -> dict[str, Any]:
    """Bring a finished side-by-side step's work into the build's branch.
    → {state: in, files, both: [files both changed, merged cleanly], settled: [notes files settled], head}
    | {state: clash, kind: conflict | check, files: [what clashed], why: {file: what}, with: [step ids], kept: <the
       step's commit>, base: <the build's head, untouched>}
    Never leaves a half-made merge: a clash undoes it, so the build's branch is exactly what it was. Raises
    RuntimeError when git itself fails (nothing is changed that the next pass can't do again)."""
    bid = str(item["id"])
    step = next(s for s in item.get("steps") or [] if s.get("id") == sid)
    title = str(step.get("title") or sid).strip()[:100]
    bwt, swt = build_dir(bid), step_dir(bid, sid)
    head = checkpoint(swt, f"Step: {title}")
    checkpoint(bwt, "Work so far, before a step is brought in")
    base = _head(bwt)
    if _try(bwt, "merge-base", "--is-ancestor", head, base).returncode == 0:   # brought in before (a pass cut off)
        carry_notes(bid, sid)
        return {"state": "in", "files": [], "both": [], "settled": [], "head": base, "already": True}
    fork = launcher._git(bwt, "merge-base", base, head)[0]
    mine = set(launcher._git(bwt, "diff", "--name-only", fork, head))
    theirs = set(launcher._git(bwt, "diff", "--name-only", fork, base))
    both = sorted(mine & theirs)
    out = _try(bwt, "merge", "--no-ff", "--no-commit", head)
    settled: list[str] = []
    if out.returncode != 0:
        unmerged = launcher._git(bwt, "diff", "--name-only", "--diff-filter=U")
        if not unmerged:
            _try(bwt, "merge", "--abort")
            raise RuntimeError(f"git merge failed: {(out.stderr or out.stdout).strip()[:200]}")
        real = [f for f in unmerged if not notes.is_notes(f)]
        if real:
            launcher._git(bwt, "merge", "--abort")
            return {"state": "clash", "kind": "conflict", "files": sorted(real), "why": {f: "both changed the same lines" for f in real},
                    "with": _who(item, sid, real, fork), "kept": head, "base": base}
        settled = _settle_notes(bwt, unmerged, fork, base, head)
    bad = broken(bwt, base, head, [f for f in both if not notes.is_notes(f)])
    if bad:
        if _try(bwt, "merge", "--abort").returncode != 0:
            launcher._git(bwt, "reset", "-q", "--hard", base)
        return {"state": "clash", "kind": "check", "files": sorted(bad), "why": bad, "with": _who(item, sid, list(bad), fork), "kept": head, "base": base}
    if _try(bwt, "rev-parse", "-q", "--verify", "MERGE_HEAD").returncode == 0:
        launcher._git(bwt, "commit", "-q", "--no-verify", "-m", f"Bring in step: {title}")
    launcher._git(bwt, "update-ref", in_ref(sid), _head(bwt))
    carry_notes(bid, sid)
    return {"state": "in", "files": sorted(mine), "both": [f for f in both if not notes.is_notes(f)], "settled": settled, "head": _head(bwt)}


def _num(item: dict[str, Any], sid: str) -> str:
    for n, s in enumerate(item.get("steps") or [], 1):
        if s.get("id") == sid:
            return f"step {n} ({str(s.get('title') or sid).strip()[:60]})"
    return f"step {sid}"


def _mins(seconds: float) -> str:
    m = max(0, int(round(seconds / 60)))
    return "under a minute" if m < 1 else f"{m} min"


def _list(xs: list[str], cap: int = 5) -> str:
    return ", ".join(xs[:cap]) + (f" and {len(xs) - cap} more" if len(xs) > cap else "")


def clash_note(item: dict[str, Any], sid: str, c: dict[str, Any], n: int, cost_s: float) -> str:
    """The log line of a clash, in plain words: what clashed, which step is kept, which runs again, what it cost."""
    first = " and ".join(_num(item, x) for x in c.get("with") or []) or "the work already in the build"
    one = len(c.get("with") or []) < 2
    how = ("changed the same lines of" if c["kind"] == "conflict" else
           "changed, in a way that breaks it once put together (" + "; ".join(f"{f}: {w}" for f, w in list(c["why"].items())[:3]) + "),")
    return (f"Clash: {_num(item, sid)} and {first} both {how} {_list(c['files'])}. {first[:1].upper() + first[1:]} finished first and {'is kept as it is' if one else 'are kept as they are'}; "
            f"{_num(item, sid)} runs again on top of {'it' if one else 'them'} (re-run {n} after a clash, not counted as a try). "
            f"Cost: the {_mins(cost_s)} its run took has to be done again; its first work is kept at commit {c['kept'][:10]}.")


def in_note(item: dict[str, Any], sid: str, n: int, took_s: float) -> str:
    """The log line when a step that ran again after a clash is in."""
    return (f"{_num(item, sid)[:1].upper() + _num(item, sid)[1:]} ran again after the clash and is in now: "
            f"the re-run took {_mins(took_s)} ({n} re-run{'' if n == 1 else 's'} after a clash in all, none counted as a try).")


def again_brief(item: dict[str, Any], sid: str, c: dict[str, Any], n: int) -> str:
    """What a re-run after a clash is told, at the end of the step's brief."""
    first = " and ".join(_num(item, x) for x in c.get("with") or []) or "work that was brought into the build first"
    lines = [
        MARK,
        f"Your step ran side by side with {first}. Both changed these files, and the changes could not be put together "
        f"({'the same lines were changed' if c['kind'] == 'conflict' else 'the file no longer passes its quick check once merged'}):",
        *[f"- {f}: {c['why'].get(f, '')}".rstrip(": ") for f in c["files"]],
        f"The other step finished first, so its work is kept: this worktree now holds it (commit {c['base'][:10]}). "
        f"Your own first work is not lost: it is commit {c['kept']} (`git show --stat {c['kept']}`, `git diff {c['base']} {c['kept']}`).",
        "Do the step again on top of what is here. Take over from your first work whatever still fits "
        f"(`git checkout {c['kept']} -- <file>` for a file the other step did not change), and in the files above make "
        "your change again by hand so that the other step's change stays whole. Never undo or overwrite the other step's work.",
        f"This is re-run {n} after a clash; it is not counted as one of the step's tries.",
    ]
    return "\n".join(lines)


def again(item: dict[str, Any], sid: str, c: dict[str, Any], since: str) -> dict[str, Any]:
    """Run a step again on top of the build's branch after a clash: its first work is kept under a ref, its worktree
    is put on the build's head, its start commit becomes that head (the file check then reads the re-run's own work)
    and a fresh run starts under the re-run's own name with the clash note in its brief. The step's retry markers are
    cleared once the run started: a clash re-run is not a try. If the run can't start, everything is put back as it
    was (the next pass finds the same clash and tries again). → the launch plan + {since, name, pid, n}.
    Raises RuntimeError past CLASH_MAX (the caller fails the step) with `.limit = True`, or when the launch fails."""
    bid = str(item["id"])
    n = clashes(sid) + 1
    if n > CLASH_MAX:
        e = RuntimeError(f"it clashed again after {CLASH_MAX} re-runs")
        e.limit = True   # type: ignore[attr-defined]
        raise e
    swt, root = step_dir(bid, sid), launcher.root()
    launcher._git(root, "update-ref", clash_ref(sid, n), c["kept"])
    note_file(bid, sid).parent.mkdir(parents=True, exist_ok=True)
    note_file(bid, sid).write_text(again_brief(item, sid, c, n) + "\n")
    try:
        launcher._git(swt, "reset", "-q", "--hard", c["base"])
        plan = {**launcher.launch_plan(item, sid), "prepare": [], "since": c["base"]}
        plan.pop("apart", None)
        run = launcher.start_step(plan)
    except (RuntimeError, OSError, ValueError):
        _try(swt, "reset", "-q", "--hard", c["kept"])
        _try(root, "update-ref", launcher.start_ref(sid), since)
        _try(root, "update-ref", "-d", clash_ref(sid, n))
        note_file(bid, sid).unlink(missing_ok=True)
        raise
    for r in _refs(f"refs/pv1-jam/{sid}/"):   # a clash re-run is not a try: the ladder starts over
        _try(root, "update-ref", "-d", r)
    return {**plan, **run, "n": n}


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
