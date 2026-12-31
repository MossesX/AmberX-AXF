"""Quick checks on our server before the PR, with small things put right by themselves (build p-a22af5e9, Dec 31 2026).

On Dec 31 seven lines of notes without a marker cost a whole second round on GitHub. So before a build's PR is opened
the quick checks (rules, notes, names, plugin check) run here, side by side, in under a minute, and what they find
that is only a missing marker or a list to make again is put right by itself and committed. Nothing else is ever
changed by itself: it is reported. No check is dropped or made weaker: the same checks still run on GitHub.

- `quick_checks(repo_root)`  the quick checks, read from CI as it is: the jobs the workflow's sweep runs
                             (`.github/workflows/android.yml`, `ci-scope.mjs run --job <job>`) and, from the registry
                             those jobs run (`framework/cli/ci-checks.mjs`, with `ci-checks.d/`), every check whose own
                             command is a rules, notes, names or plugin check. The commands are the registry's, never a
                             copy: [{"id", "group", "run"}].
- `run(worktree, limit_seconds=60, checks=None)`  runs them side by side within the limit; a check still running at
                             the limit is ended (its whole process group) and reported in "left". Returns
                             {"ok", "seconds", "fixed", "left": [{"check", "out"}], "checks", "rerun"}.
- `put_right(worktree, finding)`  only a missing marker on lines of notes and a list to make again; returns
                             {"fixed": [plain lines], "files": [paths changed]} or None when it is neither.

A check's command is run as CI runs it (`bash -eo pipefail`, repo root). A line `for f in $(LIST); do BODY; done` is
split into one part per item (the same BODY, `f` set), run side by side: the same commands, and any red part makes the
whole check red. A finding that was put right is run once more (only the checks that were red), then committed with a
plain message naming what was put right; only the files the fix changed are committed (other steps share the folder).

drive.py calls `run` (a later step). CLI: `python3 host/precheck.py [worktree] [--limit 60] [--list]`.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

LIMIT = 60                      # seconds for all the quick checks together (Brett, Dec 31 2026)
WORKFLOW = ".github/workflows/android.yml"
REGISTRY = "framework/cli/ci-checks.mjs"
NOTES_DIR = "_claude/"          # lines of notes: the Claude files' markdown (STATUS.md, decisions.md, THREADS.md, ...)
OLD_PLUGINS = "console-web/plugins/"
PIPELINE_LISTS = "apps/devconsole/plugins/pipeline/host/lists.py"

# Which registry checks are quick checks, by the command they run (so a renamed id never drops one).
GROUPS: list[tuple[str, re.Pattern]] = [
    ("rules", re.compile(r"framework/core/rules-checks\.mjs run |framework/spec/check-framework-rules\.mjs")),
    ("notes", re.compile(r"framework/cli/plugin-lifecycle\.mjs check")),
    ("names", re.compile(r"framework/cli/plugin-instances\.mjs check|framework/spec/check-plugin-own-folder\.mjs")),
    ("plugin", re.compile(r"framework/cli/plugins\.mjs --check|plugins/pipeline/host/lists\.py")),
]

# A list to make again: the check's command → the list's own make command (only when the file is there).
# tracker.json is never in here: the pipeline makes it when it brings the steps together.
LIST_MAKERS: list[tuple[re.Pattern, str, str]] = [
    (re.compile(r"plugins/pipeline/host/lists\.py"), PIPELINE_LISTS, f"python3 {PIPELINE_LISTS} --write"),
]

FOR_RE = re.compile(r"^for (\w+) in \$\((.+)\); do (.+); done\s*(#.*)?$")
STALE_RE = re.compile(r"^\s*stale reference (.+?):(\d+): (.*)$")
FOLDER_RE = re.compile(r"^✗ ([\w.-]+):\s*$")


# ---------------------------------------------------------------------------------------------------------- the checks

def workflow_jobs(repo_root: str | Path) -> list[str]:
    """The registry jobs the CI workflow's sweep runs (`ci-scope.mjs run --job <job>`), in the workflow's order."""
    text = (Path(repo_root) / WORKFLOW).read_text(encoding="utf-8")
    jobs: list[str] = []
    for m in re.finditer(r"ci-scope\.mjs run --job (\w+)", text):
        if m.group(1) not in jobs:
            jobs.append(m.group(1))
    return jobs


def registry(repo_root: str | Path) -> list[dict[str, Any]]:
    """Every check of the registry CI runs (the list and ci-checks.d/), read by node from the module itself."""
    root = Path(repo_root).resolve()
    src = ("import(process.argv[1]).then(m => { const c = m.CHECKS || m.default || [];"
           " process.stdout.write(JSON.stringify(c.map(x => ({ id: x.id, job: x.job, run: x.run, always: !!x.always })))) })")
    url = (root / REGISTRY).as_uri()
    r = subprocess.run(["node", "--input-type=module", "-e", src, url], cwd=root, capture_output=True, text=True, timeout=30)
    if r.returncode != 0:
        raise RuntimeError(f"could not read {REGISTRY}: {(r.stderr or r.stdout).strip()[:300]}")
    return json.loads(r.stdout or "[]")


def group_of(run_text: str) -> str | None:
    for name, pat in GROUPS:
        if pat.search(run_text or ""):
            return name
    return None


def quick_checks(repo_root: str | Path) -> list[dict[str, str]]:
    """The quick checks (rules, notes, names, plugin check) exactly as CI runs them: [{"id", "group", "run"}]."""
    jobs = set(workflow_jobs(repo_root))
    out = []
    for c in registry(repo_root):
        g = group_of(c.get("run") or "")
        if g and c.get("job") in jobs:
            out.append({"id": c["id"], "group": g, "run": c["run"]})
    return out


# ------------------------------------------------------------------------------------------------------------ running

def parts_of(check: dict[str, str], cwd: Path, deadline: float) -> list[str]:
    """The check's command as side-by-side parts. Plain lines stay one part together (in order, as CI runs them);
    a `for x in $(LIST); do BODY; done` line becomes one part per item. `set -e` lines are dropped (each part runs
    under `bash -eo pipefail` anyway)."""
    plain: list[str] = []
    loops: list[str] = []
    for line in (check.get("run") or "").split("\n"):
        s = line.strip()
        if not s or s in ("set -e", "set -eo pipefail"):
            continue
        m = FOR_RE.match(s)
        if not m:
            plain.append(line)
            continue
        var, list_cmd, body = m.group(1), m.group(2), m.group(3)
        left = max(1.0, deadline - time.monotonic())
        r = subprocess.run(["bash", "-eo", "pipefail", "-c", list_cmd], cwd=cwd, capture_output=True, text=True, timeout=left)
        if r.returncode != 0:      # the list itself failed: run the line whole so the failure shows as CI shows it
            loops.append(s)
            continue
        for item in r.stdout.split():
            loops.append(f"{var}={shlex.quote(item)}; {body}")
    return (["\n".join(plain)] if plain else []) + loops


def _end_group(proc: subprocess.Popen) -> None:
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        return
    try:
        proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
        proc.wait()


def _run_checks(checks: list[dict[str, str]], cwd: Path, limit_seconds: float, width: int | None = None) -> dict[str, dict[str, Any]]:
    """Run every check's parts side by side, all ended at the limit. {id: {"ok", "out", "ended"}}."""
    start = time.monotonic()
    deadline = start + limit_seconds
    width = width or max(4, os.cpu_count() or 4)
    singles: list[tuple[str, str]] = []
    loops: list[tuple[str, str]] = []
    res: dict[str, dict[str, Any]] = {}
    pending: dict[str, int] = {}
    for c in checks:
        res[c["id"]] = {"ok": True, "out": [], "ended": False, "seconds": 0.0}
        try:
            ps = parts_of(c, cwd, deadline)
        except subprocess.TimeoutExpired:
            res[c["id"]].update(ok=False, ended=True)
            res[c["id"]]["out"].append("its list of parts was still being read at the limit")
            continue
        pending[c["id"]] = len(ps)
        # a check of one part starts first; the many small parts of a loop fill the slots after
        (singles if len(ps) == 1 else loops).extend((c["id"], p) for p in ps)
    queue = singles + loops
    running: list[tuple[str, subprocess.Popen, Any]] = []
    while queue or running:
        while queue and len(running) < width and time.monotonic() < deadline:
            cid, part = queue.pop(0)
            log = _tmp()
            proc = subprocess.Popen(["bash", "-eo", "pipefail", "-c", part], cwd=cwd, stdout=log, stderr=subprocess.STDOUT,
                                    stdin=subprocess.DEVNULL, start_new_session=True)
            running.append((cid, proc, log))
        if time.monotonic() >= deadline:
            for cid, proc, log in running:
                _end_group(proc)
                res[cid]["seconds"] = round(time.monotonic() - start, 2)
                r = res[cid]
                r.update(ok=False, ended=True)
                r["out"].append(_read(log) + f"\n(ended: still running at the {limit_seconds:g} s limit)")
            running = []
            for cid, _ in queue:
                res[cid].update(ok=False, ended=True)
            if queue:
                for cid in {c for c, _ in queue}:
                    res[cid]["out"].append(f"(not started: the {limit_seconds:g} s limit was reached)")
            queue = []
            break
        still = []
        for cid, proc, log in running:
            if proc.poll() is None:
                still.append((cid, proc, log))
                continue
            if proc.returncode != 0:
                res[cid]["ok"] = False
                res[cid]["out"].append(_read(log))
            log.close()
            pending[cid] -= 1
            if not pending[cid]:
                res[cid]["seconds"] = round(time.monotonic() - start, 2)
        running = still
        if running:
            time.sleep(0.05)
    for r in res.values():
        r["out"] = "\n".join(x for x in r["out"] if x).strip()
    return res


