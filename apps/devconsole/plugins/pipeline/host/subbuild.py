"""A step that fails once moves to a sub build, with what depends on it, and the rest lands.

Brett, Dec 31 2026: "If a step fails, I want the rest to still land, and if other steps depend on it, they can move
to the new build too." And: "if it fails once, it's going to its own build."

Until now a failed step took its whole ladder inside its build (host/jam.py) and, when that failed too, the build was
reported failed (`fail_blocked`) and nothing of it landed. This module holds the move; a later step wires it into
`collect`, the driver and the runner plan. Nothing here reads the Build Studio store or starts a run.

- **Who leaves** (`leavers`, `decide`): the failed step and every step that needs it, directly or through another one
  (`after` on a step's record, the splitter's dependsOn; a "Prove it" step needs every step before it, as in
  host/runner.py). When everything left needs the failed step, or it was the only one, there is nothing to land: no
  move, the step keeps its tries in the build it is in. A build whose record has `parentId` is a sub build and never
  moves a step out: no sub build of a sub build.
- **The move record** (`move` makes it, `with_record` puts it in the build's `moved` list), in exactly this shape:
  `{"subId", "steps": [ids that left], "failedStep", "why", "branch", "texts": {step id: its full text},
  "tries": [{"n", "did", "stopped", "next"}]}`.
- **The unfinished work is kept on its own branch** (`kept_branch`: `claude/pv1-<sub id>-kept`; neither the build's
  cleanup nor the sub build's removes it), and **whatever the leaving steps changed is taken out of the build**, so
  nothing half done lands:
  - a step in a worktree of its own (host/together.py) that was never brought in: its work is committed, the kept
    branch points at it, its worktree and branch go. The build's branch never held it.
  - a step that worked in the build's worktree (it ran alone): its work is committed, the kept branch points at it,
    and the build's branch is put back on the commit the step started from. Only when nothing else came in since
    then; otherwise its work can't be told apart and there is no move.
  - a finished step that was brought in (`refs/pv1-in/<step>`): its merge is reverted on the build's branch, and its
    work is added to the kept branch. A revert that does not go cleanly (a step that stays changed the same lines)
    is undone whole: the build's branch is exactly what it was, and the answer says why.
- **The second look** (`second_look`): after the build's tests ran on what is left, the caller names the finished
  steps whose tests are red without the failed one. They move too, with what needs them, into the same move record.
  A leaving step's own status and notes file (host/notes.py) is set aside (`<data>/moved-notes/<sub id>/`), so its
  lines are never folded into the shared files at the build's PR. Its run markers (start commit, retry stages, clash
  and brought-in refs) are removed: the sub build's runs must never be read as these.
- **The message for Brett** (`message`), told once (`move(tell=…)`): what goes on, what moved, and why it failed.
  `tell(text, key)` gets the sub build's id as its key; it is marked told right after it returned, so only a stop
  between those two lines could say it again (a sender that keeps keys never does).
- **Safe in the middle**: every move is written down as it goes, in a small journal: a ref in the repo
  (`refs/pv1-move/<build id>`, like every other marker of the pipeline: it outlives a restart and is written in one
  go), and the same words on the build's record under `moving` when the caller gives `save`. A journal that is still
  there when `move` (or `second_look`, or `resume`) is called again is finished first, or undone when nothing of
  the build was changed yet and the move can no longer go through; never half. Every piece can be done twice: the
  second time changes nothing. `close` removes the journal once the caller has written the record to the store.

How the wiring uses it, in one pass:

    got = subbuild.move(build, step_id, why, stage=stage, save=…, tell=…)   # state: moved | already | none
    if got["state"] != "none": store the build with moved = subbuild.with_record(build, got["record"]); subbuild.close(build)
    else: the step keeps its tries here (jam.py), and the build fails after the last one, as before

    got = subbuild.second_look(build, record, red_step_ids, save=…)          # after the tests ran on what is left
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any, Callable

from . import jam, launcher, notes, runner, together

FINISHED = runner.FINISHED
PHASES = ["start", "kept", "out", "done"]   # a journal's phases, in order; "told" is a mark of its own on the journal
HOOK: Callable[[str], None] | None = None   # tests stop a move in the middle here: called with every point it passes


# ── who leaves ──────────────────────────────────────────────────────────────────────────────────────────────────────

def needs(step: dict[str, Any], steps: list[dict[str, Any]]) -> list[str]:
    """The steps of the build one step needs directly: its `after` list (`dependsOn` is read too), and, for a
    "Prove it" step, every step before it (the runner's own rule). Ids that name no step of the build hold nothing."""
    ids = [str(s.get("id")) for s in steps]
    me = str(step.get("id"))
    out = [str(a) for a in [*(step.get("after") or []), *(step.get("dependsOn") or [])] if str(a) in ids and str(a) != me]
    if runner.PROVES_RE.match(str(step.get("title") or "")) or runner.PROVES_RE.match(str(step.get("text") or "")):
        out += ids[:ids.index(me)] if me in ids else []
    return list(dict.fromkeys(out))


def leavers(steps: list[dict[str, Any]], failed: str | list[str]) -> list[str]:
    """The failed step (or steps) and every step that needs one of them, directly or through another one, in the
    plan's order. [] when the failed step is not a step of the build."""
    ids = [str(s.get("id")) for s in steps]
    gone = {f for f in ([failed] if isinstance(failed, str) else list(failed)) if f in ids}
    grew = bool(gone)
    while grew:
        grew = False
        for s in steps:
            sid = str(s.get("id"))
            if sid not in gone and any(n in gone for n in needs(s, steps)):
                gone.add(sid)
                grew = True
    return [x for x in ids if x in gone]


def moved_ids(build: dict[str, Any]) -> set[str]:
    """Every step a build already moved out (its `moved` records)."""
    return {str(x) for m in build.get("moved") or [] if isinstance(m, dict) for x in m.get("steps") or []}


def is_sub(build: dict[str, Any]) -> bool:
    """A sub build: its record has `parentId`. It never moves a step out (no sub build of a sub build): a step that
    fails in it takes the later tries there, and after the last one the sub build fails and says why."""
    return bool(build.get("parentId"))


def left_of(build: dict[str, Any], gone: list[str] | set[str]) -> list[str]:
    """The steps that stay and still have something to land: not leaving, not moved out before, not skipped."""
    out_ = set(gone) | moved_ids(build)
    return [str(s.get("id")) for s in build.get("steps") or [] if str(s.get("id")) not in out_ and (s.get("status") or "todo") != "skipped"]


def decide(build: dict[str, Any], failed: str) -> dict[str, Any]:
    """Whether a failed step moves out, and who goes with it. Pure.
    → {move: True, steps: [who leaves, plan order], left: [who stays]} | {move: False, steps, left, why}."""
    steps = build.get("steps") or []
    gone = [x for x in leavers(steps, failed) if x not in moved_ids(build)]
    left = left_of(build, gone)
    no = lambda why: {"move": False, "steps": gone, "left": left, "why": why}  # noqa: E731
    if is_sub(build):
        return no(f"this is a sub build (of {build.get('parentId')}): a step that fails in it takes its later tries here, "
                  "and never makes a sub build of a sub build")
    if failed in moved_ids(build):
        return no("the step was moved out before")
    if failed not in gone:
        return no(f"{build.get('id')} has no step {failed}")
    if not left:
        return no("it was the only step: there is nothing to land without it, so it keeps its tries in this build" if len(gone) == 1 and len(steps) == 1
                  else "every step that is left needs it: there is nothing to land without it, so it keeps its tries in this build")
    return {"move": True, "steps": gone, "left": left}


# ── names ───────────────────────────────────────────────────────────────────────────────────────────────────────────

def sub_id(build: dict[str, Any]) -> str:
    """The id a build's next sub build gets: `sub<n>-<build id>`. Never `<build id>-…`: the build's own cleanup
    removes every brief, worktree and branch named that way when it lands, and the sub build starts after that."""
    return f"sub{len(build.get('moved') or []) + 1}-{build.get('id')}"[:80]


def kept_branch(sub: str) -> str:
    return f"claude/pv1-{sub}-kept"


def journal_ref(bid: str) -> str:
    return f"refs/pv1-move/{bid}"


# ── the tries ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _did(stage: str) -> str:
    return "a fix run looked for why the step keeps failing" if stage == "fix" else ("the step's first run" if stage == jam.STAGES[0] else f"the step ran again ({jam.label(stage)} on {jam.MODEL})")


def _next(stage: str, where: str = "in the sub build") -> str:
    nxt = jam.next_stage(stage)
    if nxt is None:
        return ""
    return f"{jam.label(nxt)} on {jam.MODEL}, {where}"


def tries(why: str, stage: str = "t1") -> list[dict[str, Any]]:
    """The tries a step has used when it leaves, as the move record keeps them: one entry per stage up to `stage`
    (the first try, unless the step kept tries in its build before), the last one with why it stopped."""
    done = jam.STAGES[:jam.STAGES.index(stage) + 1] if stage in jam.STAGES else jam.STAGES[:1]
    return [{"n": n, "did": _did(s), "stopped": (why if s == done[-1] else "it did not finish the step")[:500],
             "next": _next(s)} for n, s in enumerate(done, 1)]


def next_stage(record: dict[str, Any]) -> str | None:
    """The stage a moved step's next run is, in its sub build (None = every try is used: the sub build fails)."""
    n = len(record.get("tries") or [])
    return jam.STAGES[n] if 0 < n < len(jam.STAGES) else (jam.STAGES[1] if n == 0 else None)


def add_try(record: dict[str, Any], stopped: str) -> dict[str, Any]:
    """The move record with one more try written down (a run in the sub build that did not finish the step).
    The record given is not changed."""
    stage = next_stage(record)
    if stage is None:
        return record
    have = list(record.get("tries") or [])
    return {**record, "tries": [*have, {"n": len(have) + 1, "did": _did(stage), "stopped": str(stopped)[:500], "next": _next(stage, "in this sub build")}]}


def last_word(record: dict[str, Any]) -> str:
    """Why a sub build fails after its last try, in one line."""
    t = record.get("tries") or []
    last = t[-1]["stopped"] if t else record.get("why") or "it failed"
    return f"failed after {len(t)} tr{'y' if len(t) == 1 else 'ies'} in all (the first in the build it came from): {last}"[:500]


# ── git ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _try(wt: Path, *args: str, stdin: str | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(wt), *args], capture_output=True, text=True, timeout=120, input=stdin)


def _rev(wt: Path, rev: str) -> str:
    out = _try(wt, "rev-parse", "-q", "--verify", rev)
    return out.stdout.strip() if out.returncode == 0 else ""


def _is_ancestor(wt: Path, a: str, b: str) -> bool:
    return _try(wt, "merge-base", "--is-ancestor", a, b).returncode == 0


def _point(name: str) -> None:
    if HOOK is not None:
        HOOK(name)


# ── the journal ─────────────────────────────────────────────────────────────────────────────────────────────────────

def pending(build: dict[str, Any]) -> dict[str, Any] | None:
    """The journal of a move that was begun for this build and not closed yet (None = none). The repo's copy is the
    record; the build's own `moving` is read when the repo has none (a host that was made again)."""
    bid = str(build.get("id") or "")
    if launcher.ID_RE.match(bid):
        out = _try(launcher.root(), "cat-file", "-p", journal_ref(bid))
        if out.returncode == 0:
            try:
                j = json.loads(out.stdout)
                if isinstance(j, dict):
                    return j
            except ValueError:
                pass
    j = build.get("moving")
    return dict(j) if isinstance(j, dict) and j.get("subId") else None


def _write(build: dict[str, Any], j: dict[str, Any] | None, save: Callable[[dict[str, Any] | None], None] | None) -> None:
    """Write the journal down (None = remove it): the ref in the repo first, in one go, then the build's own state."""
    root, ref = launcher.root(), journal_ref(str(build["id"]))
    if j is None:
        _try(root, "update-ref", "-d", ref)
    else:
        blob = _try(root, "hash-object", "-w", "--stdin", stdin=json.dumps(j))
        if blob.returncode != 0 or _try(root, "update-ref", ref, blob.stdout.strip()).returncode != 0:
            raise RuntimeError(f"the move could not be written down: {(blob.stderr or '').strip()[:200]}")
    if save is not None:
        save(json.loads(json.dumps(j)) if j is not None else None)
    _point(f"journal:{j['phase'] if j else 'closed'}")


def close(build: dict[str, Any], save: Callable[[dict[str, Any] | None], None] | None = None) -> bool:
    """Remove a finished move's journal, once its record is in the build's `moved` list in the store. A move that is
    not finished yet is left alone (False)."""
    j = pending(build)
    if j is None:
        return True
    if j.get("phase") != "done":
        return False
    _write(build, None, save)
    return True


def record_of(j: dict[str, Any]) -> dict[str, Any]:
    """The move record a journal holds, in exactly the shape the store keeps."""
    return {"subId": j["subId"], "steps": list(j["steps"]), "failedStep": j["failedStep"], "why": j["why"], "branch": j["branch"],
            "texts": dict(j["texts"]), "tries": [dict(t) for t in j["tries"]]}


def with_record(build: dict[str, Any], record: dict[str, Any]) -> list[dict[str, Any]]:
    """The build's `moved` list with this record in it: added once, and a record of the same sub build is replaced
    (the second look adds steps to it), so writing it twice changes nothing."""
    have = [m for m in build.get("moved") or [] if isinstance(m, dict)]
    if any(m.get("subId") == record["subId"] for m in have):
        return [record if m.get("subId") == record["subId"] else m for m in have]
    return [*have, record]


# ── where each leaving step's work is ───────────────────────────────────────────────────────────────────────────────

def _text(step: dict[str, Any]) -> str:
    return str(step.get("text") or step.get("brief") or step.get("title") or "")


def _title(build: dict[str, Any], sid: str) -> str:
    for n, s in enumerate(build.get("steps") or [], 1):
        if str(s.get("id")) == sid:
            return f"step {n} ({str(s.get('title') or sid).strip()[:60]})"
    return f"step {sid}"


def _where(build: dict[str, Any], sid: str) -> dict[str, Any]:
    """How one leaving step's work stands: {how: none | own | build | in, …}.
    own = in a worktree of its own, not brought in; build = in the build's worktree since `since`; in = brought into
    the build's branch by the merge `merge`; none = it has no work (never started)."""
    bid, root = str(build["id"]), launcher.root()
    bwt, swt = together.build_dir(bid), together.step_dir(bid, sid)
    merge = _rev(root, together.in_ref(sid))
    if merge and bwt.is_dir() and _is_ancestor(bwt, merge, "HEAD"):
        return {"how": "in", "merge": merge}
    if swt.is_dir():
        return {"how": "own"}
    since = launcher.started(bwt, sid) if bwt.is_dir() else ""
    if since:
        return {"how": "build", "since": since}
    return {"how": "none"}


def _mixed(build: dict[str, Any], sid: str, since: str) -> str:
    """'' when the build's worktree holds only this step's work since `since`; else why it can't be told apart."""
    bid = str(build["id"])
    bwt = together.build_dir(bid)
    if not _is_ancestor(bwt, since, "HEAD"):
        return f"the build's branch no longer holds the commit {_title(build, sid)} started from"
    me = next((s for s in build.get("steps") or [] if str(s.get("id")) == sid), {})
    if (me.get("status") or "todo") in FINISHED:
        return f"{_title(build, sid)} finished in the build's own worktree, and other work came after it: its work can't be told apart"
    for s in build.get("steps") or []:
        x = str(s.get("id"))
        at = launcher.started(bwt, x) if x != sid and launcher.ID_RE.match(x) else ""
        if at and at != since and _is_ancestor(bwt, since, at):
            return f"{_title(build, x)} started on top of what {_title(build, sid)} had left in the build's worktree: its work can't be told apart"
    for s in build.get("steps") or []:
        x = str(s.get("id"))
        m = _rev(launcher.root(), together.in_ref(x)) if x != sid and launcher.ID_RE.match(x) else ""
        if m and _is_ancestor(bwt, m, "HEAD") and not _is_ancestor(bwt, m, since):
            return f"{_title(build, x)} was brought into the build's worktree after {_title(build, sid)} started there: its work can't be told apart"
    return ""


def _run_names(bid: str, sid: str) -> list[str]:
    return [jam.run_name(base, st) for base in together.names(bid, sid) for st in jam.STAGES]


# ── the pieces of a move, each safe to do twice ─────────────────────────────────────────────────────────────────────

def _keep(build: dict[str, Any], j: dict[str, Any], sids: list[str]) -> None:
    """Commit each leaving step's work where it is and write down its commit (`kept`) and how it will be taken out
    (`how`). Nothing of the build is changed: a commit in a step's own place, and the build's own work so far."""
    bid = str(build["id"])
    bwt = together.build_dir(bid)
    for sid in sids:
        if sid in j["how"]:
            continue
        w = _where(build, sid)
        if w["how"] == "own":
            launcher.exclude_own_files(together.step_dir(bid, sid))
            w["kept"] = together.checkpoint(together.step_dir(bid, sid), f"Unfinished work of {_title(build, sid)}, moved to {j['subId']}")
        elif w["how"] == "build":
            mixed = _mixed(build, sid, w["since"])
            if mixed:
                raise _NoMove(mixed)
            launcher.exclude_own_files(bwt)
            w["kept"] = together.checkpoint(bwt, f"Unfinished work of {_title(build, sid)}, moved to {j['subId']}")
        elif w["how"] == "in":
            parents = launcher._git(bwt, "rev-list", "--parents", "-n", "1", w["merge"])[0].split()
            w["kept"] = parents[2] if len(parents) > 2 else w["merge"]
            w["mainline"] = len(parents) > 2
        j["how"][sid] = w
    if bwt.is_dir():
        if any(j["how"][s]["how"] == "in" for s in sids):
            launcher.exclude_own_files(bwt)
            together.checkpoint(bwt, "Work so far, before a step is taken out")
        j.setdefault("base", together._head(bwt))


def _branch(build: dict[str, Any], j: dict[str, Any]) -> None:
    """The kept branch: the failed step's unfinished work, and on top of it the work of every other step that leaves
    with work of its own. Made from the commits written down in the journal, so making it twice gives the same."""
    root, bid = launcher.root(), str(build["id"])
    works = [j["how"][s]["kept"] for s in j["steps"] if j["how"].get(s, {}).get("kept")]
    tip = ""
    for sid, sha in [(s, j["how"][s]["kept"]) for s in j["steps"] if j["how"].get(s, {}).get("kept")]:
        if not tip:
            tip = sha
            continue
        if _is_ancestor(root, sha, tip):
            continue
        tree = _try(root, "merge-tree", "--write-tree", tip, sha)
        clean = tree.returncode == 0
        tree_sha = tree.stdout.split()[0] if clean and tree.stdout.split() else _rev(root, f"{tip}^{{tree}}")
        msg = (f"Work of {_title(build, sid)}, moved to {j['subId']}" if clean else
               f"Work of {_title(build, sid)}, moved to {j['subId']}: it could not be put together with the work before it, "
               f"so the files here are the earlier ones and its own are in commit {sha}")
        made = _try(root, "-c", "user.name=pipeline", "-c", "user.email=pipeline@devconsole", "commit-tree", tree_sha, "-p", tip, "-p", sha, "-m", msg)
        if made.returncode != 0:
            raise RuntimeError(f"the kept branch could not be made: {made.stderr.strip()[:200]}")
        tip = made.stdout.strip()
    if not works:   # nothing was ever changed: the branch still exists, on what the failed step would have started from
        bwt = together.build_dir(bid)
        tip = (launcher.started(bwt, j["failedStep"]) if bwt.is_dir() else "") or j.get("base") or _rev(root, launcher.BASE) or _rev(root, "HEAD")
    j["tip"] = tip
    launcher._git(root, "update-ref", f"refs/heads/{j['branch']}", tip)


def _take_out(build: dict[str, Any], j: dict[str, Any], sids: list[str], stop: Callable[[list[str]], Any]) -> None:
    """Take out of the build whatever the leaving steps changed. The reverts go first and all together: one that
    does not go cleanly puts the build's branch back exactly where it was (`base`) and raises _NoMove. After them
    nothing can fail that a second pass does not finish."""
    bid = str(build["id"])
    bwt = together.build_dir(bid)
    ins = [s for s in sids if j["how"][s]["how"] == "in" and s not in j["out"]]
    if ins:
        base = j["base"]
        if _try(bwt, "status", "--porcelain").stdout.strip() or (together._head(bwt) != base and not _reverted(bwt, base, ins)):
            launcher._git(bwt, "reset", "-q", "--hard", base)   # a revert cut off half way: only ours can be there
        for sid in reversed(ins):   # the last one brought in is taken out first
            if _reverted(bwt, base, [sid]):
                continue
            w = j["how"][sid]
            got = _try(bwt, "revert", "--no-commit", *(["-m", "1"] if w.get("mainline") else []), w["merge"])
            if got.returncode != 0:
                _try(bwt, "revert", "--abort")
                launcher._git(bwt, "reset", "-q", "--hard", base)
                raise _NoMove(f"{_title(build, sid)} can't be taken out of the build cleanly: a step that stays changed the same lines after it")
            _point(f"reverting:{sid}")
            launcher._git(bwt, "commit", "-q", "--no-verify", "--allow-empty", "-m",
                          f"Take out {_title(build, sid)}: it moved to {j['subId']}\n\npv1-out: {sid}")
        for sid in ins:
            j["out"][sid] = "taken out"   # its own worktree and notes, if any are left, go below
    for sid in sids:
        if j["out"].get(sid) in ("dropped", "reset", "nothing"):
            continue
        w = j["how"][sid]
        stop(_run_names(bid, sid))
        _notes_aside(bid, sid, j["subId"])
        if w["how"] == "build":
            launcher._git(bwt, "reset", "-q", "--hard", w["since"])
        if together.step_dir(bid, sid).is_dir() or w["how"] == "own":
            together.drop(bid, sid)   # its logs go to the build's worktree; its work is on the kept branch
            if together.step_dir(bid, sid).is_dir():
                raise RuntimeError(f"the worktree of {_title(build, sid)} could not be removed yet")
        j["out"][sid] = {"own": "dropped", "build": "reset", "in": "reverted"}.get(w["how"], "nothing")
        _point(f"out:{sid}")
    for sid in sids:   # the markers of its runs here: the sub build's runs must never be read as these
        jam.clear_step(sid, start=True)
        together.clear_step(bid, sid)


def _notes_aside(bid: str, sid: str, sub: str) -> None:
    """A leaving step's own status and notes file must not be folded into the shared files at the build's PR: it is
    moved out of the step's and the build's worktree, to `<data>/moved-notes/<sub id>/<step id>.md`."""
    to = launcher.data_dir() / "moved-notes" / sub / f"{sid}.md"
    for wt in (together.build_dir(bid), together.step_dir(bid, sid)):   # the step's own copy is the latest: it wins
        f = wt / notes.note_file(bid, sid)
        if f.is_file():
            to.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(f), str(to))


