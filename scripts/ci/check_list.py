#!/usr/bin/env python3
"""The CI workflow's parts: what every part runs, what the whole run must still check, and the gathering rule.

.github/workflows/android.yml cuts the old console job into jobs that run side by side (build p-a22af5e9): the console
build, Theme swap in four parts, the web and Python checks in two, the console plugins' tests in three, and the library
templates + API smoke. This script is the glue those jobs call; plain Python 3, no packages.

  python3 scripts/ci/check_list.py commands [<workflow>]      every check command a workflow runs (one per line)
  python3 scripts/ci/check_list.py compare [<workflow>]       every command of checks_before.json is still run, same flags
  python3 scripts/ci/check_list.py before [<workflow>]        write checks_before.json from a workflow (the old one)
  python3 scripts/ci/check_list.py gather                     the gathering job: NEEDS = toJSON(needs); a red or stopped part fails
  python3 scripts/ci/check_list.py pick <check>               run=true|false for a part (RUN = checks-select's run list)
  python3 scripts/ci/check_list.py select --ref <b> --run-id <id>   checks-select: run=<JSON list> (never fails: ["*"] on doubt)
  python3 scripts/ci/check_list.py part --suite <s> --parts N --index I --picked "<ids>|*"   this part's share, space separated
  python3 scripts/ci/check_list.py cover                      every item of each suite is in exactly one part

A check command is a line of a step's `run:` that starts a program that checks something (node, npx, python, python3,
gradle, pytest, npm run / npm test), with its working directory; install and plumbing commands (npm ci, pip install,
playwright install, cp, rm, sed, gh) are not checks. Values that come from the workflow (`${{ … }}`, `$VAR`) compare as
<value>, so a command keeps its flags when its argument moves from an output to a variable.
"""
from __future__ import annotations

import hashlib
import json
import os
import posixpath
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
WORKFLOW = ROOT / ".github/workflows/android.yml"
BEFORE = HERE / "checks_before.json"

# The suites the workflow cuts into parts, and how many parts each has there (the matrix sizes).
SUITES = {"theme-swap": 4, "web-python": 2, "plugins": 3}
# The checks checks-select can keep: each is the word in brackets at the end of its jobs' names.
GATED = ("console-build", "theme-swap", "web-python", "plugins", "console-api")

# Console plugin paths are written as <console-plugins>/<folder>/… in the lists, so a plugin's lifecycle scan does not
# take a recorded command for a reference that its uninstall must remove.
PLUGINS = "apps/console-web/plugins"
PLUGINS_TAG = "<console-plugins>"
CHECK_PROGRAMS = {"node", "npx", "python", "python3", "gradle", "pytest"}
NOT_CHECKS = (("npx", "playwright", "install"), ("python3", "-m", "pip"), ("python", "-m", "pip"))


# ------------------------------------------------------------------ reading a workflow

def _steps(text: str):
    """[(job, working_directory, run_text)] for every step with a `run:`, in file order. A small reader for the
    shape this repo writes (two-space jobs, `- ` steps at six spaces), so it needs no YAML package."""
    lines = text.split("\n")
    out = []
    job = None
    in_jobs = False
    step = None

    def flush():
        if step and step.get("run") is not None and job:
            out.append((job, step.get("wd", "."), step["run"]))

    i = 0
    while i < len(lines):
        line = lines[i]
        if re.match(r"^jobs:\s*$", line):
            in_jobs = True
        elif in_jobs and re.match(r"^\S", line) and not line.startswith("#"):
            flush(); step = None; in_jobs = False
        elif in_jobs and (m := re.match(r"^  ([A-Za-z_][\w-]*):\s*$", line)):
            flush(); step = None; job = m.group(1)
        elif in_jobs and re.match(r"^      - ", line):
            flush(); step = {}
        if step is not None and (m := re.match(r"^      (?:- |  )working-directory:\s*(.+?)\s*$", line)):
            step["wd"] = m.group(1).strip("'\"")
        if step is not None and (m := re.match(r"^      (?:- |  )run:\s?(.*)$", line)):
            rest = m.group(1)
            if rest.strip() in ("|", "|-", ">", ">-"):
                body = []
                i += 1
                while i < len(lines) and (lines[i].startswith("          ") or lines[i].strip() == ""):
                    body.append(lines[i][10:])
                    i += 1
                step["run"] = "\n".join(body).rstrip("\n")
                continue
            step["run"] = rest
        i += 1
    flush()
    return out


