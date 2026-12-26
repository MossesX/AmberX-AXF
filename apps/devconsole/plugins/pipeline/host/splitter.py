"""The pipeline's splitter (brought over from Pipeline v1): which files each step of a build will change, and which step needs another's work first,
worked out before the build starts.

Ported from the old orchestrator's splitter (Pipeline 2.0, the old console's build-orchestrator plugin up to commit
b55cb0029 "Splitter fills the slots: a step waits on another only for its output"; removed with the old pipeline in
08d716f30). What came across, kept as it was, adapted only where pipeline-v1 differs (the plan's steps are kept as they
are; the splitter only fills their files and dependencies):

- `paths_in` = the old `pathsIn`: the repo paths a step's words name (a folder slash, a file ending or a second level).
- `rules_deps` = the old `rulesDeps`: a step waits on an earlier one only when it names it ("step 2", "s2"), carries
  on from the step before it ("Then …", "Using the result …"), or changes a file an earlier step changes.
- `DEPENDS_RULE` / `FILES_RULE` and the split prompt = the old `p2SplitPrompt` rules, word for word where they apply.
- `split_deps` = the old `splitDeps`: dependsOn ids checked (only earlier steps, never itself, never outside the split).
- `answer_json` = the old `answerJson`; the model pass = the old `askSplitter` one-shot call (Fable, no tools, no MCP,
  no hooks, prompt on stdin), with `AXF_PIPELINE_SPLITTER` as the same test / override hook.

What pipeline-v1 adds:

- **Actual files, never folders.** A path the text names is kept when it is a file in the repo, or a new file a step
  creates (its folder exists, it has a file ending); a path written inside a plugin the step or the plan names
  (`server/model.py` beside "Build Studio") is read inside that plugin. A folder is never a step's file: it only tells
  the model pass where to look.
- **A quick model pass when the words can't tell.** When some step names no file, one Fable call gets every step with
  the real file list of the plugins and folders the plan names, and answers each step's files (repo files or new
  ones) and dependsOn. Its files are checked the same way; a folder it names is dropped.
- **Same folder is not a clash.** Steps wait on each other only when they list the same file (Build Studio's groups);
  a new file a step creates is its own.
- **Wait-for-a-step** (`after`): a step that needs another step's work (the fixer using the fix store) is held until
  that step is done, whatever their files (Build Studio's groups put it after the group holding that step).
- **A split log** (`explain`): each step's files and where they came from, and why a step is in its round: it starts
  at once, it waits for a step's work, it shares a file with a step before it, or it lists no file and runs alone.

A step whose files the plan lists keeps them (`filesFrom: "plan"`): the splitter only fills steps that list none (or
that it filled itself before). If even the model pass can't tell (it is off, or not on the VPS host, or its answer
doesn't pass), the step keeps no files and runs alone, as before, and the log says so.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Callable

PLUGINS = "apps/devconsole/plugins"   # the new console's plugins: every build goes there now
PLUGIN_DIRS = [PLUGINS, "apps/console-web/plugins"]   # the old console's are still read, so a step that names one is placed
MAX_FILES = 40
INDEX_MAX = 600          # repo files listed in the model pass's prompt
ASK_TIMEOUT_S = 420      # the old SPLIT_TIMEOUT_MS: Fable thinking through a big plan took 172 s (Nov 20 2026)
SKIP_DIRS = {"node_modules", ".git", "dist", "__pycache__", ".axf-console", ".axf-claude"}

# ── ported from the old splitter (pipeline-core.mjs at b55cb0029) ───────────────────────────────────────────────────

DEPENDS_RULE = ('Dependencies: steps are numbered s1, s2, … in your order. Give every step "dependsOn", the ids of the earlier '
                'steps whose output it needs (code, a schema, an API or a file that step creates and this one uses). That is the '
                'only reason to name a step: order in the plan, the same topic or the same screen is not a dependency. A step '
                'that needs no other step\'s output has "dependsOn": [] and starts at once in a free slot; most steps should. '
                'Never name a later step or the step itself; no cycles.')
FILES_RULE = ('Files: give every step "files", the repo paths (files or folders) it changes. Cut the work so independent steps '
              'have their own files: two steps that change the same file cannot run at the same time, so put that work in one '
              'step, or make the later step depend on the earlier one.')

_EXT = r"(?:mjs|cjs|js|jsx|ts|tsx|py|json|md|sh|css|html|yml|yaml|kt|sql|toml)"
PATH_RE = re.compile(r"(?:^|[\s(`'\"\[,])((?:\.{0,2}/)?[\w@.-]+(?:/[\w@.*-]+)+/?|[\w@-]+(?:\.[\w-]+)*\." + _EXT + r")(?=$|[\s)`'\"\],;:.!?])")
CONTINUES_RE = re.compile(r"^(?:and\s+)?(?:then\b|after\s+(?:that|this|which)\b|afterwards\b|next\b[,:]|finally\b|lastly\b|"
                          r"once\s+(?:that|this|it)\b|when\s+(?:that|this)\s+is\b|with\s+(?:that|this)\b|"
                          r"using\s+(?:that|this|it|the\s+(?:result|output))\b|building\s+on\b|on\s+top\s+of\s+(?:that|this)\b)", re.I)
NAMES_STEP_RE = re.compile(r"\b(?:(?:step|item|part)\s+#?(\d{1,2})|s(\d{1,2}))\b", re.I)


def paths_in(text: str) -> list[str]:
    """The repo paths a step's words name ("in framework/cli/x.mjs", "deploy/lander/"): old pathsIn."""
    out: list[str] = []
    for m in PATH_RE.finditer(str(text or "")[:4000]):
        p = re.sub(r"\.+$", "", re.sub(r"^\./", "", m.group(1)))
        # "and/or", "3/4": a bare word pair is a path only with a folder slash, a file ending or a second level
        path_like = p.endswith("/") or re.search(r"\.[a-z][\w-]*$", p, re.I) or len(p.split("/")) > 2
        if p and path_like and re.search(r"[a-z]", p) and not p.startswith("//") and p not in out:
            out.append(p)
    return out[:30]