def _reverted(bwt: Path, base: str, sids: list[str]) -> bool:
    """Whether every one of these steps has its take-out commit on the build's branch since `base`."""
    try:
        said = "\n".join(launcher._git(bwt, "log", "--format=%B", f"{base}..HEAD"))
    except RuntimeError:
        return False
    return all(f"pv1-out: {s}" in said.splitlines() for s in sids)


class _NoMove(Exception):
    """The move can't go through; nothing of the build is changed (or it was put back)."""


def _undo(build: dict[str, Any], j: dict[str, Any], save: Any, first: bool) -> None:
    """Undo a move that can't go through: the kept branch goes (a first move) or goes back to what it held (a second
    look), and the journal is removed or put back to done. The steps' work is untouched where it was."""
    root = launcher.root()
    if first:
        _try(root, "update-ref", "-d", f"refs/heads/{j['branch']}")
        _write(build, None, save)
        return
    was = j.get("was") or {}
    if was.get("tip"):
        _try(root, "update-ref", f"refs/heads/{j['branch']}", was["tip"])
    back = {**j, "phase": "done", "steps": was.get("steps", j["steps"]), "texts": was.get("texts", j["texts"]), "tip": was.get("tip", j.get("tip")),
            "how": {k: v for k, v in j["how"].items() if k in was.get("steps", [])}, "out": {k: v for k, v in j["out"].items() if k in was.get("steps", [])}}
    back.pop("was", None)
    back.pop("adding", None)
    _write(build, back, save)


