"""Which step broke it: a red test at the end names the step whose files it reads (build p-a22af5e9, Dec 31 2026).

Tests run once, at the end, in CI. When they come back red, the pipeline works out by itself which build step's change
the red test reads, and the fix run is handed that step's change and text with the red test's output, so nobody has to
search. Called from drive.py; nothing here runs a test, a model, git or the console.

- `red_tests(check_output)`  the red test files and names, read from what the checks print: ci-scope's
  `::group::<id>` / `== <command>` / `::error::<id> failed (Ns): <command>` / `light check failed: <command>`, the
  repo's own test files (`FAIL <name>`, `  FAIL  <name>`), pytest (`FAILED path::name`, `path::name FAILED`), unittest
  (`FAIL: test_x (module.Class)`, `ERROR: …`), node's test runner (`not ok 3 - name`) and the screen tests run by
  Playwright (`✘ … path:line:col › name`).
- `reads(test_file, repo_root)`  the files a test reads: itself, what it imports (followed two levels, Python and
  TypeScript/JavaScript, including the `spec_from_file_location(…, HERE / "x.py")` loads the plugin tests use), and the
  files in its own plugin folder.
- `blame(red, steps, changed_by_step)`  for each red test, the step whose changed files it reads; when several fit, the
  one that changed the most of what the test reads comes first and the others are named too; when none fits it says so.
- `fix_brief(red_test, step, step_diff, check_output)`  the text for the fix run.
"""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Callable, Iterable

# How deep imports are followed from the test itself (1 = what the test imports, 2 = what those import).
IMPORT_DEPTH = 2
# What the fix brief keeps of the test's output and of the step's change (the tail of the output, the head of the diff).
OUTPUT_MAX = 12_000
DIFF_MAX = 40_000
STEP_TEXT_MAX = 12_000

_SKIP_DIRS = {"node_modules", "__pycache__", ".git", "dist", "build", ".venv", "venv"}
_TEST_EXT = r"(?:py|ts|tsx|mts|mjs|js|cjs)"
_PATH = rf"[\w@.+-]*(?:/[\w@.+-]+)*\.{_TEST_EXT}"

_GROUP_RE = re.compile(r"^::group::(\S+)")
_ENDGROUP_RE = re.compile(r"^::endgroup::")
_CMD_RE = re.compile(r"^== (.+)$")
_ERROR_RE = re.compile(r"^::error::(\S+) failed \([^)]*\):\s*(.*)$")
_LIGHT_RE = re.compile(r"^light check failed:\s*(.+)$")
_PYTEST_RE = re.compile(rf"^(?:FAILED|ERROR)\s+({_PATH})::(\S+)")
_PYTEST_LINE_RE = re.compile(rf"^({_PATH})::(\S+)\s+(?:FAILED|ERROR)\b")
_UNITTEST_RE = re.compile(r"^(?:FAIL|ERROR): (\w+) \(([\w.]+)\)")
_NODE_RE = re.compile(r"^\s*not ok \d+ - (.+?)\s*(?:#.*)?$")
_PW_RE = re.compile(rf"^\s*(?:✘|×|x)\s+(?:\d+\s+)?(?:\[[^\]]+\]\s+›\s+)?({_PATH}):\d+(?::\d+)?\s+›\s+(.+?)(?:\s+\(\d[\d.]*m?s\))?$")
_FAIL_RE = re.compile(r"^\s*FAIL\b:?\s+(.+?)\s*$")


# ---------------------------------------------------------------------------------------------------------------- red


def command_test(cmd: str) -> str:
    """The test file a check's command runs (`python3 a/b/test.py`, `cd apps/x && npx -y tsx server/y.test.ts`), or ''."""
    base = ""
    found = ""
    for part in re.split(r"\s*(?:&&|;|\|\|)\s*", cmd.strip()):
        words = part.split()
        if len(words) >= 2 and words[0] == "cd":
            base = os.path.normpath(os.path.join(base, words[1])) if base else words[1].rstrip("/")
            continue
        paths = [w for w in (x.strip("'\"") for x in words) if re.fullmatch(_PATH, w) and ("/" in w or "test" in w)]
        if not paths:
            continue
        pick = next((p for p in paths if re.search(r"(?:^|[/._-])test", p)), paths[0])
        found = os.path.normpath(os.path.join(base, pick)) if base else os.path.normpath(pick)
        break
    return found.replace("\\", "/") if found and found != "." else ""