def _overlap(a: list[str], b: list[str]) -> bool:
    """old filesOverlap: one path equal to, or inside, the other."""
    norm = lambda p: re.sub(r"/+$", "", re.sub(r"\*.*$", "", re.sub(r"/+$", "", str(p))))  # noqa: E731
    return any(x == y or x.startswith(y + "/") or y.startswith(x + "/")
               for x in map(norm, a) if x for y in map(norm, b) if y)


def rules_deps(rows: list[dict[str, Any]]) -> list[list[int]]:
    """Per row of [{text, files}]: the earlier rows it waits on (old rulesDeps). It names the row ("step 2", "s2"),
    carries on from the row before it ("Then …"), or changes a file an earlier row changes (the nearest such row; the
    rest follow through it). Everything else is independent ([])."""
    out: list[list[int]] = []
    for i, r in enumerate(rows):
        deps: set[int] = set()
        text = str(r.get("text") or "")[:4000].strip()
        for m in NAMES_STEP_RE.finditer(text):
            n = int(m.group(1) or m.group(2))
            if 1 <= n <= i:
                deps.add(n - 1)
        if i > 0 and CONTINUES_RE.match(text):
            deps.add(i - 1)
        files = list(r.get("files") or [])
        if files:
            for j in range(i - 1, -1, -1):
                if _overlap(files, list(rows[j].get("files") or [])):
                    deps.add(j)
                    break
        out.append(sorted(deps))
    return out


def split_deps(v: Any, i: int, total: int, problems: list[str]) -> list[int] | None:
    """One step's dependsOn from the model's answer (old splitDeps): ids `s<n>` or step numbers, deduplicated, the step
    itself dropped; an id outside the split or a later step is a problem. → earlier indexes (0-based) or None (absent)."""
    if v is None:
        return None
    if not isinstance(v, list):
        problems.append(f"step {i + 1} dependsOn is not a list")
        return None
    out: list[int] = []
    for x in v:
        m = re.fullmatch(r"s?(\d+)", str(x).strip(), re.I) if not isinstance(x, bool) else None
        n = int(m.group(1)) if m else None
        if n is None or n < 1 or n > total:
            problems.append(f'step {i + 1} depends on "{str(x)[:20]}", which is not a step of the split')
            continue
        if n == i + 1:
            continue
        if n > i + 1:
            problems.append(f"step {i + 1} depends on a later step (s{n})")
            continue
        if n - 1 not in out:
            out.append(n - 1)
    return out[:20]


def answer_json(text: str) -> Any:
    """The JSON object in a splitter's answer (alone or inside other text), or None (old answerJson)."""
    s = str(text or "")[:200000]
    a, b = s.find("{"), s.rfind("}")
    if a < 0 or b <= a:
        return None
    try:
        return json.loads(s[a:b + 1])
    except ValueError:
        return None


