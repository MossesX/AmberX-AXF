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
  creates (it has a file ending; its folder exists, or is a new one inside the repo's own folders: a new plugin's); a path written inside a plugin the step or the plan names
  (`server/model.py` beside "Build Studio") is read inside that plugin. A folder is never a step's file: it only tells
  the model pass where to look.
- **A quick model pass whenever the splitter has to say a step's files** (a step that lists none, or folders): one
  Fable call gets every step with the real file list of the plugins and folders the plan names, and answers each
  step's files (repo files or new ones) and dependsOn. Its files are checked the same way; a folder it names is
  dropped. Files a step's words name are kept and the model's are added to them (until Dec 27 2026 a step whose words
  named any file skipped the pass: on the real desktop plan that forecast one or two files for steps that changed
  twenty, and put "Prove it" beside the steps it proves). Only steps whose files a person listed one by one, or that
  were worked out before the build was taken, need no pass.
- **"Prove it …" waits for every step before it** (`PROVES_RE`): the step that tries out what the others built needs
  their work, whatever the files and whether or not the model pass answers.
- **Same folder is not a clash.** Steps wait on each other only when they list the same file (Build Studio's groups);
  a new file a step creates is its own.
- **Wait-for-a-step** (`after`): a step that needs another step's work (the fixer using the fix store) is held until
  that step is done, whatever their files (Build Studio's groups put it after the group holding that step).
- **A split log** (`explain`): each step's files and where they came from, and why a step is in its round: it starts
  at once, it waits for a step's work, it shares a file with a step before it, or it lists no file and runs alone.

A folder in a plan's list is a scope (Dec 27 2026): where the splitter looks and where the step may work, never a
file two steps fight over (`plan_list`). Files a person listed one by one are kept as they are (`from: "plan"`); a step
left without a real file goes through the model pass with the file list of its scopes (code and documents only, never
pictures or builds' reports; cut to INDEX_MAX, small places whole and a big one by the steps' words, and the log says
when it was cut). A dependency is still a dependency, whatever the files.
The same real files are worked out for a queued build before it is taken (`needs_files`), so the hold between builds
compares real files too. If even the model pass can't tell (it is off, or not on the VPS host, or its answer doesn't
pass), the step keeps no files and runs alone, as before, and the log says why.
The status and notes files every step writes (`_claude/THREADS.md`, `_claude/memory/STATUS.md`,
`_claude/memory/decisions.md`, `tracker.json`, `changes/`, `sessions/`: notes.py) are never a step's files (Dec 27
2026): they are taken out of every list, the plan's own too, so they never put two steps in different rounds or hold a
build behind another. A step writes its lines in a notes file of its own and the pipeline brings them together once.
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

from . import notes