def _finish(build: dict[str, Any], j: dict[str, Any], save: Any, tell: Any, stop: Any) -> dict[str, Any]:
    """Carry a journal from the phase it is in to done. → the answer of `move`."""
    first = not j.get("was")
    sids = list(j.get("adding") or j["steps"])
    try:
        if j["phase"] == "start":
            _keep(build, j, sids)
            _branch(build, j)
            j["phase"] = "kept"
            _write(build, j, save)
        if j["phase"] == "kept":
            _take_out(build, j, sids, stop)
            j["phase"] = "out"
            _write(build, j, save)
    except _NoMove as e:
        _undo(build, j, save, first)
        return {"state": "none", "why": str(e), "steps": [], "left": left_of(build, []), **({} if first else {"record": record_of({**j, **j["was"]})})}
    if j["phase"] == "out":
        j["phase"] = "done"
        j.pop("adding", None)
        j.pop("was", None)
        _write(build, j, save)
    record = record_of(j)
    text = message(build, record)
    if tell is not None and not j.get("told"):
        tell(text, j["subId"])   # the sub build's id is the key: a sender that keeps keys never says it twice
        j["told"] = True
        _write(build, j, save)
    return {"state": "moved", "record": record, "left": left_of(build, record["steps"]), "message": text, "branch": j["branch"]}