def command_cwd(cmd: str) -> str:
    """The folder a check's command runs its test in (`cd services/data && …` -> `services/data`), or ''."""
    base = ""
    for part in re.split(r"\s*(?:&&|;)\s*", (cmd or "").strip()):
        words = part.split()
        if len(words) >= 2 and words[0] == "cd":
            base = os.path.normpath(os.path.join(base, words[1]))
    return "" if base == "." else base.replace("\\", "/")


def _in_cwd(path: str, cmd: str) -> str:
    cwd = command_cwd(cmd)
    p = os.path.normpath(path).replace("\\", "/")
    return p if not cwd or p.startswith(cwd + "/") else os.path.normpath(os.path.join(cwd, p)).replace("\\", "/")


def red_tests(check_output: str) -> list[dict[str, Any]]:
    """The red tests in what the checks printed, in the order they were first seen.

    Each is `{"file": repo-relative test file or "", "check": ci-scope's check id or "", "names": [red names],
    "command": the command that ran it or ""}`. A check that failed with no `FAIL` line is still red (names empty);
    a `FAIL` line inside a check that passed in the end is kept too (the check printed a failure).
    """
    out: list[dict[str, Any]] = []
    by_key: dict[str, dict[str, Any]] = {}

    def entry(file: str = "", check: str = "", command: str = "") -> dict[str, Any]:
        key = file or f"check:{check}" or f"cmd:{command}"
        e = by_key.get(key)
        if e is None and check:
            e = next((x for x in out if x["check"] == check), None)
        if e is None:
            e = {"file": file, "check": check, "names": [], "command": command}
            by_key[key] = e
            out.append(e)
        if file and not e["file"]:
            e["file"] = file
        if check and not e["check"]:
            e["check"] = check
        if command and not e["command"]:
            e["command"] = command
        return e

    def name(e: dict[str, Any], n: str) -> None:
        n = n.strip()
        if n and n not in e["names"]:
            e["names"].append(n)

    group = ""   # ci-scope's check id we are inside
    cmd = ""     # the command of that check (`== …`)
    pending: list[str] = []   # FAIL names seen in the current section before anyone says the section is red

    def section() -> dict[str, Any]:
        return entry(command_test(cmd), group, cmd)

    for raw in (check_output or "").splitlines():
        line = raw.rstrip()
        m = _GROUP_RE.match(line)
        if m:
            group, cmd, pending = m.group(1), "", []
            continue
        if _ENDGROUP_RE.match(line):
            if pending:
                e = section()
                for n in pending:
                    name(e, n)
            pending = []
            continue
        m = _CMD_RE.match(line)
        if m:
            if pending and not group:
                e = section()
                for n in pending:
                    name(e, n)
                pending = []
            cmd = m.group(1).strip()
            continue
        m = _ERROR_RE.match(line)
        if m:
            e = entry(command_test(m.group(2)), m.group(1), m.group(2).strip())
            if m.group(1) == group:
                for n in pending:
                    name(e, n)
                pending = []
            continue
        m = _LIGHT_RE.match(line)
        if m:
            e = entry(command_test(m.group(1)), "", m.group(1).strip())
            for n in pending:
                name(e, n)
            pending = []
            continue
        m = _PYTEST_RE.match(line) or _PYTEST_LINE_RE.match(line)
        if m:
            name(entry(_in_cwd(m.group(1), cmd), group, cmd), m.group(2))
            continue
        m = _PW_RE.match(line)
        if m:
            name(entry(_in_cwd(m.group(1), cmd), group, cmd), m.group(2))
            continue
        m = _UNITTEST_RE.match(line)
        if m:
            pending.append(f"{m.group(2)}.{m.group(1)}")
            continue
        m = _NODE_RE.match(line)
        if m:
            pending.append(m.group(1))
            continue
        m = _FAIL_RE.match(line)
        if m:
            pending.append(m.group(1))
            continue
    if pending:
        e = section()
        for n in pending:
            name(e, n)
    return out


# -------------------------------------------------------------------------------------------------------------- reads