def _tmp():
    import tempfile
    return tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace")


def _read(f) -> str:
    try:
        f.flush()
        f.seek(0)
        return f.read()[-20000:]
    except (OSError, ValueError):
        return ""


# --------------------------------------------------------------------------------------------------------- putting right

def marker_for(folder: str) -> str:
    """The marker the notes check (plugin-lifecycle.mjs) takes on a line that names the new console's plugin of the
    same folder name as one of the old console's: `axf-not-plugin:<folder>`, in an HTML comment."""
    return f"<!-- axf-not-plugin:{folder} (the new console's own plugin folder) -->"


def stale_lines(out: str) -> list[tuple[str, str, int, str]]:
    """(folder, file, line, text) for every stale reference the notes check printed."""
    found, folder = [], None
    for line in (out or "").split("\n"):
        m = FOLDER_RE.match(line.strip())
        if m:
            folder = m.group(1)
            continue
        m = STALE_RE.match(line)
        if m and folder:
            found.append((folder, m.group(1), int(m.group(2)), m.group(3)))
    return found


def _is_notes(path: str) -> bool:
    return path.startswith(NOTES_DIR) and path.endswith(".md")


def _put_markers(wt: Path, out: str) -> dict[str, Any] | None:
    found = stale_lines(out)
    if not found or any(not _is_notes(f) or f"{OLD_PLUGINS}{folder}" in t or f"axf-plugin:{folder}" in t
                        for folder, f, _, t in found):
        return None                # a stale line in code, or one that really names the old console's plugin: reported
    edits: dict[str, list[str]] = {}
    changed = False
    for folder, f, n, text in found:
        lines = edits.setdefault(f, (wt / f).read_text(encoding="utf-8").split("\n"))
        if n < 1 or n > len(lines) or not lines[n - 1].strip().startswith(text.strip()[:150]):
            return None            # the file moved under us: change nothing
        mk = marker_for(folder)
        if mk not in lines[n - 1]:
            lines[n - 1] = lines[n - 1].rstrip() + " " + mk
            changed = True
    if not changed:
        return None                # marked already and still red: not a missing marker
    for f, lines in edits.items():
        (wt / f).write_text("\n".join(lines), encoding="utf-8")
    by_file: dict[str, int] = {}
    for _, f, _, _ in found:
        by_file[f] = by_file.get(f, 0) + 1
    return {"fixed": [f"marker axf-not-plugin added to {k} line{'s' if k != 1 else ''} of notes in {f}" for f, k in by_file.items()],
            "files": sorted(edits)}


