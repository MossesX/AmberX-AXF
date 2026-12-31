#!/usr/bin/env python3
"""Pick which CI checks run again after a fix, and which keep their last result.

    python3 scripts/ci/checks_select.py --changed <file with one changed path per line> \
        [--red <check names, comma separated>] [--all]

prints one JSON object: {"run": [check names], "keep": [check names], "why": {name: one line}}.

A check is one step of the CI workflow (.github/workflows/android.yml) that runs a command: its `name:`, or, for a
step without one, "<job>: <command>" (the first line of its `run:`, comment cut off). Steps that only report a
failure (`if: failure()`) and the close-ci-errors job are not checks. The table scripts/ci/checks.json says, for every
check, which paths it reads (glob patterns: `*` within one folder, `**` across folders, a pattern ending in `/` is a
whole folder).

Rules:
  - a check runs when a changed path matches what it reads, or when it is named in --red;
  - a check whose patterns are not known (no table line, or "reads": null) reads everything and always runs;
  - --all, or no --changed, runs every check;
  - a change to the workflow, to scripts/ci or to a lock file runs every check;
  - every other check keeps its result: it is green only if its kept result is green (see needed_green).

needed_green(all_checks, kept_results, run_results) is True only when every check is green, by a new result or a
kept one; one red result anywhere is red for the whole.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TABLE = ROOT / "scripts" / "ci" / "checks.json"
WORKFLOW = ROOT / ".github" / "workflows" / "android.yml"

# Paths whose change runs every check: CI itself, this selector and its table, and every lock file.
RUN_ALL = (
    ".github/workflows/**",
    "scripts/ci/**",
    "**/package-lock.json",
    "**/npm-shrinkwrap.json",
    "**/yarn.lock",
    "**/pnpm-lock.yaml",
    "**/poetry.lock",
    "**/Pipfile.lock",
    "**/uv.lock",
    "**/*.lockfile",
    "**/gradle.lockfile",
    "**/axf.lock.json",
)

GREEN = {"pass", "passed", "green", "success", "ok"}

# How the table writes the console plugins folder (the same tag as check_list.py's lists).
PLUGINS = "apps/console-web/plugins"
PLUGINS_TAG = "<console-plugins>"


# ---------------------------------------------------------------- patterns

def _glob_re(pattern: str) -> re.Pattern:
    p = pattern.strip().lstrip("./") if pattern.startswith("./") else pattern.strip()
    if p.endswith("/"):
        p += "**"
    out, i = "", 0
    while i < len(p):
        c = p[i]
        if p.startswith("**/", i):
            out += "(?:.*/)?"
            i += 3
        elif p.startswith("**", i):
            out += ".*"
            i += 2
        elif c == "*":
            out += "[^/]*"
            i += 1
        elif c == "?":
            out += "[^/]"
            i += 1
        else:
            out += re.escape(c)
            i += 1
    return re.compile(out + r"\Z")


_CACHE: dict[str, re.Pattern] = {}


def matches(path: str, pattern: str) -> bool:
    r = _CACHE.get(pattern)
    if r is None:
        r = _CACHE[pattern] = _glob_re(pattern)
    return bool(r.match(path))


def reads_path(path: str, patterns) -> str | None:
    """The pattern that makes `path` read by a check, else None. Patterns are taken in order and the last one that
    matches wins; a pattern starting with `!` takes the path out again (as in .gitignore)."""
    hit = None
    for pat in patterns:
        neg = pat.startswith("!")
        if matches(path, pat[1:] if neg else pat):
            hit = None if neg else pat
    return hit


def first_match(paths, patterns):
    """(path, pattern) of the first changed path the patterns read, else None."""
    for f in paths:
        pat = reads_path(f, patterns)
        if pat:
            return f, pat
    return None


def clean(path: str) -> str:
    p = str(path or "").strip().replace("\\", "/")
    while p.startswith("./"):
        p = p[2:]
    return p


# ---------------------------------------------------------------- the workflow's checks

def workflow_checks(workflow: Path = WORKFLOW) -> list[str]:
    """Every check name of the CI workflow, in order (read line by line; the file is plain block YAML)."""
    lines = workflow.read_text(encoding="utf-8").splitlines()
    names: list[str] = []
    in_jobs = False
    job = None
    step: dict | None = None
    block_key = None          # a `run: |` block is being skipped
    block_indent = 0

    def flush():
        if step and job and job != "close-ci-errors" and "run" in step and "failure()" not in step.get("if", ""):
            names.append(step["name"] or f"{job}: {step['run']}")

    for raw in lines:
        if block_key is not None:
            if raw.strip() == "" or (len(raw) - len(raw.lstrip(" "))) > block_indent:
                continue
            block_key = None
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        indent = len(raw) - len(raw.lstrip(" "))
        text = raw.strip()
        if indent == 0:
            flush(); step = None
            in_jobs = text.startswith("jobs:")
            continue
        if not in_jobs:
            continue
        if indent == 2 and re.match(r"^[A-Za-z0-9_-]+:\s*$", text):
            flush(); step = None
            job = text[:-1].strip()
            continue
        if indent == 6 and text.startswith("- "):
            flush()
            step = {"name": "", "if": ""}
            text = text[2:].strip()
            indent = 8
        if step is None or indent != 8:
            continue
        m = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", text)
        if not m:
            continue
        key, val = m.group(1), m.group(2)
        if val in ("|", ">", "|-", ">-"):
            block_key, block_indent = key, 8
            if key == "run":
                step["run"] = "(script)"
            continue
        if key == "name":
            step["name"] = _strip_comment(val).strip().strip("'\"")
        elif key == "if":
            step["if"] = val
        elif key == "run":
            step["run"] = " ".join(_strip_comment(val).split())
    flush()
    # a script step without a name would be "(script)"; name it by its job and place so it stays unique
    seen: dict[str, int] = {}
    out = []
    for n in names:
        seen[n] = seen.get(n, 0) + 1
        out.append(n if seen[n] == 1 else f"{n} #{seen[n]}")
    return out


def _strip_comment(val: str) -> str:
    """Cut a trailing YAML comment (' #' outside quotes and ${{ }})."""
    q = None
    depth = 0
    for i, c in enumerate(val):
        if q:
            if c == q:
                q = None
        elif c in "'\"":
            q = c
        elif val.startswith("${{", i):
            depth += 1
        elif val.startswith("}}", i) and depth:
            depth -= 1
        elif c == "#" and depth == 0 and (i == 0 or val[i - 1] in " \t"):
            return val[:i].rstrip()
    return val


# ---------------------------------------------------------------- the table

def untag(text: str) -> str:
    """The table writes console plugin paths as <console-plugins>/<folder>/… (as check_list.py does), so a plugin's
    lifecycle scan does not take a line of the table for a reference its uninstall must remove; read them back here."""
    return text.replace(f"{PLUGINS_TAG}/", f"{PLUGINS}/")


def load_table(path: Path = TABLE) -> dict[str, list[str] | None]:
    """{check name: reads patterns, or None when not known}."""
    data = json.loads(untag(path.read_text(encoding="utf-8")))
    groups = data.get("groups", {})

    def expand(pats, depth=0):
        out = []
        for p in pats:
            neg = p.startswith("!")
            body = p[1:] if neg else p
            if body.startswith("@"):
                if depth > 8 or body[1:] not in groups:
                    raise ValueError(f"scripts/ci/checks.json: unknown group {body}")
                out += [("!" + q if neg and not q.startswith("!") else q) for q in expand(groups[body[1:]], depth + 1)]
            else:
                out.append(p)
        return out

    out: dict[str, list[str] | None] = {}
    for c in data.get("checks", []):
        reads = c.get("reads")
        out[c["name"]] = expand(reads) if isinstance(reads, list) and reads else None
    return out


# ---------------------------------------------------------------- selection

def select(changed, red=(), run_all=False, table=None, checks=None) -> dict:
    """{"run": [...], "keep": [...], "why": {...}} for a change.

    changed: list of changed paths, or None (= not known: run every check). table: {name: patterns | None}.
    checks: every check name (default: the table's and the workflow's, so a check missing from the table runs)."""
    table = load_table() if table is None else table
    if checks is None:
        checks = list(table)
        try:
            checks += [n for n in workflow_checks() if n not in table]
        except OSError:
            pass
    red = [r.strip() for r in red if r and r.strip()]
    checks = list(dict.fromkeys(list(checks) + [r for r in red if r not in checks]))
    paths = None if changed is None else [p for p in (clean(x) for x in changed) if p]

    everything = None
    if run_all:
        everything = "--all: every check runs"
    elif paths is None:
        everything = "no changed-file list: every check runs"
    else:
        hit = first_match(paths, RUN_ALL)
        if hit:
            everything = f"{hit[0]} changed (CI itself, scripts/ci or a lock file): every check runs"

    run, keep, why = [], [], {}
    for name in checks:
        if everything:
            run.append(name); why[name] = everything
            continue
        if name in red:
            run.append(name); why[name] = "was red: runs again"
            continue
        if name not in table:
            run.append(name); why[name] = "not in scripts/ci/checks.json: what it reads is not known, so it runs"
            continue
        reads = table[name]
        if reads is None:
            run.append(name); why[name] = "what it reads is not known: it runs"
            continue
        hit = first_match(paths, reads)
        if hit:
            run.append(name); why[name] = f"reads {hit[1]}: {hit[0]} changed"
        else:
            keep.append(name); why[name] = "nothing it reads changed: keeps its result"
    return {"run": run, "keep": keep, "why": why}


def _green(v) -> bool:
    if v is True:
        return True
    if isinstance(v, dict):
        v = v.get("state", v.get("result", v.get("conclusion")))
    return isinstance(v, str) and v.strip().lower() in GREEN


def needed_green(all_checks, kept_results, run_results) -> bool:
    """True only when every check is green, by a new result (run_results) or, for one that did not run, a kept one.
    A red result in this run is red for the whole, and a check with no result at all is not green."""
    kept_results = kept_results or {}
    run_results = run_results or {}
    if any(not _green(v) for v in run_results.values()):
        return False
    for name in all_checks:
        if name in run_results:
            continue
        if name not in kept_results or not _green(kept_results[name]):
            return False
    return True


# ---------------------------------------------------------------- command line

def _safe_workflow_checks() -> list[str]:
    try:
        return workflow_checks()
    except OSError:
        return []


def split_names(text: str, known) -> list[str]:
    """Split a comma separated list of check names. Many names hold commas themselves ("Python API + MCP smoke
    (health, libraries, …)"), so at each place the longest known name followed by a comma or the end is taken first;
    anything else runs up to the next comma."""
    known = sorted({k for k in known if k}, key=len, reverse=True)
    out, i, s = [], 0, text
    while i < len(s):
        while i < len(s) and s[i] in ", ":
            i += 1
        if i >= len(s):
            break
        hit = next((k for k in known if s.startswith(k, i) and (i + len(k) == len(s) or s[i + len(k)] == ",")), None)
        if hit is None:
            j = s.find(",", i)
            hit = s[i:] if j < 0 else s[i:j]
        out.append(hit.strip())
        i += len(hit)
    return [x for x in out if x]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Pick which CI checks run again after a fix.")
    ap.add_argument("--changed", help="file with one changed path per line")
    ap.add_argument("--red", default="", help="check names that were red, comma separated")
    ap.add_argument("--all", action="store_true", help="run every check")
    a = ap.parse_args(argv)
    changed = None
    if a.changed:
        changed = Path(a.changed).read_text(encoding="utf-8").splitlines()
    red = split_names(a.red, known=list(load_table()) + _safe_workflow_checks()) if a.red else []
    json.dump(select(changed, red=red, run_all=a.all), sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