# ── the move ────────────────────────────────────────────────────────────────────────────────────────────────────────

def resume(build: dict[str, Any], save: Callable[[dict[str, Any] | None], None] | None = None,
           tell: Callable[[str, str], Any] | None = None, stop: Callable[[list[str]], Any] | None = None) -> dict[str, Any] | None:
    """Finish (or undo) a move that was begun for this build and stopped in the middle. None = there is none.
    A finished one is answered again as it was (its journal stays until `close`)."""
    j = pending(build)
    if j is None:
        return None
    return _finish(build, j, save, tell, stop or jam.stop_runs)


def move(build: dict[str, Any], failed: str, why: str, stage: str = "t1", sub: str = "",
         save: Callable[[dict[str, Any] | None], None] | None = None, tell: Callable[[str, str], Any] | None = None,
         stop: Callable[[list[str]], Any] | None = None) -> dict[str, Any]:
    """Move a failed step, and every step that needs it, out of its build.
    → {state: moved, record, left, message, branch} the move is whole: the record is ready for the build's `moved`
         list (`with_record`), the build's branch holds nothing of the steps that left, `left` goes on;
      {state: already, record, left} the step was moved out before (nothing is done or said again);
      {state: none, why, steps, left} no move: a sub build, nothing would be left to land, or the work can't be taken
         out cleanly. Nothing is changed; the step keeps its tries where it is.
    `stage` = the try that failed (jam.STAGES; the first, unless the step kept tries here before). `sub` = the sub
    build's id when the store gives one (else `sub_id`). `save(journal | None)` keeps the journal on the build's own
    record too. `tell(text, key)` is called once, when the move is whole. `stop(run names)` stops the runs of the
    steps that leave (jam.stop_runs). A move of this build that was begun and not closed yet is finished (or undone)
    and answered first, with `step` = the step it was for. Raises RuntimeError when git itself fails in the middle: the journal stays, and
    the next call finishes the move."""
    j = pending(build)
    if j is not None:
        # a move that was begun is finished (or undone) and answered first, whichever step it was for (`step`): its
        # record must reach the store, and its journal be closed, before the next move of this build starts
        return {**_finish(build, j, save, tell, stop or jam.stop_runs), "step": j["failedStep"]}
    for m in build.get("moved") or []:
        if isinstance(m, dict) and failed in (m.get("steps") or []):
            return {"state": "already", "record": m, "left": left_of(build, [])}
    d = decide(build, failed)
    if not d["move"]:
        return {"state": "none", "why": d["why"], "steps": d["steps"], "left": d["left"]}
    by_id = {str(s.get("id")): s for s in build.get("steps") or []}
    sid_ = sub or sub_id(build)
    if not launcher.ID_RE.match(sid_) or not launcher.ID_RE.match(str(build.get("id") or "")):
        raise ValueError("a build id and a sub build id (letters, digits, . _ -) are required")
    j = {"phase": "start", "subId": sid_, "steps": d["steps"], "failedStep": failed, "why": str(why or "it failed")[:2000],
         "branch": kept_branch(sid_), "texts": {x: _text(by_id[x]) for x in d["steps"]}, "tries": tries(str(why or "it failed"), stage),
         "how": {}, "out": {}}
    _write(build, j, save)
    return _finish(build, j, save, tell, stop or jam.stop_runs)