def _strip_comment(line: str) -> str:
    """The line without a shell comment (# at the start or after a space, outside quotes)."""
    q = None
    for k, ch in enumerate(line):
        if q:
            if ch == q:
                q = None
        elif ch in "'\"":
            q = ch
        elif ch == "#" and (k == 0 or line[k - 1] in " \t"):
            return line[:k].rstrip()
    return line


def _pieces(line: str):
    """Split a shell line into simple commands: on && || ; | outside quotes, plus every $( … ) inside it."""
    inner = re.findall(r"\$\(([^()]*)\)", line)
    line = re.sub(r"\$\(([^()]*)\)", "<value>", line)
    out, cur, q, k = [], "", None, 0
    while k < len(line):
        ch = line[k]
        if q:
            cur += ch
            if ch == q:
                q = None
        elif ch in "'\"":
            q = ch; cur += ch
        elif line.startswith("&&", k) or line.startswith("||", k):
            out.append(cur); cur = ""; k += 2; continue
        elif ch in ";|":
            out.append(cur); cur = ""
        else:
            cur += ch
        k += 1
    out.append(cur)
    for x in inner:
        out.extend(_pieces(x))
    return out


def _tokens(piece: str):
    toks, cur, q = [], "", None
    for ch in piece:
        if q:
            if ch == q:
                q = None
            else:
                cur += ch
        elif ch in "'\"":
            q = ch
        elif ch.isspace():
            if cur:
                toks.append(cur); cur = ""
        else:
            cur += ch
    if cur:
        toks.append(cur)
    return toks


def _command(tokens):
    """The check command a token list is (normalised), or None when it is plumbing."""
    t = list(tokens)
    while t and (t[0] in ("(", "{", "then", "else", "elif", "do", "!") or re.match(r"^[\w.-]+\)$", t[0])):
        t.pop(0)
    while t and re.match(r"^[A-Za-z_]\w*=", t[0]):        # VAR=value cmd
        t.pop(0)
    # redirections and closing brackets
    clean, skip = [], False
    for x in t:
        if skip:
            skip = False; continue
        if x in (">", ">>", "<", "2>"):
            skip = True; continue
        if re.match(r"^\d?>>?&?\d*$", x) or re.match(r"^\d?>", x) or x in (")", "}", ";;"):
            continue
        clean.append(x.rstrip(")") if x.endswith(")") and "(" not in x else x)
    t = [x for x in clean if x]
    if not t:
        return None
    prog = t[0]
    if prog == "npm":
        if len(t) < 2 or t[1] not in ("run", "test"):
            return None
    elif prog not in CHECK_PROGRAMS:
        return None
    if any(tuple(t[: len(n)]) == n for n in NOT_CHECKS):
        return None
    return " ".join("<value>" if "$" in x or x == "<value>" else x for x in t)


