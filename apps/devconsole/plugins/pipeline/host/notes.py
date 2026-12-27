"""The status and notes files every step writes (Dec 27 2026): a step writes its lines in a file of its own, and the
pipeline puts them into the shared files once, when the build's steps are brought together.

Every step used to add its lines to the same few bookkeeping files, so steps whose code had nothing in common still
shared a file and waited for each other (in a build, and between builds). The files, and what happens to each now:

- `_claude/THREADS.md`, `_claude/memory/STATUS.md`, `_claude/memory/decisions.md` (LINE_FILES): logs that only grow at
  the end. A step writes what it would have added to `_claude/builds/notes/<build id>/<step id>.md` (`note_file`), one
  `## <shared file>` heading per file it has lines for. `fold()` adds every step's lines to the end of the shared
  files in the plan's step order and removes the notes files, in the build's worktree, just before the PR's commit.
- `tracker.json` (GENERATED): made from the catalog by `framework/cli/tracker.mjs`, never written by hand. `fold()`
  makes it again once, so it matches whatever the steps left in the catalog.
- `changes/`, `sessions/` (OWN_NAMED): one file per entry, each with a name of its own. Nothing to bring together.

These paths (`is_notes`) never count as a clash: the splitter takes them out of every step's list before Build Studio
groups the steps or holds a build behind another (`strip`), and a step that changes one is never failed for a file
outside its list (launcher.finish_step). Reports and pictures already have names of their own and are left alone.

Nothing lost, nothing twice: a step's notes file is named after the build and the step, so a step that fails and runs
again finds its own file and writes it again instead of adding a second one; `fold()` skips lines a shared file already
ends up holding (a fold cut off between writing and removing), and text under no heading goes to STATUS.md, the log
of what was built. The notes folder is one git never commits (`_claude/builds/*` is ignored but for reports), so a
notes file is never in a step's diff and never reaches main, folded or not.

This file is kept word for word the same in both copies of the pipeline (Pipeline v1 and the new console's).
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

LINE_FILES = ("_claude/THREADS.md", "_claude/memory/STATUS.md", "_claude/memory/decisions.md")
GENERATED = ("tracker.json",)
OWN_NAMED = ("changes/", "sessions/")
NOTES_DIR = "_claude/builds/notes/"
DEFAULT = LINE_FILES[1]   # where a notes file's text under no heading goes
TRACKER = "framework/cli/tracker.mjs"
TRACKER_ENV = {"AXF_DATA_DIR": "off", "AXF_BUILD_PROFILE": "main-framework"}   # the checkout's own data, as CI reads it
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
HEAD_RE = re.compile(r"^\s*##\s+`?([^`\n]+?)`?\s*$")
ALIASES = {"threads": LINE_FILES[0], "threads.md": LINE_FILES[0], "status": LINE_FILES[1], "status.md": LINE_FILES[1],
           "decisions": LINE_FILES[2], "decisions.md": LINE_FILES[2]}


def _clean(path: Any) -> str:
    return str(path or "").strip().removeprefix("./")


def is_notes(path: Any) -> bool:
    """A bookkeeping path: one of the shared line files, the generated tracker, anything under changes/ or sessions/,
    or a step's notes file. Never a clash, never a file outside a step's list."""
    p = _clean(path)
    return p in LINE_FILES or p in GENERATED or any(p.startswith(d) or p + "/" == d for d in (*OWN_NAMED, NOTES_DIR))


def strip(files: Any) -> tuple[list[str], list[str]]:
    """A file list → (what is left, the bookkeeping paths taken out)."""
    kept: list[str] = []
    out: list[str] = []
    for f in files or []:
        (out if is_notes(f) else kept).append(f)
    return kept, out


def note_file(bid: str, step_id: str) -> str:
    """A step's own notes file, repo-relative: named after the build and the step."""
    if not ID_RE.match(bid or "") or not ID_RE.match(step_id or ""):
        raise ValueError("a build id and a step id (letters, digits, . _ -) are required")
    return f"{NOTES_DIR}{bid}/{step_id}.md"


BRIEF_MARK = "Status and notes go in this step's own file"


def brief(bid: str, step_id: str) -> str:
    """What a step's brief says about bookkeeping (launcher.with_notes adds it to every step's brief)."""
    return (f"{BRIEF_MARK}: `{note_file(bid, step_id)}`. Do not edit `_claude/THREADS.md`, `_claude/memory/STATUS.md` or "
            "`_claude/memory/decisions.md` (other steps are running beside you in this worktree). Write the lines you would "
            "have added there in that one file, exactly as they should read, under one heading line per shared file:\n\n"
            "    ## _claude/memory/STATUS.md\n    <your lines>\n\n    ## _claude/memory/decisions.md\n    <your lines>\n\n"
            "    ## _claude/THREADS.md\n    <your lines>\n\n"
            "(no indent and no code fence in the file itself; lines under no heading go to STATUS.md). Leave out a heading "
            "you have nothing for. If the file is "
            "already there (this step ran before), replace what it says, do not add to it. When the build's steps are "
            "brought together the pipeline adds every step's lines to the end of the shared files, in step order, and "
            "makes `tracker.json` again, so never commit `tracker.json` by hand. This file is always allowed, whatever "
            "the file list above says; leave other steps' files in that folder alone. Reports and pictures keep their "
            "own names as before.")


def target_of(heading: str) -> str:
    """The shared file a `## …` heading names (its path, or THREADS / STATUS / decisions), or ''."""
    h = _clean(heading).strip("`'\" :")
    if h in LINE_FILES:
        return h
    return ALIASES.get(h.rsplit("/", 1)[-1].lower(), "")