# ── the repo: real files, plugins a text names ──────────────────────────────────────────────────────────────────────

def _fold(s: str) -> str:
    return " " + " ".join(re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).split()) + " "


def plugin_names(repo: Path) -> dict[str, list[str]]:
    """{folder path: [folded names of two words or more]}: the folder (dashes as spaces) and plugin.json's name. Names of one
    word (`Claude`, `Notes`) are too common in plain text to tell anything."""
    out: dict[str, list[str]] = {}
    for base in PLUGIN_DIRS:
        if not (repo / base).is_dir():
            continue
        for d in sorted((repo / base).iterdir()):
            if not d.is_dir() or d.name.startswith(("_", ".")) or not (d / "plugin.json").is_file():
                continue
            try:
                man = json.loads((d / "plugin.json").read_text())
                name = str(man.get("label") or man.get("name") or "")
            except (OSError, ValueError, AttributeError):
                name = ""
            names = [n for n in dict.fromkeys([_fold(d.name), _fold(name)]) if len(n.split()) >= 2]
            if names:
                out.setdefault(f"{base}/{d.name}/", names)
    return out


def plugins_named(text: str, names: dict[str, list[str]]) -> list[str]:
    """The plugin folders (`apps/devconsole/plugins/<folder>/`, or the old console's) a text names."""
    folded = _fold(text)
    return [folder for folder, ns in names.items() if any(n in folded for n in ns)]


def _safe(p: str) -> bool:
    return bool(p) and not p.startswith("/") and ".." not in Path(p).parts and "*" not in p


def resolve(p: str, repo: Path, scopes: list[str]) -> tuple[str, str]:
    """One path a step's words (or the model) name → (repo path, kind): kind `file` (it exists), `new` (a file the step
    creates: its folder exists, it has a file ending), `folder` (never a step's file: a place to look) or `` (dropped)."""
    p = str(p or "").strip().strip("`'\"").removeprefix("./")
    if not _safe(p):
        return "", ""
    for cand in [p, *(s + p for s in scopes if not p.startswith(s))]:
        at = repo / cand.rstrip("/")
        if at.is_dir():
            return cand.rstrip("/") + "/", "folder"
        if at.is_file():
            return cand, "file"
    if p.endswith("/") or not re.search(r"\.[A-Za-z][\w-]*$", p):
        return "", ""
    if "/" not in p:   # a bare file name: the one file of that name in the places named, else not placed here
        hits = [f for s in scopes for f in list_files(repo, s) if f.rsplit("/", 1)[-1] == p]
        return (hits[0], "file") if len(set(hits)) == 1 else ("", "")
    for cand in [p, *(s + p for s in scopes if not p.startswith(s))]:
        if (repo / cand).parent.is_dir() and "/" in cand:
            return cand, "new"
    return "", ""


def list_files(repo: Path, scope: str, limit: int = INDEX_MAX) -> list[str]:
    """Every file under a folder of the repo (git's list when it is a checkout), repo-relative, sorted."""
    scope = scope.rstrip("/") + "/"
    try:
        r = subprocess.run(["git", "-C", str(repo), "ls-files", "--", scope], capture_output=True, text=True, timeout=30)
        if r.returncode == 0 and r.stdout.strip():
            return sorted(r.stdout.split())[:limit]
    except (OSError, subprocess.SubprocessError):
        pass
    out: list[str] = []
    base = repo / scope
    for dirpath, dirs, files in os.walk(base):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for f in sorted(files):
            out.append(str(Path(dirpath, f).relative_to(repo)))
            if len(out) >= limit:
                return out
    return out


# ── the model pass (old askSplitter: a one-shot Fable call, no tools) ────────────────────────────────────────────────

ASK_ARGS = ["-p", "--output-format", "json", "--max-turns", "1", "--tools", "", "--strict-mcp-config",
            "--settings", json.dumps({"disableAllHooks": True})]


def _model_id() -> str:
    try:
        pol = json.loads((Path(__file__).resolve().parents[5] / "framework/schemas/model-policy.json").read_text())
        return pol["ids"]["fable"]
    except (OSError, ValueError, KeyError):
        return "fable"