_PY_IMPORT_RE = re.compile(r"^\s*(?:from\s+(\.*[\w.]*)\s+import\s+([\w*, ()]+)|import\s+([\w., ]+))", re.M)
_PY_FILE_RE = re.compile(r"""["']([\w./-]+\.(?:py|json|sql|mjs|ts))["']""")
_TS_IMPORT_RE = re.compile(
    r"""(?:\bimport\s+(?:[\w*{}\s,]+?\s+from\s+)?|\bexport\s+[\w*{}\s,]+?\s+from\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]""")
_TS_EXTS = ("", ".ts", ".tsx", ".mts", ".mjs", ".js", ".cjs", "/index.ts", "/index.tsx", "/index.mjs", "/index.js")


def _rel(p: Path, root: Path) -> str | None:
    try:
        return p.resolve().relative_to(root).as_posix()
    except (ValueError, OSError):
        return None


def _py_imports(path: Path, root: Path) -> set[Path]:
    try:
        src = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return set()
    here = path.parent
    found: set[Path] = set()

    def module(dotted: str, base: Path) -> None:
        if not dotted:
            return
        rel = Path(*dotted.split("."))
        for b in (base, root):
            for cand in (b / rel.with_suffix(".py") if rel.name else None, b / rel / "__init__.py"):
                if cand is not None and cand.is_file():
                    found.add(cand)
                    return

    for m in _PY_IMPORT_RE.finditer(src):
        frm, names, plain = m.group(1), m.group(2), m.group(3)
        if plain:
            for mod in plain.split(","):
                module(mod.strip().split(" ")[0], here)
            continue
        dots = len(frm) - len(frm.lstrip("."))
        rest = frm.lstrip(".")
        base = here
        for _ in range(max(dots - 1, 0)):
            base = base.parent
        if dots:
            if rest:
                module(rest, base)
                pkg = base / Path(*rest.split("."))
            else:
                pkg = base
            for n in re.split(r"[\s,()]+", names or ""):
                if n and n != "*" and (pkg / f"{n}.py").is_file():
                    found.add(pkg / f"{n}.py")
        else:
            module(rest, here)
            for n in re.split(r"[\s,()]+", names or ""):
                if n and n != "*":
                    module(f"{rest}.{n}", here)
    # Files loaded by path: spec_from_file_location("x", HERE / "door.py"), HERE / "host" / "x.py", "a/b/c.py".
    for m in re.finditer(r"""HERE((?:\s*/\s*["'][^"']+["'])+)""", src):
        parts = re.findall(r"""["']([^"']+)["']""", m.group(1))
        cand = here.joinpath(*parts)
        if cand.is_file():
            found.add(cand)
    for m in _PY_FILE_RE.finditer(src):
        s = m.group(1)
        for cand in (here / s, root / s):
            if cand.is_file():
                found.add(cand)
                break
    found.discard(path)
    return found


def _ts_imports(path: Path, root: Path) -> set[Path]:
    try:
        src = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return set()
    found: set[Path] = set()
    for m in _TS_IMPORT_RE.finditer(src):
        spec = m.group(1)
        if not spec.startswith("."):
            continue
        base = (path.parent / spec)
        stem = str(base)
        cands = [Path(stem + e) for e in _TS_EXTS]
        # `import './x.js'` written for a `.ts` file
        if re.search(r"\.(?:js|mjs)$", stem):
            cands += [Path(re.sub(r"\.m?js$", e, stem)) for e in (".ts", ".tsx", ".mts")]
        for c in cands:
            if c.is_file():
                found.add(c)
                break
    found.discard(path)
    return found


def _imports(path: Path, root: Path) -> set[Path]:
    if path.suffix == ".py":
        return _py_imports(path, root)
    if path.suffix in (".ts", ".tsx", ".mts", ".mjs", ".js", ".cjs"):
        return _ts_imports(path, root)
    return set()


def plugin_folder(rel: str) -> str:
    """The plugin folder a repo-relative path lives in (`apps/devconsole/plugins/pipeline`), or ''."""
    parts = rel.split("/")
    for i in range(len(parts) - 2, 0, -1):
        if parts[i - 1] == "plugins" and i < len(parts) - 1:
            return "/".join(parts[: i + 1])
    return ""