def _changed(wt: Path) -> set[str]:
    r = subprocess.run(["git", "status", "--porcelain", "-uall"], cwd=wt, capture_output=True, text=True)
    return {ln[3:].split(" -> ")[-1] for ln in r.stdout.splitlines() if len(ln) > 3}


def _diff_of(wt: Path, paths: set[str]) -> dict[str, str]:
    out = {}
    for p in paths:
        try:
            out[p] = (wt / p).read_text(encoding="utf-8", errors="replace")
        except OSError:
            out[p] = ""
    return out


def _make_list(wt: Path, run_text: str) -> dict[str, Any] | None:
    for pat, needs, cmd in LIST_MAKERS:
        if not pat.search(run_text or "") or not (wt / needs).is_file():
            continue
        before = _changed(wt)
        snap = _diff_of(wt, before)
        r = subprocess.run(["bash", "-eo", "pipefail", "-c", cmd], cwd=wt, capture_output=True, text=True, timeout=LIMIT)
        if r.returncode != 0:
            return None
        after = _changed(wt)
        files = sorted((after - before) | {p for p in before & after if _diff_of(wt, {p})[p] != snap.get(p)})
        files = [f for f in files if f != "tracker.json"]
        return {"fixed": [f"list made again: {cmd}" + (f" ({', '.join(files)})" if files else "")], "files": files}
    return None