def ask(prompt: str, repo: Path) -> tuple[str, str]:
    """Run the split prompt through the model: (answer text, error). AXF_PIPELINE_SPLITTER = a shell command that reads
    the prompt on stdin and prints the answer (tests; `off` = no model pass). Else the Claude CLI on this host, on a
    login copy (deploy/claude-login.mjs, the account deploy/claude-workers.mjs routes to), Fable, no tools."""
    cmd = os.environ.get("AXF_PIPELINE_SPLITTER", "")
    if cmd == "off":
        return "", "the model pass is off (AXF_PIPELINE_SPLITTER=off)"
    if cmd:
        try:
            r = subprocess.run(["bash", "-c", cmd], input=prompt, capture_output=True, text=True, timeout=180)
        except subprocess.TimeoutExpired:
            return "", "the splitter command timed out"
        return (r.stdout, "") if r.returncode == 0 else ("", f"splitter exit {r.returncode}: {(r.stderr or r.stdout).strip()[:300]}")
    claude = shutil.which("claude", path=f"{Path.home()}/.local/bin:{os.environ.get('PATH', '')}")
    login = repo / "deploy/claude-login.mjs"
    if not claude or not login.is_file() or not shutil.which("node"):
        return "", "no Claude CLI here: the model pass runs on the VPS host (the driver's pass)"
    with tempfile.TemporaryDirectory(prefix="pv1-split-") as d:
        script = r'''
set -uo pipefail
acct="$(node "$REPO/deploy/claude-workers.mjs" route 2>/dev/null | tail -1)"; [[ "$acct" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || acct=active
sh="$(node "$REPO/deploy/claude-login.mjs" snapshot --dir "$DIR" --session pv1-split --account "$acct" --sh 2>/dev/null | grep -E "^login_dir=" | tail -1)"
if [[ -n "$sh" ]]; then eval "$sh"; cfg="${login_config:-$login_dir}"; export CLAUDE_CONFIG_DIR="$cfg"; source "$login_dir/token.env"; fi
"$CLAUDE" "$@" < "$DIR/prompt.txt"; rc=$?
[[ -n "$sh" ]] && node "$REPO/deploy/claude-login.mjs" release --dir "$DIR" --session pv1-split >/dev/null 2>&1
exit $rc
'''
        Path(d, "prompt.txt").write_text(prompt)
        env = {**os.environ, "REPO": str(repo), "DIR": d, "CLAUDE": claude}
        try:
            r = subprocess.run(["bash", "-c", script, "pv1-split", "--model", _model_id(), *ASK_ARGS], cwd=d, env=env,
                               capture_output=True, text=True, timeout=ASK_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            return "", f"the model pass took over {ASK_TIMEOUT_S} s"
    out = r.stdout.strip()
    try:
        j = json.loads(out)
        if j.get("is_error") or r.returncode != 0:
            return "", f"claude exit {r.returncode}: {str(j.get('result') or j.get('subtype') or '')[:300]}"
        return str(j.get("result") or ""), ""
    except ValueError:
        return ("", f"claude exit {r.returncode}: {(r.stderr or out).strip()[-300:]}") if r.returncode else (out, "")


def split_prompt(item: dict[str, Any], steps: list[dict[str, Any]], known: list[list[str]], index: list[str]) -> str:
    """The one-shot prompt for the model pass (the old p2SplitPrompt, adapted: the plan's steps are kept as they are; the
    model names each step's files and dependsOn)."""
    lines = [
        "You are the AmberX AXF build pipeline's splitting stage. The plan below is already cut into build steps; keep them as they are.",
        "Each step is a separate headless Claude Code session; steps that share no file run at the same time in free slots and their work lands as one PR. So the files you name decide what runs side by side.",
        DEPENDS_RULE + " A step that does depend on another says in its text what it builds on, or uses what it makes (a store, a table, an API, a component).",
        FILES_RULE.replace("(files or folders)", "(files only, never a folder)")
        + " Name real files from the list below; a file that does not exist yet is fine when the step creates it (its folder must exist). Name every file the step will change, and only those: never a whole folder.",
        "You have no tools and cannot read the repository: answer from the plan and the file list below alone, in this one reply.",
        'Answer with JSON only, no prose: {"steps":[{"step":"s1","files":["…"],"dependsOn":[],"why":"<one short line: what it changes; what it needs from another step, if anything>"}]} with one entry per step, in order.',
        "", f"Build: {str(item.get('title') or '')[:300]}",
    ]
    if item.get("notes"):
        lines.append(f"Notes:\n{str(item['notes'])[:4000]}")
    lines.append("Steps:")
    for i, s in enumerate(steps):
        had = f" [files it names: {', '.join(known[i])}]" if known[i] else ""
        lines.append(f"s{i + 1}. {str(s.get('title') or '')[:400]}{had}" + (f"\n    {str(s.get('text') or '')[:1500]}" if s.get("text") else ""))
    if index:
        lines += ["", "Repo files in the places this plan works (paths are repo-relative):", *index]
    return "\n".join(lines)


def read_answer(answer: Any, n: int, repo: Path, scopes: list[str]) -> dict[str, Any]:
    """The model's answer → {files: [[…]…], deps: [[…]…], why: […], dropped: [[…]…], problems}. Files are checked like the
    step's own words (resolve): folders and paths that are neither a repo file nor a new file in an existing folder are
    dropped. Any problem = the answer is not used."""
    rows = answer if isinstance(answer, list) else (answer or {}).get("steps") if isinstance(answer, dict) else None
    problems: list[str] = []
    if not isinstance(rows, list):
        return {"problems": ["no list of steps"]}
    if len(rows) != n:
        problems.append(f"{len(rows)} entries for {n} steps")
    files: list[list[str]] = []
    dropped: list[list[str]] = []
    deps: list[list[int]] = []
    why: list[str] = []
    for i in range(n):
        r = rows[i] if i < len(rows) and isinstance(rows[i], dict) else {}
        fs, dr = [], []
        for f in (r.get("files") if isinstance(r.get("files"), list) else []):
            p, kind = resolve(str(f), repo, scopes)
            (fs if kind in ("file", "new") else dr).append(p or str(f)[:200])
        files.append(list(dict.fromkeys(fs))[:MAX_FILES])
        dropped.append(dr)
        deps.append(split_deps(r.get("dependsOn", r.get("after")), i, n, problems) or [])
        why.append(str(r.get("why") or "")[:300])
    return {"files": files, "deps": deps, "why": why, "dropped": dropped, "problems": problems}


# ── the split ───────────────────────────────────────────────────────────────────────────────────────────────────────

def fills(step: dict[str, Any]) -> bool:
    """The splitter fills a step that lists no files, or one it filled itself before; a plan's own list is kept."""
    return not step.get("files") or step.get("filesFrom") == "splitter"


def split(item: dict[str, Any], repo: Path, asker: Callable[[str, Path], tuple[str, str]] | None = None) -> dict[str, Any]:
    """Every step's files and the steps it waits for, before the build starts.
    → {steps: [{id, files, filesFrom, after, from, why}], by: rules | rules+model, model: {asked, error, dropped}, log: [line…]}
    `files` are repo files (or new files a step creates), never folders; `after` = ids of earlier steps whose work it
    needs. A plan's own files are kept (filesFrom plan) and still count for the dependencies."""
    steps = list(item.get("steps") or [])
    names = plugin_names(repo)
    plan_text = f"{item.get('title') or ''}\n{item.get('notes') or ''}"
    plan_scopes = plugins_named(plan_text, names)
    known: list[list[str]] = []
    scopes: list[list[str]] = []
    looked: list[str] = list(plan_scopes)
    for s in steps:
        text = f"{s.get('title') or ''}\n{s.get('text') or ''}"
        sc = list(dict.fromkeys([*plugins_named(text, names), *plan_scopes]))
        found: list[str] = []
        if not fills(s):
            found = [str(f) for f in s.get("files") or []]
        else:
            for p in paths_in(text):
                rp, kind = resolve(p, repo, sc)
                if kind in ("file", "new"):
                    found.append(rp)
                elif kind == "folder":
                    sc.append(rp)
        known.append(list(dict.fromkeys(found))[:MAX_FILES])
        scopes.append(list(dict.fromkeys(sc)))
        looked += sc
    looked = list(dict.fromkeys(looked))
    src = ["plan" if not fills(s) else "text" if known[i] else "" for i, s in enumerate(steps)]
    model: dict[str, Any] = {"asked": False, "error": "", "dropped": {}}
    m_deps: list[list[int]] = [[] for _ in steps]
    why: list[str] = ["" for _ in steps]
    # the model pass only when the words leave a step it fills without a file (the old Fable split, kept quick: one call)
    if any(fills(s) and not known[i] for i, s in enumerate(steps)):
        index: list[str] = []
        for sc in looked:
            index += [f for f in list_files(repo, sc) if f not in index][:max(0, INDEX_MAX - len(index))]
        model["asked"] = True
        text, err = (asker or ask)(split_prompt(item, steps, known, index), repo)
        ans = read_answer(answer_json(text), len(steps), repo, looked) if not err else {"problems": [err]}
        if ans.get("problems"):
            model["error"] = "; ".join(ans["problems"][:3])[:300]
        else:
            m_deps, why = ans["deps"], ans["why"]
            for i, s in enumerate(steps):
                if ans["dropped"][i]:
                    model["dropped"][s["id"]] = ans["dropped"][i][:5]
                if fills(s) and ans["files"][i]:
                    known[i] = list(dict.fromkeys([*known[i], *ans["files"][i]]))[:MAX_FILES]
                    src[i] = "text+model" if src[i] == "text" else "model"
    r_deps = rules_deps([{"text": f"{s.get('title') or ''}\n{s.get('text') or ''}", "files": known[i]} for i, s in enumerate(steps)])
    out_steps = []
    for i, s in enumerate(steps):
        after = sorted(set(r_deps[i]) | set(m_deps[i]))
        out_steps.append({"id": s["id"], "files": known[i], "filesFrom": "plan" if src[i] == "plan" else "splitter",
                          "after": [steps[j]["id"] for j in after], "from": src[i], "why": why[i]})
    return {"steps": out_steps, "by": "rules+model" if model["asked"] and not model["error"] else "rules", "model": model,
            "log": []}


def guesses(steps: list[dict[str, Any]], repo: Path) -> list[dict[str, Any]]:
    """Without the model pass: for every step the splitter may fill, {id, files} from its words alone (files may be [] =
    can't tell). Steps whose files the plan lists are left out. (What a dry run shows.)"""
    r = split({"steps": steps}, repo, asker=lambda _p, _r: ("", "dry run: no model pass"))
    return [{"id": x["id"], "files": x["files"]} for x, s in zip(r["steps"], steps) if fills(s)]


def explain(groups: list[list[str]], steps: list[dict[str, Any]], result: dict[str, Any] | None = None) -> list[str]:
    """The split log: one line per round (what runs side by side) and per step (its files, where they came from, and why
    it is in its round, not an earlier one). Steps are numbered in the plan's order."""
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    by_id = {s["id"]: s for s in steps}
    info = {x["id"]: x for x in (result or {}).get("steps") or []}
    where = {sid: n for n, g in enumerate(groups) for sid in g}
    src_words = {"plan": "the plan's list", "text": "named in its text", "model": "the model pass", "text+model": "its text and the model pass", "": "none found"}
    lines: list[str] = []
    m = (result or {}).get("model") or {}
    if m.get("asked"):
        lines.append("model pass: " + (f"not used ({m['error']})" if m.get("error") else "named files and dependencies"))
    for n, g in enumerate(groups, 1):
        lines.append(f"round {n}: step {', '.join(str(num.get(x, x)) for x in g)}" + (" side by side" if len(g) > 1 else ""))
    for s in steps:
        sid = s["id"]
        x = info.get(sid, {})
        files = list(s.get("files") or [])
        g = where.get(sid)
        reasons: list[str] = []
        after = [a for a in s.get("after") or [] if a in by_id]
        if after:
            reasons.append("waits for step " + ", ".join(str(num[a]) for a in after) + "'s work" + (f" ({x['why']})" if x.get("why") else ""))
        if not files:
            reasons.append("no file found: runs alone")
        elif g:
            earlier = [o for o in steps if o["id"] != sid and where.get(o["id"], 99) < g and set(files) & set(o.get("files") or [])]
            near = max(earlier, key=lambda o: where[o["id"]]) if earlier else None
            if near:
                both = sorted(set(files) & set(near.get("files") or []))
                reasons.append(f"after step {num[near['id']]}: both change {', '.join(both[:2])}" + (" …" if len(both) > 2 else ""))
        if g == 0 and not reasons:
            reasons.append("starts at once")
        elif not reasons:
            reasons.append("after a step that runs alone")
        shown = ", ".join(f.removeprefix(PLUGINS + "/") for f in files[:4]) + (f" +{len(files) - 4}" if len(files) > 4 else "")
        lines.append(f"step {num[sid]} (round {(g or 0) + 1}): {shown or 'no files'} [{src_words.get(x.get('from', 'plan' if s.get('filesFrom') == 'plan' else ''), 'none found')}]; {'; '.join(reasons)}")
    for sid, dr in (m.get("dropped") or {}).items():
        if sid in num:
            lines.append(f"step {num[sid]}: dropped from the model's list (a folder or not a repo path): {', '.join(dr)}")
    return lines