def _folder_files(folder: Path, root: Path) -> set[str]:
    out: set[str] = set()
    for dirpath, dirnames, filenames in os.walk(folder):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS]
        for f in filenames:
            # reference copies (stored whole under a ref ending) and compiled files are never read
            if f.rsplit(".", 1)[-1] in ("ref", "pyc"):
                continue
            r = _rel(Path(dirpath) / f, root)
            if r:
                out.add(r)
    return out


def reads(test_file: str, repo_root: str | Path) -> list[str]:
    """Every file the test reads, repo-relative and sorted: itself, its imports two levels deep, its plugin folder."""
    root = Path(repo_root).resolve()
    start = (root / test_file) if not Path(test_file).is_absolute() else Path(test_file)
    rel = _rel(start, root) or str(test_file).replace("\\", "/")
    seen: set[str] = {rel}
    frontier = [start] if start.is_file() else []
    for _ in range(IMPORT_DEPTH):
        nxt: list[Path] = []
        for p in frontier:
            for imp in _imports(p, root):
                r = _rel(imp, root)
                if r and r not in seen:
                    seen.add(r)
                    nxt.append(imp)
        frontier = nxt
    folder = plugin_folder(rel)
    if folder and (root / folder).is_dir():
        seen |= _folder_files(root / folder, root)
    return sorted(seen)


# -------------------------------------------------------------------------------------------------------------- blame


def _step_id(step: Any) -> str:
    if isinstance(step, dict):
        return str(step.get("id") or step.get("step") or "")
    return str(step or "")


def _norm(files: Iterable[str]) -> set[str]:
    out = set()
    for f in files or []:
        n = os.path.normpath(str(f)).replace("\\", "/")
        out.add(n[2:] if n.startswith("./") else n)
    return out


def blame(red: list[Any], steps: list[Any], changed_by_step: dict[str, list[str]], *,
          repo_root: str | Path | None = None, reads_of: Callable[[str], list[str]] | None = None) -> list[dict[str, Any]]:
    """For each red test, the steps whose changed files it reads, the one that changed most of them first.

    `red` is what red_tests returned (or bare test file paths; an entry may carry its own `reads`). `steps` is the
    build's steps in order (ids or `{"id", "title", …}`); a step in changed_by_step but not in steps still counts, after
    them. Each result: `{"test", "names", "check", "step", "others", "overlap": {step id: [files]}, "reads", "says"}`;
    `step` is None when no step's files are read by the test, and `says` puts it in one plain line.
    """
    root = Path(repo_root or os.getcwd())
    order = [_step_id(s) for s in steps or []]
    titles = {_step_id(s): str(s.get("title") or "") for s in steps or [] if isinstance(s, dict)}
    for sid in changed_by_step or {}:
        if sid not in order:
            order.append(sid)
    changed = {sid: _norm(changed_by_step.get(sid) or []) for sid in order}
    results: list[dict[str, Any]] = []
    for item in red or []:
        r = item if isinstance(item, dict) else {"file": str(item), "names": [], "check": ""}
        test = str(r.get("file") or "")
        if "reads" in r:
            read = list(r["reads"])
        elif test:
            read = (reads_of or (lambda t: reads(t, root)))(test)
        else:
            read = []
        read_set = _norm(read)
        overlap = {sid: sorted(changed[sid] & read_set) for sid in order if changed[sid] & read_set}
        ranked = sorted(overlap, key=lambda sid: (-len(overlap[sid]), order.index(sid)))
        label = test or (f"check {r.get('check')}" if r.get("check") else "an unnamed check")
        if ranked:
            first = ranked[0]
            def nm(sid: str) -> str:
                t = titles.get(sid)
                return f"{sid} ({t})" if t else sid
            says = (f"{label} is red; it reads {len(overlap[first])} file(s) step {nm(first)} changed"
                    + ("; also " + ", ".join(f"{nm(s)} ({len(overlap[s])})" for s in ranked[1:]) if len(ranked) > 1 else "")
                    + ".")
        else:
            says = (f"{label} is red, and no step of this build changed any file it reads"
                    + (" (no test file could be named from the output)" if not test else "")
                    + ": it was red before this build, or it breaks for a reason outside the build's changes.")
        results.append({
            "test": test, "names": list(r.get("names") or []), "check": str(r.get("check") or ""),
            "step": ranked[0] if ranked else None, "others": ranked[1:], "overlap": overlap,
            "reads": sorted(read_set), "says": says,
        })
    return results