PLUGINS = "apps/devconsole/plugins"   # the new console's plugins: every build goes there now
PLUGIN_DIRS = [PLUGINS, "apps/console-web/plugins"]   # the old console's are still read, so a step that names one is placed
MAX_FILES = 40
INDEX_MAX = 1500         # repo files listed in the model pass's prompt (small places whole, then the likeliest by the steps' words)
SCOPE_MAX = 50000        # files read from the places a split looks, before they are cut to INDEX_MAX
ASK_TIMEOUT_S = 420      # the old SPLIT_TIMEOUT_MS: Fable thinking through a big plan took 172 s (Nov 20 2026)
SKIP_DIRS = {"node_modules", ".git", "dist", "__pycache__", ".axf-console", ".axf-claude"}
# never in the model pass's file list: pictures, sound, archives and lock files (no step is forecast by them), and the
# builds' reports and their pictures (every one has a name of its own). On the real skins plan they were most of the
# 600 files shown (Dec 27 2026), so the model saw screenshots where the desktop's code should have been
NOT_CODE_RE = re.compile(r"\.(?:png|jpe?g|gif|webp|ico|bmp|mp4|webm|mov|mp3|wav|ogg|pdf|zip|gz|tgz|apk|aab|jar|woff2?|ttf|otf|lock)$|(?:^|/)package-lock\.json$", re.I)
NOT_CODE_DIRS = ("_claude/builds/",)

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
PROVES_RE = re.compile(r"^prove\b", re.I)   # "Prove it …", "Prove the skins …": the step that tries out what the others built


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
    carries on from the row before it ("Then …"), proves what was built ("Prove it …": every row before it), or changes
    a file an earlier row changes (the nearest such row; the rest follow through it). Everything else is independent ([])."""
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
        if PROVES_RE.match(text):   # it proves what the steps before it built: it needs all of their work
            deps.update(range(max(0, i - 20), i))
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
    """{folder path: [folded names of two words or more]}: the folder (dashes as spaces) and plugin.json's label or name,
    for the new console's plugins and the old console's (PLUGIN_DIRS). Names of one word (`Claude`, `Notes`) are too
    common in plain text to tell anything."""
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


def plan_list(step: dict[str, Any], repo: Path | None = None) -> tuple[list[str], list[str]]:
    """A step's own list → (files named one by one, folders). A folder (it ends in `/`, it is a folder of the repo, or a
    glob such as `framework/cli/*.mjs`, read as the folder it starts in) is a scope: where the splitter looks and where
    the step may work, never a file two steps fight over. Everything else is a file a person named, kept as it is.
    The status and notes files every step writes (notes.is_notes) are in neither: they never count as a clash."""
    named: list[str] = []
    folders: list[str] = []
    for raw in step.get("files") or []:
        f = str(raw or "").strip().removeprefix("./")
        if not f or notes.is_notes(f):
            continue
        head = f.split("*", 1)[0]
        if "*" in f:
            folder = head if head.endswith("/") or not head else (head.rsplit("/", 1)[0] + "/" if "/" in head else "")
        elif f.endswith("/") or (repo is not None and _safe(f) and (repo / f).is_dir()):
            folder = f.rstrip("/") + "/"
        else:
            named.append(f)
            continue
        if folder and _safe(folder) and folder not in folders:
            folders.append(folder)
    return list(dict.fromkeys(named)), folders


def resolve(p: str, repo: Path, scopes: list[str]) -> tuple[str, str]:
    """One path a step's words (or the model) name → (repo path, kind): kind `file` (it exists), `new` (a file the step
    creates: it has a file ending, and its folder exists or is a new folder inside the repo's own folders), `folder`
    (never a step's file: a place to look) or `` (dropped)."""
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
        hits = [f for s in scopes for f in list_files(repo, s, SCOPE_MAX) if f.rsplit("/", 1)[-1] == p]
        return (hits[0], "file") if len(set(hits)) == 1 else ("", "")
    for cand in [p, *(s + p for s in scopes if not p.startswith(s))]:
        if (repo / cand).parent.is_dir() and "/" in cand:
            return cand, "new"
    # a file in a folder the build itself makes (a new plugin or app: `apps/devconsole/plugins/deals/model.ts`): the
    # path as written, when it sits somewhere inside the repo's own folders (its first two levels exist). Until Dec 27
    # 2026 these were dropped, and every step of a new app was left with no file and ran alone
    parts = p.split("/")
    if len(parts) >= 4 and (repo / parts[0] / parts[1]).is_dir():
        return p, "new"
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


_COMMON = set("""this that with from into when then them they their there what which while where will would should could
also each every only make made makes keep kept same other than more most some step steps file files plan plans build
builds work works does done just like need needs today used uses using have been were it's isn't don't can't""".split())


def _stems(text: str) -> set[str]:
    """The words of a text worth matching against file paths: four letters or more, common words left out, cut to their
    first five letters (`splitter` and `split` meet)."""
    return {w[:5] for w in _fold(text).split() if len(w) >= 4 and w not in _COMMON}


def forecastable(f: str) -> bool:
    """A file the model pass is shown: code and documents, never a picture, an archive, a lock file, a build's report
    or a status and notes file."""
    return not NOT_CODE_RE.search(f) and not f.startswith(NOT_CODE_DIRS) and not notes.is_notes(f)


def index_of(by_scope: dict[str, list[str]], words: str, cap: int = INDEX_MAX) -> tuple[list[str], int]:
    """The model pass's file list from the places a split looks ({scope: its files}) → (the list, how many there were).
    The smallest places go in whole, so the app or plugin a plan works in is never crowded out by a big folder beside
    it; a place that does not fit in what is left is cut to its likeliest files by the steps' words (pick_index)."""
    seen: set[str] = set()
    out: list[str] = []
    total = 0
    sized = sorted(((sc, [f for f in dict.fromkeys(fs) if forecastable(f)]) for sc, fs in by_scope.items()), key=lambda x: len(x[1]))
    for _sc, fs in sized:
        fs = [f for f in fs if f not in seen]
        seen.update(fs)
        total += len(fs)
        out += pick_index(fs, words, max(0, cap - len(out)))
    return sorted(out), total


def pick_index(files: list[str], words: str, cap: int = INDEX_MAX) -> list[str]:
    """At most `cap` of some files: the ones whose path shares the most of the steps' words first (the rest in path
    order), then shown in path order. Every file when they all fit."""
    if len(files) <= cap:
        return list(files)
    if cap <= 0:
        return []
    stems = _stems(words)

    def score(f: str) -> int:
        parts = {t[:5] for t in re.split(r"[^a-z0-9]+", f.lower()) if len(t) >= 4}
        return len(stems & parts)

    ranked = sorted(range(len(files)), key=lambda i: (-score(files[i]), i))[:cap]
    return [files[i] for i in sorted(ranked)]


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
        + " Name real files from the list below; a file that does not exist yet is fine when the step creates it (its folder must exist). Name every file the step will change, and only those: never a whole folder."
        + " Count the files a step changes along the way, not only the one it is about: the test beside a file it changes, the file that starts or serves the screen it adds to, and a file an earlier step creates that this step adds to (name it in both steps, with the same path).",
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

def fills(step: dict[str, Any], repo: Path | None = None) -> bool:
    """The splitter fills a step that lists no files (or only the status and notes files, which are no one's), one it
    filled itself before, or one whose list holds a folder (a scope, not a file). A list of files a person named, and
    nothing else, is kept as it is."""
    named, folders = plan_list(step, repo)
    return (not named and not folders) or step.get("filesFrom") == "splitter" or bool(folders)


def split(item: dict[str, Any], repo: Path, asker: Callable[[str, Path], tuple[str, str]] | None = None,
          keep: bool = False) -> dict[str, Any]:
    """Every step's files and the steps it waits for, before the build starts.
    → {steps: [{id, files, filesFrom, filled, after, from, why, scope, folders, notes}], by: rules | rules+model,
       model: {asked, error, dropped, index: {shown, total}}, log: []}
    `files` are repo files (or new files a step creates), never folders: a folder in the plan's list is a scope (where
    the splitter looks, `scope`), never a file. Files a person named are kept as they are (`from` plan). Every step left
    without a real file goes through the model pass with the file list of its scopes. `filled` = the step's files are
    the splitter's to report (filesFrom splitter); `after` = ids of earlier steps whose work it needs, whatever their
    files. When the model pass was needed and could not be used, the files the words name stand (the log says so). keep: a step the splitter filled before with real files keeps them (worked out before the build was taken).
    The status and notes files every step writes (notes.py) are never in `files`, whoever listed them: `notes` =
    the ones taken out of the step's own list (its list is then told to Build Studio without them)."""
    steps = list(item.get("steps") or [])
    names = plugin_names(repo)
    plan_text = f"{item.get('title') or ''}\n{item.get('notes') or ''}"
    plan_scopes = plugins_named(plan_text, names)
    known: list[list[str]] = []
    scopes: list[list[str]] = []
    folders_of: list[list[str]] = []
    src: list[str] = []
    looked: list[str] = list(plan_scopes)
    for s in steps:
        text = f"{s.get('title') or ''}\n{s.get('text') or ''}"
        named, folders = plan_list(s, repo)
        sc = list(dict.fromkeys([*folders, *plugins_named(text, names), *plan_scopes]))
        found: list[str] = []
        mine = s.get("filesFrom") == "splitter"
        if named and not mine:
            found, how = named, "plan"          # named one by one by a person: kept as they are
        elif named and keep:
            found, how = named, "before"        # worked out before the build was taken
        else:
            for p in paths_in(text):
                rp, kind = resolve(p, repo, sc)
                if kind in ("file", "new"):
                    found.append(rp)
                elif kind == "folder":
                    sc.append(rp)
            how = "text" if found else ""
        known.append(list(dict.fromkeys(found))[:MAX_FILES])
        scopes.append(list(dict.fromkeys(sc)))
        folders_of.append(folders if not mine else [])
        src.append(how)
        looked += sc
    looked = list(dict.fromkeys(looked))
    filled = [fills(s, repo) for s in steps]
    model: dict[str, Any] = {"asked": False, "error": "", "dropped": {}}
    m_deps: list[list[int]] = [[] for _ in steps]
    why: list[str] = ["" for _ in steps]
    # the model pass whenever the splitter itself has to say a step's files (the old Fable split, kept quick: one
    # call). Files the step's words name are kept and the model's are added: the words alone are too thin a forecast
    # (a file named in passing is not the list of what a step changes; proved on the desktop build, Dec 27 2026)
    if any(filled[i] and src[i] in ("", "text") for i in range(len(steps))):
        by_scope = {sc: list_files(repo, sc, SCOPE_MAX) for sc in looked}
        words = plan_text + "\n" + "\n".join(f"{s.get('title') or ''}\n{s.get('text') or ''}" for i, s in enumerate(steps) if filled[i] and src[i] in ("", "text"))
        index, total = index_of(by_scope, words)
        model["index"] = {"shown": len(index), "total": total}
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
                if filled[i] and src[i] in ("text", "") and ans["files"][i]:
                    known[i] = list(dict.fromkeys([*known[i], *ans["files"][i]]))[:MAX_FILES]
                    src[i] = "text+model" if src[i] == "text" else "model"
    known = [notes.strip(k)[0] for k in known]   # a model that names a status or notes file: never a step's file
    r_deps = rules_deps([{"text": f"{s.get('title') or ''}\n{s.get('text') or ''}", "files": known[i]} for i, s in enumerate(steps)])
    pos = {s["id"]: i for i, s in enumerate(steps)}
    out_steps = []
    for i, s in enumerate(steps):
        # a dependency is still a dependency: the step's own `after` (a person's, or worked out before the take) is kept
        own = [pos[a] for a in (s.get("after") or []) if isinstance(a, str) and pos.get(a, i) < i]
        after = sorted(set(r_deps[i]) | set(m_deps[i]) | set(own))
        out_steps.append({"id": s["id"], "files": known[i], "filesFrom": "splitter" if filled[i] else "plan", "filled": filled[i],
                          "after": [steps[j]["id"] for j in after], "from": src[i], "why": why[i],
                          "scope": scopes[i], "folders": folders_of[i], "notes": notes.strip(s.get("files"))[1]})
    return {"steps": out_steps, "by": "rules+model" if model["asked"] and not model["error"] else "rules", "model": model,
            "log": []}


def guesses(steps: list[dict[str, Any]], repo: Path) -> list[dict[str, Any]]:
    """Without the model pass: for every step the splitter may fill, {id, files} from its words alone (files may be [] =
    can't tell). Steps whose files the plan lists one by one are left out. (What a dry run shows.)"""
    r = split({"steps": steps}, repo, asker=lambda _p, _r: ("", "dry run: no model pass"))
    return [{"id": x["id"], "files": x["files"]} for x in r["steps"] if x["filled"]]


def signature(item: dict[str, Any]) -> str:
    """What the split of a build depends on (its words and its steps' lists): the same signature = the same answer."""
    return json.dumps([item.get("title"), item.get("notes"), [[s.get("id"), s.get("title"), s.get("text"), s.get("files"), s.get("filesFrom")]
                                                              for s in item.get("steps") or []]], sort_keys=True, default=str)


def needs_files(item: dict[str, Any], repo: Path | None = None) -> bool:
    """A queued build whose steps don't all hold real files yet: one lists none, or lists a folder (a scope). Its real
    files are worked out before it is taken, so the hold between builds compares real files, not folders."""
    return any((fills(s, repo) and s.get("filesFrom") != "splitter") or notes.strip(s.get("files"))[1] for s in item.get("steps") or [])


def _short(f: str) -> str:
    """A path in the split log: a plugin's files without the plugins folder in front."""
    for base in PLUGIN_DIRS:
        if f.startswith(base + "/"):
            return f.removeprefix(base + "/")
    return f


def explain(groups: list[list[str]], steps: list[dict[str, Any]], result: dict[str, Any] | None = None) -> list[str]:
    """The split log: one line per round (what runs side by side) and per step (its files, where they came from, and why
    it is in its round, not an earlier one). Steps are numbered in the plan's order."""
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    by_id = {s["id"]: s for s in steps}
    info = {x["id"]: x for x in (result or {}).get("steps") or []}
    where = {sid: n for n, g in enumerate(groups) for sid in g}
    src_words = {"plan": "the plan's list", "before": "worked out before it was taken", "text": "named in its text", "model": "the model pass", "text+model": "its text and the model pass", "": "none found"}
    lines: list[str] = []
    m = (result or {}).get("model") or {}
    if m.get("asked"):
        lines.append("model pass: " + (f"not used ({m['error']})" if m.get("error") else "named files and dependencies"))
        ix = m.get("index") or {}
        if int(ix.get("total") or 0) > int(ix.get("shown") or 0):
            lines.append(f"model pass: the file list was cut to {ix['shown']} of {ix['total']} files in the places it looks "
                         "(small places whole, then the likeliest by the steps' words)")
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
            reasons.append("no file found: runs alone" + (f" (model pass not used: {m['error'][:120]})" if m.get("error")
                                                          else " (the model pass named none)" if m.get("asked") else ""))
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
        shown = ", ".join(_short(f) for f in files[:4]) + (f" +{len(files) - 4}" if len(files) > 4 else "")
        lines.append(f"step {num[sid]} (round {(g or 0) + 1}): {shown or 'no files'} [{src_words.get(x.get('from', 'plan' if s.get('filesFrom') == 'plan' else ''), 'none found')}]; {'; '.join(reasons)}")
        if x.get("folders"):
            lines.append(f"step {num[sid]}: the plan's folders are where it looks and works, not files it shares: "
                         + ", ".join(_short(f) for f in x["folders"][:4]) + (f" +{len(x['folders']) - 4}" if len(x["folders"]) > 4 else ""))
        if x.get("notes"):
            lines.append(f"step {num[sid]}: status and notes files are not counted, its lines go in its own notes file: "
                         + ", ".join(x["notes"][:4]) + (f" +{len(x['notes']) - 4}" if len(x["notes"]) > 4 else ""))
    for sid, dr in (m.get("dropped") or {}).items():
        if sid in num:
            lines.append(f"step {num[sid]}: dropped from the model's list (a folder or not a repo path): {', '.join(dr)}")
    return lines