def commands(text: str):
    """Every check command of a workflow text: sorted unique strings '<cwd> :: <command>'."""
    out = set()
    for _job, wd, run in _steps(text):
        lines = run.split("\n")
        k = 0
        while k < len(lines):
            raw = lines[k]
            k += 1
            heredoc = re.search(r"<<-?\s*'?(\w+)'?", raw)
            body = ""
            if heredoc:
                end = heredoc.group(1)
                chunk = []
                while k < len(lines) and lines[k].strip() != end:
                    chunk.append(lines[k]); k += 1
                k += 1
                body = hashlib.sha1("\n".join(chunk).encode()).hexdigest()[:12]
            line = _strip_comment(raw)
            cwd = posixpath.normpath(wd)
            for piece in _pieces(line):
                toks = _tokens(piece.strip())
                if toks[:1] == ["cd"] and len(toks) > 1:
                    cwd = posixpath.normpath(posixpath.join(cwd, toks[1].rstrip(")")))
                    continue
                if toks and toks[0].startswith("(") and len(toks[0]) > 1:
                    toks[0] = toks[0][1:]
                    if toks[0] == "cd" and len(toks) > 1:
                        cwd = posixpath.normpath(posixpath.join(cwd, toks[1].rstrip(")")))
                        continue
                c = _command(toks)
                if c:
                    if heredoc and "<<" in piece:
                        c = re.sub(r"<<-?\S*", f"<<heredoc:{body}", c)
                    out.add(f"{cwd} :: {c}".replace(f"{PLUGINS}/", f"{PLUGINS_TAG}/"))
    return sorted(out)


def compare(before, after, root=ROOT):
    """The commands of `before` that `after` no longer runs (empty = none lost). A command of a console plugin that has
    been uninstalled since (its folder is gone) is not owed: uninstalling removes its workflow line on purpose."""
    have = set(after)
    def owed(c):
        m = re.search(re.escape(PLUGINS_TAG) + r"/([a-z0-9][\w-]*)/", c)
        return not m or (Path(root) / PLUGINS / m.group(1)).is_dir()
    return [c for c in before if c not in have and owed(c)]


# ------------------------------------------------------------------ the gathering job

def gather(needs: dict):
    """(ok, lines): every part green or skipped; any failure or cancelled is red for the whole."""
    lines, ok = [], True
    for name, v in sorted((needs or {}).items()):
        r = (v or {}).get("result", "")
        good = r in ("success", "skipped")
        ok = ok and good
        lines.append(f"{'ok ' if good else 'RED'} {name}: {r or 'no result'}")
    if not needs:
        ok = False
        lines.append("RED no parts were named (needs is empty)")
    return ok, lines


# ------------------------------------------------------------------ run or keep

def pick(check: str, run_json: str):
    """True when the part runs: checks-select said '*' or named it, or said nothing readable (never keep on doubt)."""
    try:
        run = json.loads(run_json) if run_json.strip() else ["*"]
    except ValueError:
        run = ["*"]
    if not isinstance(run, list):
        run = ["*"]
    return "*" in run or check in run


def red_checks(jobs, gated=GATED):
    """The gated checks that were not green in an earlier run: [(name, conclusion)] of its jobs → check names. A check
    with no job there, or any part of it not 'success', is red (skipped counts as red: it never ran)."""
    out = []
    for c in gated:
        mine = [r for n, r in jobs if n.rstrip().endswith(f"({c})")]
        if not mine or any(r != "success" for r in mine):
            out.append(c)
    return out


def _sh(cmd, **kw):
    return subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, **kw)