def second_look(build: dict[str, Any], record: dict[str, Any], red: list[str],
                save: Callable[[dict[str, Any] | None], None] | None = None,
                stop: Callable[[list[str]], Any] | None = None) -> dict[str, Any]:
    """After the build's tests ran on what is left: the finished steps whose tests are red without the failed one
    (`red`, step ids) move too, with every step that needs them, into the same move record; their work is taken out
    of the build's branch and added to the kept branch.
    → {state: moved, record, left, added: [ids], message} (`left` == [] = nothing is left to land: the build has
         nothing to open a PR for);
      {state: same, record, left} none of them is still in the build (asked twice, or none named);
      {state: none, why, record, left} one can't be taken out cleanly: the build's branch is exactly what it was."""
    stop = stop or jam.stop_runs
    j = pending(build)
    if j is not None and j.get("subId") != record.get("subId"):
        _finish(build, j, save, None, stop)
        j = None
    if j is not None and j.get("phase") != "done":   # a look that was stopped in the middle is finished first
        adding = list(j.get("adding") or [])
        got = _finish(build, j, save, None, stop)
        if got["state"] != "moved":
            return got
        record = got["record"]
        if not [r for r in red if r not in record["steps"]]:
            return {**got, "added": adding}
    gone_before = set(record.get("steps") or []) | moved_ids(build)
    add = [x for x in leavers(build.get("steps") or [], [r for r in red if r not in gone_before]) if x not in gone_before]
    if not add:
        return {"state": "same", "record": record, "left": left_of(build, record.get("steps") or [])}
    by_id = {str(s.get("id")): s for s in build.get("steps") or []}
    root = launcher.root()
    j = pending(build) or {**record, "how": {}, "out": {}, "told": True}
    j = {**j, "phase": "start", "adding": add,
         "was": {"steps": list(record["steps"]), "texts": dict(record["texts"]), "tip": _rev(root, f"refs/heads/{record['branch']}")},
         "steps": [*record["steps"], *add], "texts": {**record["texts"], **{x: _text(by_id[x]) for x in add}}}
    j.pop("base", None)
    if j["was"]["tip"] and record["failedStep"] not in j["how"]:   # the journal was closed: the branch is the record
        j["how"][record["failedStep"]] = {"how": "kept", "kept": j["was"]["tip"]}
    _write(build, j, save)
    got = _finish(build, j, save, None, stop)
    if got["state"] == "moved":
        got["added"] = add
    return got