# ---------------------------------------------------------------------------------------------------------- fix brief


def test_output(red_test: Any, check_output: str) -> str:
    """The part of the checks' output that belongs to this red test (its ci-scope group, else the lines naming it)."""
    r = red_test if isinstance(red_test, dict) else {"file": str(red_test)}
    test, check = str(r.get("file") or r.get("test") or ""), str(r.get("check") or "")
    lines = (check_output or "").splitlines()
    groups: list[list[str]] = []
    cur: list[str] | None = None
    cur_id = ""
    for ln in lines:
        m = _GROUP_RE.match(ln)
        if m:
            cur, cur_id = [ln], m.group(1)
            continue
        if cur is not None:
            cur.append(ln)
            if _ENDGROUP_RE.match(ln):
                cmd = next((c.group(1) for c in map(_CMD_RE.match, cur) if c), "")
                if (check and cur_id == check) or (test and command_test(cmd) == test):
                    groups.append(cur)
                cur = None
    if cur is not None:
        cmd = next((c.group(1) for c in map(_CMD_RE.match, cur) if c), "")
        if (check and cur_id == check) or (test and command_test(cmd) == test):
            groups.append(cur)
    if groups:
        text = "\n".join("\n".join(g) for g in groups)
        text += "".join(f"\n{ln}" for ln in lines if _ERROR_RE.match(ln) and ((check and f"::error::{check} " in ln) or (test and test in ln)))
    else:
        keys = [k for k in (test, os.path.basename(test) if test else "", check) if k] + list(r.get("names") or [])
        picked = [ln for ln in lines if any(k in ln for k in keys)]
        text = "\n".join(picked) if picked else (check_output or "")
    return text if len(text) <= OUTPUT_MAX else "… (earlier output cut)\n" + text[-OUTPUT_MAX:]


def fix_brief(red_test: Any, step: Any, step_diff: str, check_output: str) -> str:
    """The text for the fix run: the red test and its output, and the change and text of the step it reads."""
    r = red_test if isinstance(red_test, dict) else {"file": str(red_test)}
    test = str(r.get("test") or r.get("file") or "")
    names = list(r.get("names") or [])
    label = test or (f"check {r.get('check')}" if r.get("check") else "a check")
    s = step if isinstance(step, dict) else ({"id": str(step)} if step else {})
    sid = _step_id(s)
    title = str(s.get("title") or "")
    text = str(s.get("text") or s.get("brief") or "")
    out = [f"# Fix the red test: {label}", ""]
    out.append("The tests at the end of this build are red. "
               + (f"The red test reads files that step {sid}{f' ({title})' if title else ''} changed, so the fix starts "
                  "from that step's change below." if sid else
                  "No step of this build changed a file it reads, so the fix starts from the test and its output."))
    others = list(r.get("others") or [])
    if others:
        out.append(f"It also reads files changed by: {', '.join(others)}.")
    overlap = (r.get("overlap") or {}).get(sid) if sid else None
    if overlap:
        out += ["", "Files of that step the test reads:"] + [f"- {f}" for f in overlap]
    out += ["", "## The red test", f"- file: {test or '(not named in the output)'}"]
    if r.get("check"):
        out.append(f"- check: {r['check']}")
    if names:
        out.append("- red: " + "; ".join(names))
    out += ["", "## Its output", "```", test_output(r, check_output), "```"]
    if sid:
        out += ["", f"## Step {sid}{f': {title}' if title else ''}", ""]
        out.append(text if len(text) <= STEP_TEXT_MAX else text[:STEP_TEXT_MAX] + "\n… (rest of the step's text cut)")
        diff = step_diff or ""
        if len(diff) > DIFF_MAX:
            diff = diff[:DIFF_MAX] + f"\n… (diff cut at {DIFF_MAX} characters of {len(step_diff)})"
        out += ["", "## That step's change", "```diff", diff or "(no diff given)", "```"]
    out += ["", "Make the test pass by fixing the code, not by weakening the test; keep what the step was for."]
    return "\n".join(out) + "\n"