def parse(text: str) -> tuple[dict[str, str], str]:
    """A notes file → ({shared file: its lines}, the text before the first heading that names a shared file). A `##`
    line that names no shared file is part of the lines around it."""
    parts: dict[str, list[str]] = {}
    loose: list[str] = []
    cur: list[str] = loose
    for line in str(text or "").splitlines():
        m = HEAD_RE.match(line)
        t = target_of(m.group(1)) if m else ""
        if t:
            cur = parts.setdefault(t, [])
            if cur:
                cur.append("")
            continue
        cur.append(line)
    return {t: b for t, ls in parts.items() if (b := "\n".join(ls).strip("\n"))}, "\n".join(loose).strip()


def holds(text: str, block: str) -> bool:
    """Whether a file already holds a block: the block's lines, whole and in a row (space at line ends aside)."""
    want = [x.rstrip() for x in block.strip("\n").splitlines()]
    have = [x.rstrip() for x in text.splitlines()]
    return bool(want) and any(have[i:i + len(want)] == want for i in range(len(have) - len(want) + 1))


def add_lines(text: str, block: str) -> tuple[str, bool]:
    """A shared file's text with a block added at its end, one empty line before it: (new text, added). A block the
    file already holds (the same whole lines in a row) is not added again."""
    if not block.strip() or holds(text, block):
        return text, False
    return (text.rstrip("\n") + "\n\n" if text.strip() else "") + block.strip("\n") + "\n", True


def files_of(wt: Path, item: dict[str, Any]) -> list[tuple[str, Path]]:
    """A build's notes files in the worktree, in the order they are brought together: the plan's steps in order, then
    any other file in the build's notes folder (a fix run's, say) by name. → [(step id or file stem, path)]"""
    d = Path(wt) / NOTES_DIR / str(item.get("id") or "")
    if not ID_RE.match(str(item.get("id") or "")) or not d.is_dir():
        return []
    order = [str(s.get("id")) for s in item.get("steps") or []]
    have = {f.stem: f for f in sorted(d.glob("*.md")) if f.is_file()}
    return [(sid, have[sid]) for sid in order if sid in have] + [(k, f) for k, f in have.items() if k not in order]


def remake_tracker(wt: Path) -> str:
    """Make tracker.json again from the checkout's own catalog when it no longer matches (framework/cli/tracker.mjs, the
    command CI checks with). → 'in step' | 'made again' | why it could not be ('' = no tracker in this checkout)."""
    wt = Path(wt)
    if not (wt / GENERATED[0]).is_file() or not (wt / TRACKER).is_file():
        return ""
    node = shutil.which("node")
    if not node:
        return "node is not here: tracker.json was left as it is"
    env = {**os.environ, **TRACKER_ENV}
    try:
        if subprocess.run([node, TRACKER, "--check"], cwd=wt, env=env, capture_output=True, text=True, timeout=120).returncode == 0:
            return "in step"
        r = subprocess.run([node, TRACKER], cwd=wt, env=env, capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.SubprocessError) as e:
        return f"tracker.mjs could not run: {str(e)[:160]}"
    return "made again" if r.returncode == 0 else f"tracker.mjs failed: {' '.join((r.stderr or r.stdout).split())[-160:]}"


def fold(wt: Path, item: dict[str, Any], tracker: bool = True) -> dict[str, Any]:
    """Bring a build's notes together in its worktree, once: every step's lines go to the end of the shared files in
    step order, the notes files are removed, tracker.json is made again. Nothing is committed here (the PR's commit
    takes it). Safe to run again: a second run finds no notes file, and lines a shared file already holds are not added
    twice. → {added: [{step, file, lines}], twice: [{step, file}], kept: [{step, file, why}] (a notes file that could
    not be read stays where it is), tracker, note}"""
    wt = Path(wt)
    added: list[dict[str, Any]] = []
    twice: list[dict[str, Any]] = []
    kept: list[dict[str, Any]] = []
    for sid, f in files_of(wt, item):
        rel = str(f.relative_to(wt))
        try:
            parts, loose = parse(f.read_text(errors="replace"))
        except OSError as e:
            kept.append({"step": sid, "file": rel, "why": f"could not be read: {str(e)[:120]}"})
            continue
        if loose:   # text under no heading is never lost: it is status, the log of what was built
            parts[DEFAULT] = loose + ("\n\n" + parts[DEFAULT] if parts.get(DEFAULT) else "")
        for target in LINE_FILES:   # always the same order of shared files, whatever order a step wrote its headings in
            block = parts.get(target)
            if not block:
                continue
            at = wt / target
            at.parent.mkdir(parents=True, exist_ok=True)
            text, did = add_lines(at.read_text(errors="replace") if at.is_file() else "", block)
            if did:
                at.write_text(text)
                added.append({"step": sid, "file": target, "lines": len(block.splitlines())})
            else:
                twice.append({"step": sid, "file": target})
        f.unlink()
    d = wt / NOTES_DIR / str(item.get("id") or "")
    for x in (d, d.parent):   # the build's folder, then the notes folder, when nothing is left in them
        try:
            x.rmdir()
        except OSError:
            break
    made = remake_tracker(wt) if tracker else ""
    steps = len({a["step"] for a in added})
    note = (f"notes of {steps} step{'' if steps == 1 else 's'} added to {len({a['file'] for a in added})} shared file"
            f"{'' if len({a['file'] for a in added}) == 1 else 's'}" if added else "no notes to bring together")
    if twice:
        note += f"; {len(twice)} already there, not added twice"
    if kept:
        note += f"; {len(kept)} notes file{'' if len(kept) == 1 else 's'} kept ({kept[0]['why']})"
    if made and made != "in step":
        note += f"; tracker.json: {made}"
    return {"added": added, "twice": twice, "kept": kept, "tracker": made, "note": note}