def drop_kept(record: dict[str, Any]) -> bool:
    """Remove a move's kept branch, once its sub build has landed (or Brett dropped it)."""
    br = str(record.get("branch") or "")
    return bool(br.startswith("claude/pv1-") and br.endswith("-kept") and _try(launcher.root(), "branch", "-D", br).returncode == 0)


# ── the message for Brett ───────────────────────────────────────────────────────────────────────────────────────────

def _names(build: dict[str, Any], ids: list[str], cap: int = 6) -> str:
    by_id = {str(s.get("id")): s for s in build.get("steps") or []}
    xs = [str((by_id.get(x) or {}).get("title") or x).strip()[:60] for x in ids]
    return "; ".join(xs[:cap]) + (f"; and {len(xs) - cap} more" if len(xs) > cap else "")


def message(build: dict[str, Any], record: dict[str, Any]) -> str:
    """What Brett is told, once: what goes on, what moved, and why it failed. Plain words, no ids but the sub
    build's; the sub build waits for his word."""
    title = str(build.get("title") or build.get("id") or "the build").strip()[:80]
    left = left_of(build, record["steps"])
    others = [x for x in record["steps"] if x != record["failedStep"]]
    n = len(left)
    goes = (f"Goes on: {n} step{'' if n == 1 else 's'} ({_names(build, left)}). They go through CI and land as soon as it is green; they do not wait for the sub build."
            if left else "Goes on: nothing. No step is left that works without it, so this build has nothing to land.")
    moved = f"Moved to a sub build ({record['subId']}): {_names(build, [record['failedStep']])}, which failed"
    if others:
        moved += f", and {len(others)} step{'' if len(others) == 1 else 's'} that need{'s' if len(others) == 1 else ''} it ({_names(build, others)})"
    t = record.get("tries") or []
    nxt = t[-1]["next"] if t and t[-1].get("next") else ""
    return "\n".join([
        f"{title}: one step failed and moved out; the rest goes on.",
        goes,
        moved + f". Its unfinished work is kept on branch {record['branch']}; nothing of it is in the build.",
        f"Why it failed: {str(record['why']).strip()[:600]}",
        "The sub build starts from main once this build has landed" + (f" (next: {nxt})" if nxt else "") + ". It waits for your word before it is queued.",
    ])