def put_right(worktree: str | Path, finding: dict[str, Any], run_text: str = "") -> dict[str, Any] | None:
    """Put right a finding that is only a missing marker on lines of notes, or a list to make again (its own make
    command). Anything else is never changed: None. `run_text` is the check's command (to know its list's maker)."""
    wt = Path(worktree)
    out = finding.get("out") or ""
    if finding.get("ended"):
        return None
    if group_of(run_text) == "notes" or STALE_RE.search(out):
        r = _put_markers(wt, out)
        if r:
            return r
    return _make_list(wt, run_text)


def _commit(wt: Path, files: list[str], fixed: list[str]) -> bool:
    if not files:
        return False
    subprocess.run(["git", "add", "--", *files], cwd=wt, capture_output=True)
    msg = "Quick checks: put right before the PR\n\n" + "\n".join(f"- {x}" for x in fixed)
    r = subprocess.run(["git", "commit", "-q", "-m", msg, "--", *files], cwd=wt, capture_output=True, text=True)
    return r.returncode == 0


def run(worktree: str | Path, limit_seconds: float = LIMIT, checks: list[dict[str, str]] | None = None) -> dict[str, Any]:
    """Run the quick checks, put right what is only a marker or a list, run the red ones once more, commit the fix."""
    wt = Path(worktree).resolve()
    start = time.monotonic()
    checks = quick_checks(wt) if checks is None else checks
    by_id = {c["id"]: c for c in checks}
    res = _run_checks(checks, wt, limit_seconds)
    fixed: list[str] = []
    files: list[str] = []
    retry: list[str] = []
    for cid, r in res.items():
        if r["ok"]:
            continue
        done = put_right(wt, {"check": cid, "out": r["out"], "ended": r["ended"]}, by_id[cid].get("run", ""))
        if done and done.get("files"):
            fixed += done["fixed"]
            files += [f for f in done["files"] if f not in files]
            retry.append(cid)
    rerun: list[str] = []
    # the notes check stops at the first folder with a stale line: run it again while each round puts more right
    while retry:
        left = limit_seconds - (time.monotonic() - start)
        if left <= 0:
            for cid in retry:
                res[cid].update(ok=False, ended=True, out=res[cid]["out"] + "\n(not run again: the limit was reached)")
            break
        again = _run_checks([by_id[c] for c in retry], wt, left)
        rerun += [c for c in retry if c not in rerun]
        retry = []
        for cid, r in again.items():
            res[cid] = r
            if r["ok"]:
                continue
            done = put_right(wt, {"check": cid, "out": r["out"], "ended": r["ended"]}, by_id[cid].get("run", ""))
            if done and done.get("files"):
                fixed += [x for x in done["fixed"] if x not in fixed]
                files += [f for f in done["files"] if f not in files]
                retry.append(cid)
    committed = _commit(wt, files, fixed)
    left_list = [{"check": cid, "out": r["out"]} for cid, r in res.items() if not r["ok"]]
    return {"ok": not left_list, "seconds": round(time.monotonic() - start, 2), "fixed": fixed, "left": left_list,
            "checks": [c["id"] for c in checks], "times": {cid: r.get("seconds", 0.0) for cid, r in res.items()}, "rerun": rerun, "committed": committed}


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    limit = LIMIT
    if "--limit" in args:
        i = args.index("--limit")
        limit = float(args[i + 1])
        del args[i:i + 2]
    listing = "--list" in args
    args = [a for a in args if a != "--list"]
    wt = Path(args[0] if args else ".").resolve()
    if listing:
        for c in quick_checks(wt):
            print(f"{c['group']:7} {c['id']}")
        return 0
    r = run(wt, limit)
    print(json.dumps(r, indent=2))
    return 0 if r["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