def select(ref: str, run_id: str, *, gh=None, git=None, selector=None):
    """(run list, why). Every doubt runs everything: main, no earlier run, no selector, a failed read."""
    if ref == "main":
        return ["*"], "main never keeps a result"
    if selector is None and not (HERE / "checks_select.py").exists():
        return ["*"], "scripts/ci/checks_select.py is not there"
    gh = gh or (lambda args: _sh(["gh", *args]))
    git = git or (lambda args: _sh(["git", *args]))
    selector = selector or (lambda args: _sh([sys.executable, str(HERE / "checks_select.py"), *args]))
    r = gh(["run", "list", "--workflow", "android.yml", "--branch", ref, "--limit", "20", "--json", "databaseId,headSha,status"])
    if r.returncode != 0:
        return ["*"], f"gh run list failed: {r.stderr.strip()[:200]}"
    try:
        runs = [x for x in json.loads(r.stdout or "[]") if x.get("status") == "completed" and str(x.get("databaseId")) != str(run_id)]
    except ValueError:
        return ["*"], "gh run list answered no JSON"
    if not runs:
        return ["*"], "no earlier run on this branch"
    prev = runs[0]
    v = gh(["run", "view", str(prev["databaseId"]), "--json", "jobs"])
    try:
        jobs = [(j.get("name", ""), j.get("conclusion") or "") for j in json.loads(v.stdout)["jobs"]] if v.returncode == 0 else None
    except (ValueError, KeyError, TypeError):
        jobs = None
    if jobs is None:
        return ["*"], "the earlier run's jobs cannot be read"
    sha = prev.get("headSha", "")
    if git(["cat-file", "-e", f"{sha}^{{commit}}"]).returncode != 0:
        git(["fetch", "-q", "--no-tags", "--depth=1", "--filter=blob:none", "origin", sha])
    d = git(["diff", "--name-only", "--no-renames", sha, "HEAD"])
    if d.returncode != 0:
        return ["*"], f"cannot compare with the earlier run's commit {sha[:12]}"
    changed = Path(os.environ.get("RUNNER_TEMP", "/tmp")) / "checks-select-changed.txt"
    changed.write_text(d.stdout)
    red = red_checks(jobs)
    args = ["--changed", str(changed)] + (["--red", ",".join(red)] if red else [])
    s = selector(args)
    try:
        doc = json.loads(s.stdout)
        run = list(doc["run"])
    except (ValueError, KeyError, TypeError):
        return ["*"], f"checks_select.py answered no run list ({(s.stderr or '').strip()[:200]})"
    kept = [c for c in GATED if c not in run]
    why = doc.get("why", {}) if isinstance(doc.get("why"), dict) else {}
    return run, f"since run {prev['databaseId']} ({sha[:12]}): red there {red or 'none'}; kept {kept or 'none'}; " + "; ".join(f"{k}: {v}" for k, v in why.items())


# ------------------------------------------------------------------ parts

def shards(suite: str, parts: int, index: int):
    """The items scripts/ci/shards.py gives part `index`, or None when it cannot answer."""
    r = _sh([sys.executable, str(HERE / "shards.py"), "--suite", suite, "--parts", str(parts), "--index", str(index)])
    if r.returncode != 0:
        return None
    return [x.strip() for x in r.stdout.split("\n") if x.strip()]


def _all_items(suite: str):
    """Everything ci-scope would run for '*': the console checks' ids, or every plugin folder."""
    js = {
        "web-python": "const m = await import('./framework/cli/ci-scope.mjs'); console.log((await m.loadChecks()).filter((c) => c.job === 'console').map((c) => c.id).join('\\n'));",
        "plugins": "const m = await import('./framework/cli/ci-scope.mjs'); console.log(m.pluginGraph().map((p) => p.folder).join('\\n'));",
    }[suite]
    r = _sh(["node", "--input-type=module", "-e", js])
    if r.returncode != 0:
        raise SystemExit(f"check_list: cannot list every {suite} item: {r.stderr.strip()[:300]}")
    return [x.strip() for x in r.stdout.split("\n") if x.strip()]


def share(picked, index: int, parts_items):
    """This part's share of the picked items: the picked ones the divider put in this part, and (part 0) every picked
    item the divider put in no part, so nothing picked is ever left out. parts_items = [items of part 0, 1, …] or None."""
    if parts_items is None:
        return list(picked) if index == 0 else []
    placed = {x for p in parts_items for x in p}
    mine = set(parts_items[index]) if index < len(parts_items) else set()
    return [x for x in picked if x in mine or (index == 0 and x not in placed)]


def part(suite: str, parts: int, index: int, picked: str):
    words = picked.split()
    if not words:
        return []
    items = _all_items(suite) if words == ["*"] else words
    each = [shards(suite, parts, i) for i in range(parts)]
    return share(items, index, None if any(x is None for x in each) else each)


def cover():
    """Every item of each suite in exactly one part (the matrix sizes of SUITES). [] = fine, else the problems."""
    bad = []
    for suite, n in SUITES.items():
        r = _sh([sys.executable, str(HERE / "shards.py"), "--suite", suite, "--list"])
        if r.returncode != 0:
            bad.append(f"{suite}: shards.py --list failed: {r.stderr.strip()[:200]}"); continue
        every = [x.strip() for x in r.stdout.split("\n") if x.strip()]
        seen = []
        for i in range(n):
            got = shards(suite, n, i)
            if got is None:
                bad.append(f"{suite}: part {i} of {n} has no answer"); got = []
            seen.extend(got)
        dup = sorted({x for x in seen if seen.count(x) > 1})
        lost = sorted(set(every) - set(seen))
        if dup:
            bad.append(f"{suite}: in two parts: {', '.join(dup)}")
        if lost:
            bad.append(f"{suite}: in no part: {', '.join(lost)}")
        if suite == "theme-swap" and every and sum(1 for i in range(n) if shards(suite, n, i)) < min(n, len(every)):
            bad.append(f"{suite}: an empty part while there are items for it")
    return bad


# ------------------------------------------------------------------ CLI

def _opt(argv, name, default=""):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default


def main(argv):
    cmd = argv[0] if argv else ""
    if cmd == "commands":
        print("\n".join(commands(Path(argv[1] if len(argv) > 1 else WORKFLOW).read_text())))
        return 0
    if cmd == "before":
        cmds = commands(Path(argv[1] if len(argv) > 1 else WORKFLOW).read_text())
        BEFORE.write_text(json.dumps(  # axf-data: not data (a snapshot of the old workflow's commands, a contract kept in the repo)
            {"$about": "every check command .github/workflows/android.yml ran before build p-a22af5e9 cut the console job into parts (scripts/ci/check_list.py commands); the workflow must still run each one", "commands": cmds}, indent=1) + "\n")
        print(f"{len(cmds)} commands written to {BEFORE.relative_to(ROOT)}")
        return 0
    if cmd == "compare":
        before = json.loads(BEFORE.read_text())["commands"]
        lost = compare(before, commands(Path(argv[1] if len(argv) > 1 else WORKFLOW).read_text()))
        for c in lost:
            print(f"::error::a check the workflow ran before is gone (or its flags changed): {c}")
        print(f"check list: {len(before) - len(lost)} of {len(before)} checks from before are still run")
        return 1 if lost else 0
    if cmd == "gather":
        try:
            needs = json.loads(os.environ.get("NEEDS", "") or "{}")
        except ValueError:
            needs = {}
        ok, lines = gather(needs)
        print("\n".join(lines))
        if not ok:
            print("::error::a part of the checks is red or was stopped: the whole is red")
        return 0 if ok else 1
    if cmd == "pick":
        check = argv[1]
        go = pick(check, os.environ.get("RUN", ""))
        if not go:
            print(f"{check}: kept: nothing it reads changed since its last green run (checks-select)", file=sys.stderr)
        print(f"run={'true' if go else 'false'}")
        return 0
    if cmd == "select":
        try:
            run, why = select(_opt(argv, "--ref"), _opt(argv, "--run-id"))
        except Exception as e:   # never fail the run over a selection: run everything
            run, why = ["*"], f"selection failed: {e}"
        print(f"checks-select: run {run}: {why}", file=sys.stderr)
        print(f"run={json.dumps(run)}")
        return 0
    if cmd == "part":
        got = part(_opt(argv, "--suite"), int(_opt(argv, "--parts", "1")), int(_opt(argv, "--index", "0")), _opt(argv, "--picked"))
        print(" ".join(got))
        return 0
    if cmd == "cover":
        bad = cover()
        for b in bad:
            print(f"::error::{b}")
        print("every item of each suite is in exactly one part" if not bad else f"{len(bad)} problem(s) with the parts")
        return 1 if bad else 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
