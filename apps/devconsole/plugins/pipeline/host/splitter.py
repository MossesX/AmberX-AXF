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
- **A check step a person wrote waits for every step before it** (`PROVES_RE`: a plan's step that begins "Prove …"):
  it needs their work, whatever the files and whether or not the model pass answers. The splitter never makes such
  a step itself (Dec 31 2026, below).
- **Same folder is not a clash.** Steps wait on each other only when they list the same file (Build Studio's groups);
  a new file a step creates is its own. A design's build steps (Dec 30 2026) do not even wait for that: their waits are
  the design's "dependsOn" (and a person's own check step, which waits for all before it), their files the design's "files", never paths their text mentions; two
  side by side on one file each get a worktree of their own and host/together.py brings the work together.
- **Wait-for-a-step** (`after`): a step that needs another step's work (the fixer using the fix store) is held until
  that step is done, whatever their files (Build Studio's groups put it after the group holding that step).
- **A split log** (`explain`): each step's files and where they came from, and why a step is in its round: it starts
  at once, it waits for a step's work, it shares a file with a step before it, or it lists no file and runs alone.
- **A build that could use more slots than it does** (`narrow`, Dec 29 2026): three or more steps, more than one
  step slot, and never two steps side by side. The split says so with what ties the steps together (the file they all
  change, the step whose work each needs, a step that lists no file), in the build's note and the split log, and the
  host tells Brett once (drive.py, `more-slots`).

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

**The splitter designs the build steps from the whole plan** (`design`, Dec 29 2026: the old rule brought back from
the original pipeline kept in this plugin (commit b55cb0029): `p2SplitPrompt` + `designSteps` + `normDesign`). Title, notes and every step of
the plan go to Fable as one brief; the plan's steps are planning notes, and it merges, cuts and reorders them into its
own build steps. It is told how many slots there are and cuts independent work so a build fills as many as it can.
Each step it makes has a title, full text, real files (checked against the repo as above), what it waits on and why,
minutes and a model; a step waits on another only when it needs its output. Nothing in the plan may be dropped: every
planning step names the build steps that cover it (`covers`), and an answer that misses one is refused and asked again
once. Exact words of Brett's, limits and tests in a planning step are carried into the build steps that cover it
(`must_carry`: asked for in the brief, and put in word for word when the answer left one out). If Fable cannot answer
it falls back to the way above (`split`: the plan's steps kept as they are) and says so loudly: `loud` holds the
build's note and the alert, and the same line goes to stderr; never silently. Kept as they were: files not folders,
the status and notes files left out, a check step a person wrote waits for everything.

**The splitter never makes a separate step that only tries out what the others built** (Dec 31 2026, Brett: "Why is
it even in every plan? I don't ask for it"; build p-9138be24). The brief used to name such a step as something a build
has, so Fable made one for plans that had none (desktop part 2, p-6b1ca5c2, step 7). Now the brief says: no build step
whose only work is to prove, try out, drill or check again what other steps built; each step tests its own work and
CI checks the whole; a check a planning step asks for goes into the step that builds the thing. A design that still
comes back with one (`made_up_checks`: a build step that is only a check, `CHECK_RE`, and covers no planning step that
is itself a check) is sent back once with the reason; if it comes back again the step is left out (`fold_checks`) and
nothing of it is dropped: its text, the planning steps it covers, its files and its minutes go to the step it was
about, and the waits of the steps left are fixed up (no gaps, no cycles, no step named that is gone). The one
exception: a check step a person wrote in the plan himself (a planning step that is itself a check) is kept as
written and still waits for the steps before it (`PROVES_RE`).

**The splitter picks the model of every step** (Dec 29 2026). Fable, while splitting, picks Fable or Opus for each
step it makes and says why in one line (`model`, `modelWhy` in its answer, in `split`'s model pass and in `design`);
that pick is what runs (the host reports it to Build Studio as the step's `splitModel`). A model set by hand always
wins (`hand_model`: on the step, else on the whole plan): the splitter is told so and never picks over it, and in a
design every build step that does the work of a planning step with a model set by hand keeps that model (Fable when
two of them differ: up, never down). Build Studio's word lists (adviseModel) are only the fallback, for a step the
splitter could not answer for; every step says who picked (`modelBy`: hand | splitter | words) and the split log says
it too (`model_lines`). Never Sonnet or Haiku: such a pick is not taken.

**The splitter cuts to fill every slot, and its split is scored before the build starts** (Dec 31 2026, build
p-a22af5e9; Brett: "This pipeline should take up all the slots. I need speed."). The design uses the modules beside
this file:
- the brief (split_brief.py): the goal in numbers (every slot full from the first minute, the longest chain as short
  as it can be, a step about 10 to 15 minutes, as many steps as that takes), shapes first, real waits only, tests once
  at the end and the splitter's own say. The old rule that two steps on the same file cannot run at the same time is
  out of the brief: steps on different parts of one file start together (host/together.py, host/join.py).
- files split first (file_split.py, clashes.py): before it cuts, the splitter gets each file's size and how many steps
  want it (`file_brief`: the plan's steps), and after it cut, the same from its own build steps (`split_files_first`).
  A file three or more steps change and over about 400 lines, or one two steps change that keeps clashing, gets a
  short first step that moves it into pieces with nothing changed in how it works; the steps that want it wait only
  for that. A file that cannot be split safely is left whole, the log says why, and the steps work side by side.
- the score (split_score.py): the split is run on paper (`as_scored` → `score`). With fewer than four of six slots
  busy on average and work that could be cut further (`could_cut`: a step over 15 minutes, or a wait that names no
  exact thing; and a build of over half an hour on paper, `SEND_BACK_OVER`: under that another ask of Fable takes
  longer than it could save), it goes back to Fable once, and only once, with exactly what is in the way; the better
  of the two is used (`better`; an answer that does not pass or drops a planning step is not). A plan that really is small is left
  small and says so.
- the log: the first line is the split in one plain line ("14 steps, about 45 minutes, 5 of 6 slots busy; the
  longest wait is ..."), then which steps got a quick check and why, and which files were split first or left whole.
- a quick check (`quick_check_of`): each step may carry "quickCheck": null or {"files": [...], "why": "..."}; it is
  checked with the rest of the answer (real files only, never a folder or the whole set, a reason given) and kept on
  the step, in the design and in `split`. The splitter decides it and needs nobody's yes.
- the last builds' numbers (`last_numbers`: history_brief.py, clashes.py and, when it is there, build_stats.py) go
  into the brief: how long steps like these really took, which files clashed and what made builds wait.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

from . import clashes, file_split, history_brief, notes, split_brief, split_score

PLUGINS = "apps/devconsole/plugins"   # the new console's plugins: every build goes there now
PLUGIN_DIRS = [PLUGINS, "apps/console-web/plugins"]   # the old console's are still read, so a step that names one is placed
MAX_FILES = 40
INDEX_MAX = 1500         # repo files listed in the model pass's prompt (small places whole, then the likeliest by the steps' words)
SCOPE_MAX = 50000        # files read from the places a split looks, before they are cut to INDEX_MAX
ASK_TIMEOUT_S = 420      # the old SPLIT_TIMEOUT_MS: Fable thinking through a big plan took 172 s (Nov 20 2026)
# The design writes every build step's full text, so it takes far longer than naming files: measured on real plans, Dec 29
# 2026 (6 planning steps → 13 build steps: 318 s; 11 → 13: 325 s; 22 → 39: 656 s). Under 420 s the 22-step plan fell back.
DESIGN_TIMEOUT_S = 780
PASS_ENDS = "AXF_PIPELINE_PASS_ENDS"   # when the pass that is asking must be over (epoch seconds, set by drive.py): no call outlives it
ASK_RESERVE_S = 60       # left of the pass after a model call, to report what it answered
ASK_MIN_S = 60           # with less than this to give, the model is not asked at all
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
# Until Dec 31 2026 this said two steps that change the same file cannot run at the same time. They can: each works in
# a copy of its own and the pipeline puts the work together (host/together.py, host/join.py), so the rule is out
FILES_RULE = ('Files: give every step "files", the repo paths (files or folders) it changes. Cut the work so independent steps '
              'have their own files where they can. Steps that change different parts of the same file start at the same time, '
              'each in a copy of its own, and the pipeline puts their work together: a shared file is no reason to wait.')

_EXT = r"(?:mjs|cjs|js|jsx|ts|tsx|py|json|md|sh|css|html|yml|yaml|kt|sql|toml)"
PATH_RE = re.compile(r"(?:^|[\s(`'\"\[,])((?:\.{0,2}/)?[\w@.-]+(?:/[\w@.*-]+)+/?|[\w@-]+(?:\.[\w-]+)*\." + _EXT + r")(?=$|[\s)`'\"\],;:.!?])")
CONTINUES_RE = re.compile(r"^(?:and\s+)?(?:then\b|after\s+(?:that|this|which)\b|afterwards\b|next\b[,:]|finally\b|lastly\b|"
                          r"once\s+(?:that|this|it)\b|when\s+(?:that|this)\s+is\b|with\s+(?:that|this)\b|"
                          r"using\s+(?:that|this|it|the\s+(?:result|output))\b|building\s+on\b|on\s+top\s+of\s+(?:that|this)\b)", re.I)
NAMES_STEP_RE = re.compile(r"\b(?:(?:step|item|part)\s+#?(\d{1,2})|s(\d{1,2}))\b", re.I)
PROVES_RE = re.compile(r"^prove\b", re.I)   # "Prove it …", "Prove the skins …": a check step a person wrote in the plan; it waits for every step before it
# a step that is only a check of what other steps built, by how its title or its text begins: prove, try out, drill,
# check again. A person's planning step that reads so is kept; a build step the designer made up so is never taken
CHECK_RE = re.compile(r"^(?:prove\b|proof\s+(?:of|that|it)\b|try\s+(?:it\s+|them\s+|everything\s+|the\s+\w+\s+)?out\b|drill\b|"
                      r"check\s+(?:it\s+|them\s+|everything\s+|the\s+\w+\s+)?again\b|re-?check\b|"
                      r"(?:a\s+|the\s+)?(?:final|last|end[- ]to[- ]end|whole[- ]build)\s+(?:check|test|proof|drill|click[- ]through|run[- ]through)\b|"
                      r"click[- ]through\b|run[- ]through\b|smoke[- ]test\b|"
                      r"(?:verify|test|check)\s+(?:it\s+all|everything|the\s+whole|what\s+the\s+(?:other\s+)?steps)\b)", re.I)


def is_check(title: Any, text: Any = "") -> bool:
    """A step that is only a check of what other steps built: its title, or its text, begins that way (CHECK_RE)."""
    return bool(CHECK_RE.match(str(title or "").strip()) or CHECK_RE.match(str(text or "").strip()))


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


# ── who picks a step's model: a person's pick, else the splitter's, else Build Studio's word lists ─────────────────

MODELS = ("Fable", "Opus")   # never Sonnet or Haiku (framework/schemas/model-policy.json)
MODEL_GUIDE = {   # the old MODEL_GUIDE (web/orchestrator-core.mjs), word for word
    "Fable": "Cross-port contracts, kernel/engine internals, schema + migration design, heavy refactors, anything that changes how GUIs work across apps.",
    "Opus": "Everything else: plugin UI on the framework, servers, routes, tests, docs, wiring, security work.",
}
MODEL_RULE = ('Model: give every step "model", Fable or Opus, and "modelWhy", one line saying why that model. Opus by default. '
              f"Fable ONLY for: {MODEL_GUIDE['Fable']} Opus for: {MODEL_GUIDE['Opus']} Never Sonnet or Haiku. "
              "A model set by hand always wins: where one is marked [model set by hand], keep it and do not pick another.")
MODEL_WHY_MAX = 200


def model_id(v: Any) -> str:
    """A model as it is named → `fable`, `opus` or `` (anything else, Sonnet and Haiku included)."""
    m = str(v or "").strip().lower()
    return m if m in ("fable", "opus") else ""


def hand_model(step: dict[str, Any], item: dict[str, Any] | None = None) -> tuple[str, str]:
    """The model a person set by hand for a step → (fable | opus | "", where: step | plan | ""). The step's own pick
    first, else the whole plan's. A step as Build Studio hands it over carries its hand pick in `modelPick` (`model`
    is then the model it runs on, whoever picked); a plain step carries it in `model`."""
    own = model_id(step.get("modelPick") if "modelPick" in step else step.get("model"))
    if own:
        return own, "step"
    whole = model_id((item or {}).get("model"))
    return (whole, "plan") if whole else ("", "")


def read_pick(r: dict[str, Any], n: int, said: list[str], what: str = "step") -> tuple[str, str]:
    """The splitter's own pick in one entry of its answer → (fable | opus | "", why in one line). A pick that is not
    Fable or Opus is not taken (`said` gets the line): the word lists decide for that step."""
    raw = str(r.get("model") or "").strip()
    m = model_id(raw)
    if raw and not m:
        said.append(f"{what} {n}: the splitter named {raw[:20]!r} as its model: only Fable or Opus, never Sonnet or Haiku; not taken")
    why = " ".join(str(r.get("modelWhy") or "").split())[:MODEL_WHY_MAX]
    return m, (why or "the splitter gave no reason") if m else ""


def model_lines(steps: list[dict[str, Any]], asked: bool = True, error: str = "") -> list[str]:
    """The split log's lines about who picked the models: one line of counts, and one per step the splitter did not
    answer for (the word lists in Build Studio decide there). Build Studio adds the line of each step's model."""
    by = [x.get("modelBy") or "words" for x in steps]
    n = len(steps)
    if not n:
        return []
    bits = [f"the splitter picked {by.count('splitter')} of {n}"]
    if by.count("hand"):
        bits.append(f"{by.count('hand')} set by hand (kept)")
    left = [i + 1 for i, b in enumerate(by) if b == "words"]
    if left:
        reason = error[:160] if error else "it named no model of its own, Fable or Opus, for them" if asked else "it was not asked"
        bits.append(f"{len(left)} left to Build Studio's word lists, the fallback (step {', '.join(map(str, left[:20]))}: the splitter could not answer: {reason})")
    return ["models: " + "; ".join(bits)]


# ── the model pass (old askSplitter: a one-shot Fable call, no tools) ────────────────────────────────────────────────

ASK_ARGS = ["-p", "--output-format", "json", "--max-turns", "1", "--tools", "", "--strict-mcp-config",
            "--settings", json.dumps({"disableAllHooks": True})]


def _model_id() -> str:
    try:
        pol = json.loads((Path(__file__).resolve().parents[5] / "framework/schemas/model-policy.json").read_text())
        return pol["ids"]["fable"]
    except (OSError, ValueError, KeyError):
        return "fable"


def budget(limit: int, now: float | None = None) -> int:
    """The seconds one model call may take: `limit`, or less when the pass that asks ends sooner (PASS_ENDS, less
    ASK_RESERVE_S). A pass is cut off by its cron line's own time cap; a call still running then would be lost and
    asked again by the next pass, for ever and without a word. Outside a pass (a dry run, a test) it is `limit`."""
    try:
        left = float(os.environ.get(PASS_ENDS) or "") - (time.time() if now is None else now) - ASK_RESERVE_S
    except ValueError:
        return int(limit)
    return int(max(0, min(limit, left)))


def ask(prompt: str, repo: Path, limit: int = 0) -> tuple[str, str]:
    """Run the split prompt through the model: (answer text, error). AXF_PIPELINE_SPLITTER = a shell command that reads
    the prompt on stdin and prints the answer (tests; `off` = no model pass). Else the Claude CLI on this host, on a
    login copy (deploy/claude-login.mjs, the account deploy/claude-workers.mjs routes to), Fable, no tools.
    `limit` = the seconds it may take (default ASK_TIMEOUT_S; the design asks with DESIGN_TIMEOUT_S), never past the
    end of the pass (`budget`)."""
    cmd = os.environ.get("AXF_PIPELINE_SPLITTER", "")
    if cmd == "off":
        return "", "the model pass is off (AXF_PIPELINE_SPLITTER=off)"
    if cmd:
        try:
            r = subprocess.run(["bash", "-c", cmd], input=prompt, capture_output=True, text=True, timeout=180)
        except subprocess.TimeoutExpired:
            return "", "the splitter command timed out"
        return (r.stdout, "") if r.returncode == 0 else ("", f"splitter exit {r.returncode}: {(r.stderr or r.stdout).strip()[:300]}")
    want = int(limit or ASK_TIMEOUT_S)
    secs = budget(want)
    if secs < ASK_MIN_S:
        return "", f"no time left in this pass to ask the model ({secs} s of the {want} s it may take)"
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
                               capture_output=True, text=True, timeout=secs)
        except subprocess.TimeoutExpired:
            return "", f"the model pass took over {secs} s" + (f" (what was left of this pass; it may take {want} s)" if secs < want else "")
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
        MODEL_RULE,
        "You have no tools and cannot read the repository: answer from the plan and the file list below alone, in this one reply.",
        'Answer with JSON only, no prose: {"steps":[{"step":"s1","files":["…"],"dependsOn":[],"why":"<one short line: what it changes; what it needs from another step, if anything>","model":"Fable|Opus","modelWhy":"<one line: why that model>"}]} with one entry per step, in order.',
        "", f"Build: {str(item.get('title') or '')[:300]}",
    ]
    if item.get("notes"):
        lines.append(f"Notes:\n{str(item['notes'])[:4000]}")
    lines.append("Steps:")
    for i, s in enumerate(steps):
        had = f" [files it names: {', '.join(known[i])}]" if known[i] else ""
        hm, where = hand_model(s, item)
        if hm:
            had += f" [model set by hand{' for the whole plan' if where == 'plan' else ''}: {hm.title()}, keep it]"
        lines.append(f"s{i + 1}. {str(s.get('title') or '')[:400]}{had}" + (f"\n    {str(s.get('text') or '')[:1500]}" if s.get("text") else ""))
    if index:
        lines += ["", "Repo files in the places this plan works (paths are repo-relative):", *index]
    return "\n".join(lines)


def read_answer(answer: Any, n: int, repo: Path, scopes: list[str]) -> dict[str, Any]:
    """The model's answer → {files: [[…]…], deps: [[…]…], why: […], dropped: [[…]…], picks: [(model, why)…], said, problems}.
    Files are checked like the step's own words (resolve): folders and paths that are neither a repo file nor a new file
    in an existing folder are dropped. Any problem = the answer is not used. `picks` = the splitter's model for each
    step (fable | opus) and its one line why; a step it names no model for, or one that is not Fable or Opus, has
    ("", "") and the rest of the answer still stands (`said` = the lines about picks not taken)."""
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
    picks: list[tuple[str, str]] = []
    said: list[str] = []
    for i in range(n):
        r = rows[i] if i < len(rows) and isinstance(rows[i], dict) else {}
        picks.append(read_pick(r, i + 1, said))
        fs, dr = [], []
        for f in (r.get("files") if isinstance(r.get("files"), list) else []):
            p, kind = resolve(str(f), repo, scopes)
            (fs if kind in ("file", "new") else dr).append(p or str(f)[:200])
        files.append(list(dict.fromkeys(fs))[:MAX_FILES])
        dropped.append(dr)
        deps.append(split_deps(r.get("dependsOn", r.get("after")), i, n, problems) or [])
        why.append(str(r.get("why") or "")[:300])
    return {"files": files, "deps": deps, "why": why, "dropped": dropped, "picks": picks, "said": said, "problems": problems}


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
    → {steps: [{id, files, filesFrom, filled, after, from, why, scope, folders, notes, model, modelBy, modelWhy, quickCheck}],
       by: rules | rules+model, model: {asked, error, dropped, index: {shown, total}, said}, models: [log lines],
       quickChecks: {step id: {files, why}} (the steps that carry a quick check), log: []}
    Every step's model and who picked it: `modelBy` hand (`model` = the pick a person set on the step or on the whole
    plan: it always wins), splitter (`model` = Fable's own pick in the model pass, `modelWhy` its one line; with keep, a
    pick made before the build was taken, the step's `splitModel`, stands) or words (`model` "": the splitter could
    not answer for it, so Build Studio's word lists decide). The model pass is asked whenever a step has no model yet,
    not only when one needs files.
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
    # a build step of a design (it says which planning steps it covers): its files are the ones the design gave, and it
    # waits only on what the design said it waits on (Dec 30 2026, build p-3c090577). Paths its text merely mentions are
    # not files it changes, and no wait is added for a shared file or a step with no file: host/together.py gives a step
    # beside another its own worktree and brings a real clash together (on p-4e1ab339 the added waits cut 6 to 2)
    designed = [bool(s.get("covers")) or s.get("from") == "design" for s in steps]
    for k, s in enumerate(steps):
        text = f"{s.get('title') or ''}\n{s.get('text') or ''}"
        named, folders = plan_list(s, repo)
        sc = list(dict.fromkeys([*folders, *plugins_named(text, names), *plan_scopes]))
        found: list[str] = []
        mine = s.get("filesFrom") == "splitter"
        if designed[k]:
            found, how = named, "design" if named else ""   # the design's "files", never paths picked out of its text
        elif named and not mine:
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
    hand = [hand_model(s, item) for s in steps]
    # the splitter's pick of before (told to Build Studio when the queued build's files were worked out): kept at the take
    picks: list[tuple[str, str]] = [(model_id(s.get("splitModel")), " ".join(str(s.get("splitModelWhy") or "").split())[:MODEL_WHY_MAX]) if keep else ("", "") for s in steps]
    model: dict[str, Any] = {"asked": False, "error": "", "dropped": {}, "said": []}
    m_deps: list[list[int]] = [[] for _ in steps]
    why: list[str] = ["" for _ in steps]
    # the model pass whenever the splitter itself has to say a step's files (the old Fable split, kept quick: one
    # call). Files the step's words name are kept and the model's are added: the words alone are too thin a forecast
    # (a file named in passing is not the list of what a step changes; proved on the desktop build, Dec 27 2026)
    asks_files = [filled[i] and src[i] in ("", "text") and not designed[i] for i in range(len(steps))]
    if any(asks_files[i] or not (hand[i][0] or picks[i][0]) for i in range(len(steps))):
        by_scope = {sc: list_files(repo, sc, SCOPE_MAX) for sc in looked}
        words = plan_text + "\n" + "\n".join(f"{s.get('title') or ''}\n{s.get('text') or ''}" for i, s in enumerate(steps) if asks_files[i])
        index, total = index_of(by_scope, words)
        model["index"] = {"shown": len(index), "total": total}
        model["asked"] = True
        text, err = (asker or ask)(split_prompt(item, steps, known, index), repo)
        ans = read_answer(answer_json(text), len(steps), repo, looked) if not err else {"problems": [err]}
        if ans.get("problems"):
            model["error"] = "; ".join(ans["problems"][:3])[:300]
        else:
            m_deps = [[] if designed[i] else d for i, d in enumerate(ans["deps"])]   # a design step's waits are the design's
            why = ans["why"]
            model["said"] = ans["said"][:20]
            picks = [ans["picks"][i] if ans["picks"][i][0] else picks[i] for i in range(len(steps))]
            for i, s in enumerate(steps):
                if ans["dropped"][i]:
                    model["dropped"][s["id"]] = ans["dropped"][i][:5]
                if asks_files[i] and ans["files"][i]:
                    known[i] = list(dict.fromkeys([*known[i], *ans["files"][i]]))[:MAX_FILES]
                    src[i] = "text+model" if src[i] == "text" else "model"
    known = [notes.strip(k)[0] for k in known]   # a model that names a status or notes file: never a step's file
    # a build step of a design (it says which planning steps it covers) waits on what Fable said it waits on, kept below as
    # its own `after`: its words are not read for "step 2" or "Then …". They are Fable's and the plan's, carried in word for
    # word, and name the PLAN's steps ("From the plan's step 1 …" made every build step wait for build step 1: found by the
    # first real build of a design, Dec 29 2026). Since Dec 30 2026 two build steps on one file are not put in order either
    # (only the plan's own steps are): "Prove it …" still waits for every step before it
    r_deps = rules_deps([{"text": "" if designed[i] else f"{s.get('title') or ''}\n{s.get('text') or ''}", "files": [] if designed[i] else known[i]}
                         for i, s in enumerate(steps)])
    for i, s in enumerate(steps):
        if designed[i] and (PROVES_RE.match(str(s.get("title") or "")) or PROVES_RE.match(str(s.get("text") or "").strip())):
            r_deps[i] = list(range(max(0, i - 20), i))
    pos = {s["id"]: i for i, s in enumerate(steps)}
    out_steps = []
    for i, s in enumerate(steps):
        # a dependency is still a dependency: the step's own `after` (a person's, or worked out before the take) is kept
        own = [pos[a] for a in (s.get("after") or []) if isinstance(a, str) and pos.get(a, i) < i]
        after = sorted(set(r_deps[i]) | set(m_deps[i]) | set(own))
        hm, where = hand[i]
        who = ({"model": hm, "modelBy": "hand", "modelWhy": "set by hand for the whole plan" if where == "plan" else "set by hand on the step"} if hm
               else {"model": picks[i][0], "modelBy": "splitter", "modelWhy": picks[i][1]} if picks[i][0]
               else {"model": "", "modelBy": "words", "modelWhy": ""})
        out_steps.append({"id": s["id"], "files": known[i], "filesFrom": "splitter" if filled[i] else "plan", "filled": filled[i],
                          "after": [steps[j]["id"] for j in after], "from": src[i], "why": why[i],
                          "scope": scopes[i], "folders": folders_of[i], "notes": notes.strip(s.get("files"))[1], **who,
                          "quickCheck": quick_check_of(s.get("quickCheck"))[0]})   # the splitter's own say, kept on the step
    return {"steps": out_steps, "by": "rules+model" if model["asked"] and not model["error"] else "rules", "model": model,
            "models": [*model_lines(out_steps, model["asked"], model["error"]), *model["said"]],
            "quickChecks": {x["id"]: x["quickCheck"] for x in out_steps if x["quickCheck"]}, "log": []}


# ── the design: Fable makes the build steps from the whole plan (the old rule, brought back Dec 29 2026) ─────────────
#
# Patched from the original pipeline kept in this plugin (commit b55cb0029: `p2SplitPrompt` in pipeline-core.mjs, `designSteps` in
# pipeline2.mjs, `normDesign` / `fallbackDesign` in framework/core/pipeline-status.mjs). The plan's steps are planning
# notes: title, notes and every step go to Fable as one brief and it merges, cuts and reorders them into its own build
# steps, cut so a build fills as many slots as it can. What this copy adds to the old rule: nothing in the plan may be
# dropped (every planning step names the build steps that cover it; an answer that misses one is refused and asked
# again once), exact words, limits and tests are carried into the covering steps (and put there word for word when the
# answer left them out), files are checked against the repo as in `split`, and a fallback is never silent.

DESIGN_MAX_STEPS = 40    # the old DESIGN_MAX_STEPS
PLANNING_MAX = 100       # the old PLANNING_MAX
STEP_MAX_MINUTES = 30    # Build Studio's step time cap (`step-cap`, 30 by default); the old rule's cap was 15
DESIGN_TEXT_MAX = 12000  # one build step's full text, with what was carried into it
COVER_RULE = ('Nothing in the plan may be dropped. The planning steps are numbered p1, p2, … below. Give every build step "covers", '
              'the ids of the planning steps whose work it does (all of it or a part); every planning step must be in the "covers" '
              'of at least one build step, and all of its work must be in the build steps that cover it. An answer that leaves a '
              'planning step uncovered is refused.')
CARRY_RULE = ('Carry, word for word, into the text of the build steps that cover a planning step: every exact quote of Brett\'s '
              '(anything in quotation marks), every limit (numbers, caps, "never", "always", "only", "at most", "at least") and '
              'every test or check it names. Do not reword, shorten or sum them up.')
NO_CHECK_RULE = ('No build step whose only work is to prove, try out, drill or check again what other steps built: a build has no such step. '
                 'Each step tests its own work in its own step, and CI checks the whole. When a planning step asks for a check, the test for it goes '
                 'into the build step that builds the thing, with the words of the check carried in. The one exception: a planning step that is '
                 'itself a check of its own, written in the plan by a person (marked below), is kept as a build step as it is written, and it depends '
                 'on every step before it. A check step you make up yourself is refused.')
PERSON_CHECK = "[a check of its own, written in the plan by a person: keep it as a build step, as written]"
FALLBACK_LOUD = "SPLITTER FELL BACK"   # how a fallback starts, on the build's note and in the alert: never silent
SENT_BACK = ("Your last answer passed, and it was worked out on paper before the build takes it. It leaves slots empty. Answer again, whole, "
             "with the work cut further; the better of your two answers is the one that is built.")
SPLIT_MINUTES = 10       # the short first step that moves a big file into pieces
QUICK_WHY_MAX = 300
# a split is sent back only when the build takes longer than this on paper (minutes): a design answer takes Fable 5 to
# 11 minutes (DESIGN_TIMEOUT_S above), so under about half an hour another ask costs more than a wider cut could save
SEND_BACK_OVER = 30

_QUOTE_RE = re.compile(r"“([^”\n]{8,600})”|\"([^\"\n]{8,600})\"")
_LIMIT_RE = re.compile(r"\d|\b(?:never|always|only|at\s+most|at\s+least|no\s+more\s+than|no\s+less\s+than|not\s+more\s+than|must(?:\s+not)?|"
                       r"may\s+not|cap(?:ped|s)?|limit(?:s|ed)?|max(?:imum)?|min(?:imum)?|refused?|fails?|"
                       r"tests?|tested|checks?|checked|proves?|proof)\b", re.I)
_SENT_RE = re.compile(r"(?<=[.!?])\s+(?=[A-Z“\"`(])|\n+")


def _flat(s: str) -> str:
    """A text as it is compared: one line, straight quotes, lower case."""
    s = str(s or "").replace("“", '"').replace("”", '"').replace("‘", "'").replace("’", "'")
    return " ".join(s.split()).lower()


def must_carry(text: str) -> list[str]:
    """The lines of a planning step that may not be lost: its exact quotes (anything in quotation marks), and every
    sentence holding a limit (a number, never / always / only / at most / at least / must / cap …) or a test or check.
    Each as it is written (one line). A sentence holding a quote stands for the quote."""
    text = str(text or "")
    out: list[str] = []
    for sent in _SENT_RE.split(text):
        sent = " ".join(sent.split()).strip(" -•*")
        if len(sent) >= 8 and (_LIMIT_RE.search(sent) or _QUOTE_RE.search(sent)) and sent not in out:
            out.append(sent[:1200])
    flat = [_flat(x) for x in out]
    for m in _QUOTE_RE.finditer(text):   # a quote cut in two by the sentence split
        q = " ".join((m.group(1) or m.group(2)).split())
        if not any(_flat(q) in f for f in flat):
            out.append(f'"{q}"')
            flat.append(_flat(q))
    return out[:60]


def planning_of(item: dict[str, Any]) -> list[dict[str, Any]]:
    """The plan's steps as planning notes: [{id, n, title, text, files, model, minutes}] in the plan's order. `model` =
    the model a person set by hand on that step (fable | opus), else ""."""
    out = []
    for i, s in enumerate(list(item.get("steps") or [])[:PLANNING_MAX]):
        out.append({"id": str(s.get("id") or f"p{i + 1}"), "n": i + 1, "title": str(s.get("title") or "").strip(),
                    "text": str(s.get("text") or "").strip(), "files": notes.strip(s.get("files"))[0],
                    "model": hand_model(s)[0], "minutes": s.get("minutes")})
    return out


def design_prompt(item: dict[str, Any], slots: int = 1, index: list[str] | None = None, max_minutes: int = STEP_MAX_MINUTES,
                  refused: list[str] | None = None, files: str = "", history: str = "", back: str = "") -> str:
    """The one brief for Fable: title, notes and every step of the plan, whole (the old p2SplitPrompt, patched: the
    coverage and carry rules, real files from the list, how many slots there are; since Dec 31 2026 the goal in
    numbers, shapes first, real waits only and the quick check, from split_brief.py). `refused` = why its last answer
    was not taken, when it is asked again. `files` = the sizes of the files and how many steps want each
    (`file_brief`), `history` = the last builds' numbers (`last_numbers`), `back` = what is in the way of full slots,
    when a split that passed is sent back once (split_score.in_the_way)."""
    plan = planning_of(item)
    slots = max(1, int(slots or 1))
    lines = [
        "You are the AmberX AXF build pipeline's splitting stage. Design the build steps for the plan below.",
        "The plan's steps are planning notes, not build steps: merge, cut and reorder them into your own build steps as the work needs.",
        f"Each build step is a separate headless Claude Code session in its own git worktree; there are {slots} step slot{'' if slots == 1 else 's'}, so up to {slots} "
        f"run at the same time, and their branches land as one PR. So cut the work into independent steps: a build fills as many slots as it "
        f"has steps that can start. With {slots} slot{'' if slots == 1 else 's'}, aim for {slots} step{'' if slots == 1 else 's'} that can start at once whenever the work "
        "can be cut that way.",
        split_brief.goal_text(slots),
        split_brief.shapes_first_text(),
        DEPENDS_RULE + ' A step waits on another only when it needs its output; a step that does says so in "why": the exact thing it needs from that step.',
        split_brief.waits_text(),
        NO_CHECK_RULE,
        split_brief.quick_check_text(),
        split_brief.split_step_schema_note(),
        FILES_RULE.replace("(files or folders)", "(files only, never a folder)")
        + " Name real files from the list below; a file that does not exist yet is fine when the step creates it. Name every file the step will change, and only those: "
        "the test beside a file it changes, the file that starts or serves the screen it adds to, and a file an earlier step creates that this step adds to (name it in "
        "both steps, with the same path). Files a planning step names are kept by the build steps that cover it. Never list the status and notes files "
        "(_claude/THREADS.md, _claude/memory/STATUS.md, _claude/memory/decisions.md, tracker.json): every step writes its lines in a notes file of its own.",
        COVER_RULE,
        CARRY_RULE,
        f'Every build step has: "title" (one short line), "text" (the full text of the work: everything its session needs, since it sees only its own step), '
        f'"files", "dependsOn", "why", "minutes" (whole minutes, {max_minutes} or less), "model", "modelWhy" and "quickCheck". 1 to {DESIGN_MAX_STEPS} steps; each is one concrete piece of '
        "work ending in something that can be committed.",
        MODEL_RULE + " A build step that does the work of a planning step marked that way runs on that model (Fable when two of them differ)."
        + (f" The whole plan's model was set by hand: {model_id(item.get('model')).title()}; every step runs on it." if model_id(item.get("model")) else ""),
        "You have no tools and cannot read the repository: design from the plan and the file list below alone, in this one reply.",
        'Answer with JSON only, no prose: {"steps":[{"title":"…","text":"…","files":["…"],"dependsOn":[],"why":"<what it changes; what it needs from each step it waits on>",'
        '"minutes":<n>,"model":"Fable|Opus","modelWhy":"<one line: why that model>","covers":["p1"],"quickCheck":null}]}',
    ]
    if files:
        lines += ["", files]
    if history:
        lines += ["", history]
    if refused:
        lines += ["", "Your last answer was refused and nothing of it was kept. Answer again, whole, and put this right:", *(f"- {p}" for p in refused[:12])]
    if back:
        lines += ["", SENT_BACK, back]
    lines += ["", f"Build id: {str(item.get('id') or '')[:80]}", f"Title: {str(item.get('title') or '')[:300]}"]
    if item.get("notes"):
        lines.append(f"Notes:\n{str(item['notes'])[:20000]}")
    lines.append("Planning steps:")
    for p in plan:
        noted = f"{p['minutes']} min" if p["minutes"] else ""
        lines.append(f"p{p['n']}. {p['title'][:400]}" + (f" (noted: {noted})" if noted else "")
                     + (f" [model set by hand: {p['model'].title()}, keep it]" if p["model"] else "")
                     + (f" [files it names: {', '.join(p['files'][:MAX_FILES])}]" if p["files"] else "")
                     + (f" {PERSON_CHECK}" if is_check(p["title"], p["text"]) else "")
                     + (f"\n{p['text'][:8000]}" if p["text"] else ""))
    if index:
        lines += ["", "Repo files in the places this plan works (paths are repo-relative):", *index]
    return "\n".join(lines)


def _covers(v: Any, plan: list[dict[str, Any]], i: int, problems: list[str]) -> list[int]:
    """One build step's `covers` → planning indexes (0-based): `p<n>`, a number, or a planning step's own id."""
    by_id = {p["id"]: p["n"] - 1 for p in plan}
    out: list[int] = []
    for x in (v if isinstance(v, list) else [] if v is None else [v]):
        key = str(x).strip()
        m = re.fullmatch(r"p?(\d+)", key, re.I) if not isinstance(x, bool) else None
        at = by_id.get(key, int(m.group(1)) - 1 if m else -1)
        if not 0 <= at < len(plan):
            problems.append(f'build step {i + 1} covers "{key[:20]}", which is not a planning step')
        elif at not in out:
            out.append(at)
    return out


def made_up_checks(steps: list[dict[str, Any]], plan: list[dict[str, Any]]) -> list[int]:
    """The build steps of a design (as `read_design` holds them) that only check what other steps built and that no
    person asked for as a step: the step reads as a check (`is_check`) and covers no planning step that is itself a
    check. A check step a person wrote in the plan is not in the list. Nor is a design that is nothing but such steps
    (there is no step to give their work to)."""
    own = {p["n"] - 1 for p in plan if is_check(p["title"], p["text"])}
    out = [i for i, s in enumerate(steps) if is_check(s["title"], s["text"]) and not own & set(s["covers"])]
    return out if len(out) < len(steps) else []


def check_problem(i: int, s: dict[str, Any]) -> str:
    """Why a made-up check step is sent back: what the designer is told."""
    return (f'build step {i + 1} ("{s["title"][:80]}") only proves, tries out or checks again what other steps built, and no planning step is such a '
            "check: a build has no such step. Leave it out and put its tests into the steps that build what it checks (each step tests its own "
            "work, CI checks the whole); the planning steps it covers are covered by those steps")


def fold_checks(steps: list[dict[str, Any]], gone: list[int], max_minutes: int = STEP_MAX_MINUTES) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Leave the made-up check steps `gone` (indexes) out of a design, dropping nothing.
    → (the steps left, [{title, into: [indexes in the steps left]}]).
    The step a check was about: the steps it waited on (the ones it proves); if it named none, the other steps that do
    the work of the same planning steps; if there is none, the step before it (after it, when it was the first). Its
    text goes into each of them (each checks its own part, in its own step); the planning steps it covers, the files it
    names, its minutes (up to the cap) and a model set by hand go to the last of them. A step that waited on the check
    waits on what the check waited on. Then the steps are numbered again: waits only ever name an earlier step, so
    there is no gap, no cycle and no step named that is gone."""
    out_of = set(gone)
    left = [i for i in range(len(steps)) if i not in out_of]
    said: list[dict[str, Any]] = []
    for x in sorted(out_of):
        c = steps[x]
        about = [d for d in c["deps"] if d not in out_of]
        if not about:
            about = [i for i in left if set(steps[i]["covers"]) & set(c["covers"])]
        if not about:
            about = [max((i for i in left if i < x), default=min(left))]
        about = sorted(about)
        add = ("\n\nCheck your own work in this step (the design had a separate step that only checked what other steps built; a build has no such "
               f"step, so its work is here. Do the part of it that is about this step's work, as tests in this step):\n{c['title']}\n{c['text']}")
        for i in about:
            steps[i]["text"] += add   # never cut: nothing of the step may be dropped
            steps[i]["folded"] = [*steps[i].get("folded", []), c["title"]]
        last = steps[about[-1]]
        last["covers"] = list(dict.fromkeys([*last["covers"], *c["covers"]]))
        last["files"] = list(dict.fromkeys([*last["files"], *c["files"]]))
        last["dropped"] = [*last["dropped"], *c["dropped"]]
        last["carried"] = [*last["carried"], *c["carried"]]
        last["minutes"] = min(max_minutes, int(last["minutes"] or 0) + int(c["minutes"] or 0))
        if c["modelBy"] == "hand" and (last["modelBy"] != "hand" or (c["model"] == "fable" and last["model"] != "fable")):
            last.update(model=c["model"], modelBy="hand", modelWhy=c["modelWhy"])   # a model set by hand goes with its planning step: up, never down
        said.append({"title": c["title"], "into": about})
    def through(i: int, seen: frozenset[int] = frozenset()) -> list[int]:   # what step i's waits come to, with the steps that are gone taken out
        got: list[int] = []
        for d in steps[i]["deps"]:
            got += [d] if d not in out_of else through(d, seen | {i}) if d not in seen else []
        return got
    at = {i: k for k, i in enumerate(left)}
    kept = []
    for i in left:
        deps = sorted({at[d] for d in through(i) if d < i})
        kept.append({**steps[i], "deps": deps})
    return kept, [{"title": x["title"], "into": [at[i] for i in x["into"]]} for x in said]


def read_design(answer: Any, item: dict[str, Any], repo: Path, scopes: list[str], max_minutes: int = STEP_MAX_MINUTES,
                fold: bool = False) -> dict[str, Any]:
    """Fable's design → {steps: [{title, text, files, deps, why, minutes, model, modelBy, modelWhy, covers, dropped, carried, quickCheck}], problems, leftOut}.
    `quickCheck` is None or {files, why} (`quick_check_of`); one that is not taken leaves the step without and says why (`quickSaid`).
    A build step that only checks what other steps built, made up by the designer (`made_up_checks`), is a problem
    (the answer is sent back with the reason); with `fold` (it was sent back already) the step is left out and its
    work goes to the step it was about (`fold_checks`; `leftOut` = [{title, into: [step indexes]}]). A check step a
    person wrote in the plan is kept either way.
    `model` is fable or opus: the model a person set by hand where there is one (`modelBy` hand: on the whole plan, or
    on a planning step this build step covers; Fable when two of those differ), else Fable's own pick with its one
    line why (`modelBy` splitter; a step with neither a model nor its why is a problem).
    Checked like the old normDesign (text, whole minutes under the cap, Fable or Opus) and like `read_answer` (files
    against the repo: folders and paths that are neither a repo file nor a new one are dropped; dependsOn only earlier
    steps), plus what this rule adds: a title, a reason for every wait, and every planning step covered. Any problem =
    the answer is not used. Lines a planning step may not lose (must_carry) that no covering step holds are put into
    the covering steps word for word (`carried`)."""
    plan = planning_of(item)
    rows = answer if isinstance(answer, list) else (answer or {}).get("steps") if isinstance(answer, dict) else None
    if not isinstance(rows, list):
        return {"steps": [], "problems": ["no list of steps"]}
    problems: list[str] = []
    if not rows:
        problems.append("no steps")
    if len(rows) > DESIGN_MAX_STEPS:
        problems.append(f"at most {DESIGN_MAX_STEPS} steps, not {len(rows)}")
    rows = rows[:DESIGN_MAX_STEPS]
    steps: list[dict[str, Any]] = []
    for i, r in enumerate(rows):
        r = r if isinstance(r, dict) else {}
        n = i + 1
        title = " ".join(str(r.get("title") or "").split())[:300]
        text = str(r.get("text") or "").strip()[:DESIGN_TEXT_MAX]
        if not title:
            problems.append(f"build step {n} has no title")
        if not text:
            problems.append(f"build step {n} has no text")
        covers = _covers(r.get("covers"), plan, i, problems)
        # a model set by hand always wins: the whole plan's, else the one on a planning step this step does the work of
        by_hand = sorted({(plan[j]["model"], plan[j]["n"]) for j in covers if plan[j]["model"]})   # fable before opus: up, never down
        if model_id(item.get("model")):
            model, model_by, model_why = model_id(item.get("model")), "hand", "set by hand for the whole plan"
        elif by_hand:
            model, model_by = by_hand[0][0], "hand"
            model_why = f"set by hand on the plan's step {', '.join(str(k) for m, k in by_hand if m == model)}"
        else:
            model, model_by, model_why = model_id(r.get("model")), "splitter", " ".join(str(r.get("modelWhy") or "").split())[:MODEL_WHY_MAX]
            if not model:
                problems.append(f"build step {n}: the model is Fable or Opus, not {str(r.get('model') or 'nothing')[:20]} (never Sonnet or Haiku)")
            elif not model_why:
                problems.append(f'build step {n} names its model but not why ("modelWhy", one line)')
        minutes = r.get("minutes")
        if isinstance(minutes, bool) or not isinstance(minutes, int) or minutes < 1:
            problems.append(f"build step {n} needs its minutes, in whole minutes")
            minutes = 0
        elif minutes > max_minutes:
            problems.append(f"build step {n} is {minutes} minutes: a build step is {max_minutes} minutes or less (cut it)")
        if r.get("files") is not None and not isinstance(r.get("files"), list):
            problems.append(f"build step {n} files is not a list")
        fs, dr = [], []
        for f in (r.get("files") if isinstance(r.get("files"), list) else []):
            p, kind = resolve(str(f), repo, scopes)
            (fs if kind in ("file", "new") else dr).append(p or str(f)[:200])
        deps = split_deps(r.get("dependsOn", r.get("after")), i, len(rows), problems) or []
        why = " ".join(str(r.get("why") or "").split())[:300]
        if deps and not why:
            problems.append(f"build step {n} waits on another step but does not say why")
        quick, quick_said = quick_check_of(r.get("quickCheck"), repo, scopes)
        steps.append({"title": title, "text": text, "files": notes.strip(list(dict.fromkeys(fs)))[0][:MAX_FILES], "deps": deps, "why": why,
                      "minutes": minutes, "model": model, "modelBy": model_by, "modelWhy": model_why, "covers": covers, "dropped": dr, "carried": [],
                      "quickCheck": quick, **({"quickSaid": quick_said} if quick_said else {})})
    for p in plan:   # nothing in the plan may be dropped
        if not any(p["n"] - 1 in s["covers"] for s in steps):
            problems.append(f"planning step p{p['n']} ({p['title'][:80] or p['text'][:80]}) is covered by no build step")
    made_up = made_up_checks(steps, plan) if not problems else []
    if made_up and not fold:   # sent back once, with the reason
        problems += [check_problem(i, steps[i]) for i in made_up]
    if problems:
        return {"steps": [], "problems": problems, "leftOut": []}
    left_out: list[dict[str, Any]] = []
    if made_up:   # it came back again: left out, and its work goes to the step it was about
        steps, left_out = fold_checks(steps, made_up, max_minutes)
    for i, s in enumerate(steps):   # a check step a person wrote ("Prove it …") waits for every step before it, whatever the answer said
        if PROVES_RE.match(s["title"]) or PROVES_RE.match(s["text"]):
            s["deps"] = list(range(max(0, i - 20), i))
            s["why"] = s["why"] or "it proves what the steps before it built"
    for p in plan:   # exact words, limits and tests: in the covering steps, word for word
        covering = [s for s in steps if p["n"] - 1 in s["covers"]]
        held = _flat("\n".join(s["title"] + "\n" + s["text"] for s in covering))
        lost = [line for line in must_carry(p["title"] + "\n" + p["text"]) if _flat(line) not in held]
        if not lost:
            continue
        head = f"From the plan's step {p['n']}" + (f" ({p['title'][:120]})" if p["title"] else "") + ", word for word (what applies to this step's part of it):"
        for s in covering:
            add = "\n\n" + head + "\n" + "\n".join(f"- {line}" for line in lost)
            if len(s["text"]) + len(add) <= DESIGN_TEXT_MAX + 8000:   # carried words are never cut to fit the cap of the answer's own text
                s["text"] += add
                s["carried"] += lost
    return {"steps": steps, "problems": [], "leftOut": left_out}


# ── cut to fill every slot (Dec 31 2026, build p-a22af5e9): the quick check, files split first, the score, the numbers ─

CLASH_MIN = 3   # a file with this many clashes in the last builds keeps clashing (clashes.to_split's own count)


def quick_check_of(v: Any, repo: Path | None = None, scopes: list[str] | None = None) -> tuple[dict[str, Any] | None, str]:
    """A step's "quickCheck" as it is kept → (None | {files, why}, why it was not taken or "").
    None (the usual) = the step runs no tests. An object names the files whose own tests run for a minute when the step
    ends, and says why in one line. Never a folder, a pattern or the whole set, and never without a reason: such a
    check is not taken, the step runs none and the log says so. With `repo` the files are checked like a step's own
    (`resolve`: a repo file, or a new one the step creates)."""
    if v is None:
        return None, ""
    if not isinstance(v, dict):
        return None, "it is not null or {files, why}"
    files: list[str] = []
    for raw in (v.get("files") if isinstance(v.get("files"), list) else []):
        f = str(raw or "").strip().strip("`'\"").removeprefix("./")
        if not f or f in (".", "/") or f.endswith("/") or "*" in f or not _safe(f) or notes.is_notes(f):
            continue   # a folder, a pattern, the whole set
        if repo is not None:
            f, kind = resolve(f, repo, list(scopes or []))
            if kind not in ("file", "new"):
                continue
        elif not re.search(r"\.[A-Za-z][\w-]*$", f):
            continue
        if f not in files:
            files.append(f)
    if not files:
        return None, "it names no file of the step's own (never a folder or the whole set of tests)"
    why = " ".join(str(v.get("why") or "").split())[:QUICK_WHY_MAX]
    if not why:
        return None, "it gives no reason"
    return {"files": files[:MAX_FILES], "why": why}, ""


def _ts(v: Any) -> float | None:
    """A time as Build Studio keeps it (ISO text, or seconds / milliseconds) → epoch seconds."""
    if isinstance(v, bool) or v in (None, ""):
        return None
    if isinstance(v, (int, float)):
        return float(v) / 1000 if v > 1e11 else float(v)
    try:
        from datetime import datetime, timezone
        d = datetime.fromisoformat(str(v).strip().replace("Z", "+00:00"))
        return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp()
    except ValueError:
        return None


def step_rows(builds: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The finished steps of the last builds as history_brief reads them, oldest first: [{title, files, plannedMinutes,
    realMinutes, tries}]. A step ran from `runAt` to `updatedAt` (its last report); one that is not done, or has no
    times, is left out: never a guess."""
    out: list[dict[str, Any]] = []
    for b in builds or []:
        if not isinstance(b, dict):
            continue
        for st in b.get("buildSteps") or b.get("steps") or []:
            if not isinstance(st, dict) or st.get("status") != "done":
                continue
            a, z = _ts(st.get("runAt")), _ts(st.get("updatedAt"))
            if a is None or z is None or z < a:
                continue
            tries = st.get("tries")
            out.append({"title": str(st.get("title") or ""), "files": notes.strip(st.get("files"))[0], "plannedMinutes": st.get("minutes"),
                        "realMinutes": round((z - a) / 60, 1), "tries": len(tries) if isinstance(tries, list) and tries else tries if isinstance(tries, int) else 1})
    return out


def _build_stats() -> Any:
    """host/build_stats.py when it is there (another step of build p-a22af5e9 makes it), else None."""
    try:
        from . import build_stats
        return build_stats
    except ImportError:
        return None


def last_numbers(numbers: dict[str, Any] | None = None, plan_files: list[str] | None = None, slots: int = 6) -> dict[str, Any]:
    """The last builds' numbers, for the brief and for the files to split → {text, clashes: {path: count}, toSplit: [paths]}.
    `numbers` is what the caller has: {builds: [build records, oldest first]} and, to hand a part in ready made,
    {stepTimes, speeds, clashes, toSplit}. What is left out is read here: the clashes from host/clashes.py (the file
    beside the worktrees), the steps' times from the builds (`step_rows`), each build's speed from host/build_stats.py
    when it is there (`speed`; its `step_times` adds how steps did by kind). No history at all = no text: the brief is
    as it was. Nothing here can stop a split: a part that cannot be read is left out."""
    numbers = numbers if isinstance(numbers, dict) else {}
    builds = [b for b in numbers.get("builds") or [] if isinstance(b, dict)]
    counts = numbers.get("clashes")
    to_split = numbers.get("toSplit")
    try:
        if not isinstance(counts, dict):
            counts = clashes.counts()
        if not isinstance(to_split, list):
            to_split = (clashes.to_split(CLASH_MIN) if "clashes" not in numbers else
                        [f for f, n in sorted(counts.items(), key=lambda kv: (-kv_n(kv[1]), kv[0])) if kv_n(n) >= CLASH_MIN])
    except Exception:  # noqa: BLE001 — the clash file cannot be read: no clashes known
        counts, to_split = (counts if isinstance(counts, dict) else {}), (to_split if isinstance(to_split, list) else [])
    rows = numbers.get("stepTimes") if isinstance(numbers.get("stepTimes"), list) else step_rows(builds)
    speeds = numbers.get("speeds") if isinstance(numbers.get("speeds"), list) else []
    kinds: list[str] = []
    bs = _build_stats()
    if bs is not None and builds:
        try:
            if not isinstance(numbers.get("speeds"), list):
                for b in builds:
                    sp = bs.speed(b, slots)
                    speeds.append({"id": b.get("id"), "title": b.get("title"), "minutes": sp.get("minutes"), "slotsBusyAvg": sp.get("slotsBusyAvg"),
                                   "longestChainMinutes": sp.get("longestChainMinutes"), "lost": sp.get("lost") or []})
            for kind, t in sorted((bs.step_times(builds) or {}).items()):
                if isinstance(t, dict) and t.get("steps"):
                    kinds.append(f"- {kind}: {t['steps']} step{'' if t['steps'] == 1 else 's'}, planned {t.get('avgPlanned', '?')} min on average, "
                                 f"really took {t.get('avgReal', '?')} min" + (f" ({t['ratio']} times the plan)" if t.get("ratio") else ""))
        except Exception:  # noqa: BLE001 — a history it cannot read: the numbers it has stand
            pass
    text = history_brief.brief(rows, counts, speeds, plan_files or ())
    if kinds:
        text = (text or "The last builds' numbers (use them to size steps):") + "\n\nBy kind of step:\n" + "\n".join(kinds[:8])
    return {"text": text, "clashes": {str(k): kv_n(v) for k, v in counts.items()}, "toSplit": [str(f) for f in to_split]}


def kv_n(v: Any) -> int:
    try:
        return int(v or 0)
    except (TypeError, ValueError):
        return 0


def file_entries(wanted: dict[str, list[str]], repo: Path, clash: dict[str, int] | None = None, to_split: list[str] | None = None) -> list[dict[str, Any]]:
    """What file_split says of every file the steps want ({path: [step ids]}): its size, who wants it, and whether it is
    split first. A file on the list of files to split counts as clashing only when two or more steps of this build want
    it (with one step on it there is nobody to clash with). Only the files that could be split are read for whether
    it is safe (`file_facts`)."""
    sizes = file_split.file_sizes(repo, wanted)
    keeps = {f: max(1, kv_n((clash or {}).get(f))) for f in to_split or [] if len(wanted.get(f) or []) >= 2}
    could = [f for f, ids in wanted.items() if sizes.get(f, 0) > file_split.MIN_LINES and (len(ids) >= file_split.MIN_STEPS or f in keeps)]
    return file_split.plan_file_splits(wanted, sizes, keeps, facts=file_split.file_facts(repo, could))


def file_brief(plan: list[dict[str, Any]], repo: Path, scopes: list[str], clash: dict[str, int] | None = None,
               to_split: list[str] | None = None) -> tuple[str, list[dict[str, Any]]]:
    """Before the steps are cut: the size of each file the plan's steps name (their lists and their words) and how many
    of them want it → (the brief's lines, file_split's entries). A file to split first is shown with the text its
    short first step gets."""
    rows = []
    for p in plan:
        fs = list(p["files"])
        for w in paths_in(f"{p['title']}\n{p['text']}"):
            rp, kind = resolve(w, repo, scopes)
            if kind == "file" and rp not in fs:
                fs.append(rp)
        rows.append({"id": f"p{p['n']}", "files": [f for f in fs if _safe(f)]})
    entries = file_entries(file_split.wants(rows), repo, clash, to_split)
    text = file_split.brief_text(entries)
    cut = [e for e in entries if e.get("split")]
    if cut:
        text += ("\nFor each file marked \"split first\": make one short first step that only moves it into pieces (its title begins \"Split <the file>\", it "
                 "depends on nothing, about 10 minutes, with a quick check), name the new files, and give each step after it the piece it works in. "
                 "Its text:\n" + "\n".join(f"[{e['file']}]\n{file_split.split_step_text(e)}" for e in cut[:4]))
    return text, entries


def _splits(s: dict[str, Any]) -> str:
    """The file a build step splits into pieces first, or "": one the splitter put in (`splits`), or one Fable made (it
    waits on nothing, its title begins "Split" and names a file it lists)."""
    if s.get("splits"):
        return str(s["splits"])
    title = str(s.get("title") or "")
    if s.get("deps") or not re.match(r"split\b", title.strip(), re.I):
        return ""
    return next((f for f in s.get("files") or [] if f in title or f.rsplit("/", 1)[-1] in title), "")


def split_files_first(steps: list[dict[str, Any]], repo: Path, clash: dict[str, int] | None = None, to_split: list[str] | None = None,
                      hand: str = "") -> tuple[list[dict[str, Any]], list[dict[str, Any]], int]:
    """After the steps are cut (a design as `read_design` holds it): a file three or more of them change and that is over
    about 400 lines (or one two of them change that keeps clashing) gets a short first step that moves it into pieces
    with nothing changed in how it works, and the steps that want it wait only for that step.
    → (the steps, split steps first; file_split's entries, with the steps' new numbers; how many steps were put in).
    A file Fable already gave such a step (`_splits`) gets no second one: the steps that still list it wait for it. A
    file that cannot be split safely, or that would take the build over its most steps, is left whole and its entry
    says why: the steps work on it side by side. `hand` = the whole plan's model when it was set by hand."""
    done = {_splits(s): i for i, s in enumerate(steps) if _splits(s)}
    wanted = file_split.wants([{"id": f"s{i + 1}", "files": [f for f in s["files"] if done.get(f) != i]} for i, s in enumerate(steps)])
    entries = file_entries(wanted, repo, clash, to_split)
    new = [e for e in entries if e["split"] and e["file"] not in done]
    room = max(0, DESIGN_MAX_STEPS - len(steps))
    for e in new[room:]:
        e.update(split=False, sideBySide=True, why=f"{e['why'].split(':')[0]}, but the build already has {len(steps)} steps (at most {DESIGN_MAX_STEPS}), "
                                                     "so it is left whole and the steps work on it side by side")
    new = new[:room]
    k = len(new)
    moved = {f"s{i + 1}": f"s{i + 1 + k}" for i in range(len(steps))}
    for e in entries:
        e["steps"] = [moved.get(x, x) for x in e["steps"]]
    out = [{**s, "deps": [d + k for d in s["deps"]]} for s in steps]
    first: list[dict[str, Any]] = []
    for j, e in enumerate(new):
        want = [int(x[1:]) - 1 - k for x in e["steps"]]
        first.append({"title": f"Split {_short(e['file'])} into pieces first"[:300], "text": file_split.split_step_text(e), "files": [e["file"]], "deps": [], "why": "",
                      "minutes": SPLIT_MINUTES, "model": hand or "opus", "modelBy": "hand" if hand else "splitter",
                      "modelWhy": "set by hand for the whole plan" if hand else "moving code into pieces, with nothing changed in how it works",
                      "covers": list(dict.fromkeys(c for i in want for c in steps[i]["covers"])), "dropped": [], "carried": [], "splits": e["file"],
                      "quickCheck": {"files": [e["file"]], "why": f"{len(want)} steps work in its pieces right after it: a move that broke something would break them all"}})
        e["step"] = f"s{j + 1}"
    for f, i in done.items():   # Fable's own split step: it has a quick check, and it is where the others wait
        if out[i].get("quickCheck") is None:
            out[i]["quickCheck"] = {"files": [f], "why": "the steps after it work in its pieces: a move that broke something would break them all"}
        out[i]["splits"] = f
    waits = [(e["file"], j) for j, e in enumerate(new)] + [(f, i + k) for f, i in done.items()]
    for f, at in waits:
        for i, s in enumerate(out):
            if i + k > at and f in s["files"] and not s.get("splits") and at not in s["deps"]:
                s["deps"] = sorted({*s["deps"], at})
                s["why"] = (s["why"] + "; " if s["why"] else "") + f"needs the pieces of {_short(f)} (split first in step {at + 1})"
                s["text"] += (f"\n\n{f} is split into pieces by step {at + 1} first, with nothing changed in how it works. Work in the piece that holds "
                              f"your part, and leave {f} itself as the place the rest of the code imports from.")
    return first + out, entries, k


def as_scored(steps: list[dict[str, Any]], plan: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    """A design's steps (as `read_design` holds them) the way split_score reads a split: ids s1, s2 …, dependsOn,
    minutes, why, and the planning steps each carries out (`planSteps`)."""
    ids = [p["id"] for p in plan or []]
    return [{"id": f"s{i + 1}", "title": s["title"], "files": s["files"], "dependsOn": [f"s{d + 1}" for d in s["deps"]], "why": s["why"],
             "minutes": s["minutes"], "planSteps": [ids[c] if c < len(ids) else c for c in s["covers"]]} for i, s in enumerate(steps)]


def could_cut(scored: list[dict[str, Any]]) -> bool:
    """The work could be cut further: a step is over 15 minutes, or a step waits for a reason that names no exact thing
    (the same screen, the same file, no reason). A check step a person wrote waits for everything by rule, so it does
    not count. When neither is so, every step is short and every wait is real: the split is left as it is."""
    for s in scored:
        if float(s.get("minutes") or 0) > split_score.LONG_STEP_MINUTES:
            return True
        if s.get("dependsOn") and not PROVES_RE.match(str(s.get("title") or "")) and split_score._vague_why(str(s.get("why") or "")):
            return True
    return False


def fallback_note(item: dict[str, Any], why: str) -> dict[str, Any]:
    """What a fallback says, for the build's note and for an alert: {note, alert: {reason, level, title, text}}."""
    title = str(item.get("title") or item.get("id") or "a build")[:120]
    note = (f"{FALLBACK_LOUD}: Fable did not design this build's steps ({why[:300]}). The plan's own steps are built as they are, "
            "the way of before: nothing was merged, cut or reordered to fill the slots.")
    return {"note": note, "alert": {"reason": "splitter-fallback", "level": "error", "build": str(item.get("id") or ""),
                                    "title": f"Splitter fell back on {title!r}", "text": note}}


def design(item: dict[str, Any], repo: Path, slots: int = 1, asker: Callable[[str, Path], tuple[str, str]] | None = None,
           keep: bool = False, max_minutes: int = STEP_MAX_MINUTES, numbers: dict[str, Any] | None = None) -> dict[str, Any]:
    """The build steps of a build, designed by Fable from the whole plan (the old designSteps, brought back).
    → {by: fable | fallback, steps, covers, asks, refused, why, loud, model, models, log, split?}

    by `fable`: `steps` are Fable's own build steps, in its order, each {id: s<n>, title, text, files, filesFrom:
      splitter, filled: True, after: [ids of earlier steps whose output it needs], why, minutes, model (fable | opus:
      what it runs on), modelBy (hand | splitter), modelWhy (one line), modelPick (the pick set by hand, or ""),
      splitModel + splitModelWhy (Fable's own pick, when it picked), covers:
      [planning step ids], carried: [lines put in word for word], from: design}; `covers` = {planning step id: [build
      step ids]}, never an empty list. The steps are in the shape `split` reads: `split({**item, "steps": steps},
      repo, keep=True)` keeps the files of every step that has some (a step left with no real file is asked about
      once more there, as any step with no file is today).
    by `fallback`: Fable could not answer (off, no CLI here, timed out, or two answers that did not pass). `steps` and
      `split` are today's way (`split(item)`: the plan's steps kept, their files and waits filled in), `covers` is each
      planning step by itself, `why` says what went wrong and `loud` = {note, alert} is what the host must put on the
      build and in an alert. It is also printed on stderr here, so it is never silent.
    An answer that does not pass (a planning step covered by no build step, a step without title, text, minutes or a
    model, a wait without a reason, a later step waited on) is refused and asked again once, told what was wrong
    (`asks`, `refused`). A model that cannot be reached is not asked twice.
    A design with a step that only checks what the others built, which no planning step is (`made_up_checks`), is sent
    back that same way, once, with the reason. If the answer after it has one again (or the one ask left was already
    used on another fault: the brief itself said not to make one) the step is left out and its text, planning steps,
    files and minutes go to the step it was about (`leftOut`: [{title, into: [build step ids]}], said in the log).

    Since Dec 31 2026 (build p-a22af5e9) a design that passed is worked out on paper before it is taken:
    - files split first (`split_files_first`): `fileSplits` = file_split's entries for the files more than one step
      wants; a step put in for one carries `splits` (the file) and a quick check.
    - `score` = split_score.score of the steps (the longest chain in minutes, slots busy over time, what holds it
      back). With fewer than four of six slots busy on average and work that could be cut further (`could_cut`) the
      design goes back to Fable once, and only once (`sentBack`: 0 | 1; not counted in `asks`; never when its first
      answer was refused and asked again already: Fable is asked twice at most; and never for a build of
      `SEND_BACK_OVER` minutes or less on paper: the ask would take longer than it could save), with what is in the
      way; the better of the two is used (`sentBackNote` says which, and why). An answer that does not pass, or drops
      a planning step, is never used over the first. `small` = the line of a plan that really is small, left small.
    - every step carries `quickCheck` (None | {files, why}); `quickChecks` = {step id: it} for the steps that have one.
    - `log[0]` is the split in one plain line ("14 steps, about 45 minutes, 5 of 6 slots busy; the longest wait is
      ..."); the log then says which steps got a quick check and why, and which files are split first or left whole.
    `numbers` = the last builds' numbers the caller has (`last_numbers`: {builds} or the parts ready made); the
    clashes are read here when it has none."""
    plan = planning_of(item)
    names = plugin_names(repo)
    plan_text = f"{item.get('title') or ''}\n{item.get('notes') or ''}"
    looked: list[str] = list(plugins_named(plan_text, names))
    for s in item.get("steps") or []:
        text = f"{s.get('title') or ''}\n{s.get('text') or ''}"
        sc = [*plan_list(s, repo)[1], *plugins_named(text, names)]
        for p in paths_in(text):
            rp, kind = resolve(p, repo, [*sc, *looked])
            if kind == "folder":
                sc.append(rp)
            elif kind in ("file", "new") and "/" in rp:   # a file the plan names: its neighbours are where the work is
                sc.append(rp.rsplit("/", 1)[0] + "/")
        looked += sc
    for p in plan:
        looked += [f.rsplit("/", 1)[0] + "/" for f in p["files"] if "/" in f and _safe(f)]
    looked = [sc for sc in dict.fromkeys(looked) if (repo / sc).is_dir()]
    words = plan_text + "\n" + "\n".join(f"{p['title']}\n{p['text']}" for p in plan)
    index, total = index_of({sc: list_files(repo, sc, SCOPE_MAX) for sc in looked}, words)
    model: dict[str, Any] = {"asked": bool(plan), "error": "", "dropped": {}, "index": {"shown": len(index), "total": total}}
    slots = max(1, int(slots or 1))
    out: dict[str, Any] = {"by": "fallback", "steps": [], "covers": {}, "asks": 0, "refused": [], "why": "", "loud": None,
                           "slots": slots, "model": model, "log": []}
    # before it cuts: the last builds' numbers, the size of each file the plan names and how many steps want it
    plan_files = list(dict.fromkeys(f for p in plan for f in p["files"]))
    nums = last_numbers(numbers, plan_files, slots)
    files_text, _before = file_brief(plan, repo, looked, nums["clashes"], nums["toSplit"])
    asker_ = asker or (lambda p, r: ask(p, r, DESIGN_TIMEOUT_S))
    why, reached, got = ("the plan has no steps" if not plan else ""), True, None
    refused: list[str] = []
    left_out: list[dict[str, Any]] = []
    while plan and out["asks"] < 2:
        out["asks"] += 1
        text, err = asker_(design_prompt(item, slots, index, max_minutes, refused or None, files_text, nums["text"]), repo)
        if err:   # the model cannot be reached: asking again would only wait again
            why, reached = err, False
            break
        d = read_design(answer_json(text), item, repo, looked, max_minutes, fold=out["asks"] == 2)
        if not d["problems"]:
            got, left_out = d["steps"], d["leftOut"]
            break
        refused = d["problems"]
        out["refused"].append(refused[:12])
        why = ("the answer did not pass, twice: " if out["asks"] == 2 else "the answer did not pass: ") + "; ".join(refused[:3])
    if got is None:
        why = why[:300]
        model["error"] = why
        # today's way, said loudly. A model that could not be reached is not waited on a second time for today's pass
        back = split(item, repo, asker if reached else (lambda _p, _r: ("", why)), keep)
        loud = fallback_note(item, why)
        print(f"[pipeline splitter] {loud['note']} (build {item.get('id') or '?'})", file=sys.stderr, flush=True)
        out.update(steps=back["steps"], covers={p["id"]: [p["id"]] for p in plan}, why=why, loud=loud, split=back, models=back["models"],
                   log=[loud["note"], *(f"design: answer {k} refused: {'; '.join(r[:3])}" for k, r in enumerate(out["refused"], 1))])
        return out
    # the split on paper, before it is taken: big files split first, then the longest chain and the slots busy
    def on_paper(g: list[dict[str, Any]], lo: list[dict[str, Any]]) -> dict[str, Any]:
        g2, entries, k = split_files_first(g, repo, nums["clashes"], nums["toSplit"], model_id(item.get("model")))
        scored = as_scored(g2, plan)
        return {"got": g2, "leftOut": [{**x, "into": [i + k for i in x["into"]]} for x in lo], "files": entries, "scored": scored,
                "score": split_score.score(scored, slots)}

    def said(sc: dict[str, Any]) -> str:
        return f"the longest chain {sc['longestChainMinutes']} minutes, {sc['busyAvg']} of {slots} slots busy"

    use = on_paper(got, left_out)
    sent, sent_note, small = 0, "", ""
    way = split_score.in_the_way(use["score"], use["scored"], slots)
    if way and could_cut(use["scored"]) and float(use["score"]["minutes"]) <= SEND_BACK_OVER:
        sent_note = (f"not sent back ({said(use['score'])}): the build is about {use['score']['minutes']} minutes on paper, and asking Fable again "
                     "would take longer than a wider cut could save")
    elif way and could_cut(use["scored"]) and out["asks"] >= 2:   # its first answer was refused and asked again: never a third ask
        sent_note = f"not sent back ({said(use['score'])}): Fable was already asked twice for this build (its first answer was refused)"
    elif way and could_cut(use["scored"]):   # back to Fable once, and only once, with exactly what is in the way
        sent = 1
        text, err = asker_(design_prompt(item, slots, index, max_minutes, None, files_text, nums["text"], way), repo)
        d2 = read_design(answer_json(text), item, repo, looked, max_minutes, fold=True) if not err else {"problems": [err]}
        if d2["problems"]:
            sent_note = (f"sent back once ({said(use['score'])}): the second answer was not used ({'; '.join(d2['problems'][:2])[:200]}); the first stands")
        else:
            two = on_paper(d2["steps"], d2["leftOut"])
            whole = split_score.covers_all([p["id"] for p in plan], two["scored"])
            if whole and split_score.better(use["scored"], two["scored"], slots) is two["scored"]:
                sent_note = f"sent back once: the second answer is used ({said(two['score'])}; the first had {said(use['score'])})"
                use = two
            else:
                sent_note = (f"sent back once: the first answer is kept ({said(use['score'])}; the second had {said(two['score'])}"
                             + ("" if whole else " and dropped a part of the plan") + ")")
    elif way:
        sent_note = "not sent back: every step is 15 minutes or less and every wait names the exact thing it needs, so there is nothing more to cut"
    elif float(use["score"]["busyAvg"]) < split_score.BUSY_SHARE * slots:
        small = split_score.small_note(use["score"])
    got, left_out, sc = use["got"], use["leftOut"], use["score"]
    ids = [f"s{i + 1}" for i in range(len(got))]
    steps = []
    for i, s in enumerate(got):
        if s["dropped"]:
            model["dropped"][ids[i]] = s["dropped"][:5]
        steps.append({"id": ids[i], "title": s["title"], "text": s["text"], "files": s["files"], "filesFrom": "splitter", "filled": True,
                      "after": [ids[j] for j in s["deps"]], "why": s["why"], "minutes": s["minutes"], "model": s["model"],
                      "modelBy": s["modelBy"], "modelWhy": s["modelWhy"], "modelPick": s["model"] if s["modelBy"] == "hand" else "",
                      **({"splitModel": s["model"], "splitModelWhy": s["modelWhy"]} if s["modelBy"] == "splitter" else {}),
                      "covers": [plan[j]["id"] for j in s["covers"]], "carried": s["carried"], "from": "design",
                      "quickCheck": s.get("quickCheck"), **({"splits": s["splits"]} if s.get("splits") else {})})
    covers = {p["id"]: [ids[i] for i, s in enumerate(got) if p["n"] - 1 in s["covers"]] for p in plan}
    at_once = sum(1 for s in steps if not s["after"])
    # the split in one plain line, first: "14 steps, about 45 minutes, 5 of 6 slots busy; the longest wait is ..."
    log = [split_score.log_line(sc, slots),
           f"design: Fable made {len(steps)} build step{'' if len(steps) == 1 else 's'} from the plan's {len(plan)} planning step{'' if len(plan) == 1 else 's'} "
           f"for {slots} slot{'' if slots == 1 else 's'}; {at_once} can start at once"
           + (f" (asked twice: the first answer was refused: {'; '.join(out['refused'][0][:3])})" if out["refused"] else "")]
    hold = (sc.get("holds") or [None])[0]
    if hold and hold.get("why"):
        log.append(f"split: the longest wait, {hold['step']} on {hold['waitsOn']}: {hold['why'][:200]}")
    log += [f"split: {x}" for x in (sent_note, small) if x]
    quick = {x["id"]: x["quickCheck"] for x in steps if x["quickCheck"]}
    for i, x in enumerate(steps):
        if x["quickCheck"]:
            log.append(f"quick check: step {i + 1} ({x['title'][:60]}): the tests of {', '.join(_short(f) for f in x['quickCheck']['files'][:4])}, "
                       f"{split_brief.QUICK_CHECK_LIMIT}: {x['quickCheck']['why']}")
        if got[i].get("quickSaid"):
            log.append(f"quick check: step {i + 1} asked for one that was not taken ({got[i]['quickSaid']}): it runs no tests")
    log.append(f"quick checks: {len(quick)} of {len(steps)} step{'' if len(steps) == 1 else 's'} got one; the rest run no tests (tests run once, at the end)" if quick
               else "quick checks: no step got one; tests run once, at the end")
    shown = [e for e in use["files"] if e.get("split") or e.get("sideBySide")]
    for e in shown:
        log.append(f"file split: {_short(e['file'])}: " + (f"split first, in step {e['step'][1:]}: " if e.get("step") else "") + e["why"])
    out.update(score=sc, sentBack=sent, sentBackNote=sent_note, small=small, quickChecks=quick,
               fileSplits=[e for e in use["files"] if len(e.get("steps") or []) > 1 or e.get("split") or e.get("sideBySide")])
    out["leftOut"] = [{"title": x["title"], "into": [ids[i] for i in x["into"]]} for x in left_out]
    for x in out["leftOut"]:
        log.append(f"design: a step that only checked what the others built was left out ({x['title'][:80]}): a build has no such step. "
                   f"Its text, planning steps and files went to build step {', '.join(i[1:] for i in x['into'])}")
    if total > len(index):
        log.append(f"design: the file list was cut to {len(index)} of {total} files in the places it looks (small places whole, then the likeliest by the plan's words)")
    for p in plan:
        log.append(f"plan step {p['n']} ({p['title'][:60]}) → build step {', '.join(x[1:] for x in covers[p['id']])}")
    for i, s in enumerate(steps):
        shown = ", ".join(_short(f) for f in s["files"][:4]) + (f" +{len(s['files']) - 4}" if len(s["files"]) > 4 else "")
        who = "the splitter picked" if s["modelBy"] == "splitter" else "by hand"
        log.append(f"build step {i + 1}: {s['title'][:80]} [{s['model'].title()} ({who}: {s['modelWhy']}), {s['minutes']} min]: {shown or 'no file found: runs alone'}; "
                   + (f"waits for step {', '.join(a[1:] for a in s['after'])}'s work ({s['why']})" if s["after"] else "starts at once")
                   + (f"; {len(s['carried'])} line{'' if len(s['carried']) == 1 else 's'} of the plan carried in word for word" if s["carried"] else ""))
        if model["dropped"].get(s["id"]):
            log.append(f"build step {i + 1}: dropped from the model's list (a folder or not a repo path): {', '.join(model['dropped'][s['id']])}")
    out.update(by="fable", steps=steps, covers=covers, log=log, models=model_lines(steps))
    return out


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
    src_words = {"plan": "the plan's list", "before": "worked out before it was taken", "text": "named in its text", "model": "the model pass", "text+model": "its text and the model pass", "design": "the design", "": "none found"}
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


NARROW = "COULD USE MORE SLOTS"   # how the line starts: a build of three or more steps that never runs two side by side
NARROW_MIN = 3                     # a build with fewer steps is not told about


def _meet(a: str, b: str) -> bool:
    """Two listed paths meet as Build Studio's groups read them: the same file, or a folder (ending in '/') and a file in it."""
    return a == b or (a.endswith("/") and b.startswith(a)) or (b.endswith("/") and a.startswith(b))


def shared(a: list[str] | None, b: list[str] | None) -> list[str]:
    """The paths of `a` that meet one of `b` (status and notes files never count: each step writes its own notes file)."""
    return sorted({x for x in a or [] if not notes.is_notes(x) and any(_meet(x, y) for y in b or [] if not notes.is_notes(y))})


def narrow(groups: list[list[str]], steps: list[dict[str, Any]], slots: int, result: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """A build that could use more slots than it does: `NARROW_MIN` or more steps, more than one step slot, and no
    round with two steps in it. → None, or {steps, slots, ties, note, lines}: `ties` = what ties the steps together in
    plain words (one file every step changes; else, per step, the step whose work it needs with the splitter's why, the
    file it shares with a step before it, or that it lists no file and so runs alone), `note` = one line for the
    build's note and the alert, `lines` = the split log's lines. Steps are numbered in the order they run in."""
    n = len(steps)
    if n < NARROW_MIN or int(slots or 1) < 2 or not groups or any(len(g) > 1 for g in groups):
        return None
    num = {s["id"]: i for i, s in enumerate(steps, 1)}
    info = {x["id"]: x for x in (result or {}).get("steps") or []}
    lists = [[f for f in s.get("files") or [] if not notes.is_notes(f)] for s in steps]
    every = sorted(f for f in set(lists[0]) if all(any(_meet(f, y) for y in other) for other in lists[1:])) if all(lists) else []
    ties: list[str] = []
    if every:
        ties.append(f"every step {'works in' if every[0].endswith('/') else 'changes'} {', '.join(_short(f) for f in every[:2])}" + (f" and {len(every) - 2} more" if len(every) > 2 else ""))
    for i, s in enumerate(steps):
        after = [a for a in s.get("after") or [] if a in num and a != s["id"]]
        why = str(s.get("why") or info.get(s["id"], {}).get("why") or "").strip()
        if after:
            ties.append(f"step {i + 1} needs the work of step {', '.join(str(num[a]) for a in after)}" + (f" ({why[:140]})" if why else ""))
        elif not lists[i]:
            ties.append(f"step {i + 1} lists no file, so it runs alone")
        elif not every and i:
            near = next((j for j in range(i - 1, -1, -1) if shared(lists[i], lists[j])), None)
            if near is not None:
                both = shared(lists[i], lists[near])
                ties.append(f"step {i + 1} and step {near + 1} both change {_short(both[0])}" + (f" and {len(both) - 1} more" if len(both) > 1 else ""))
            elif not lists[i - 1]:
                ties.append(f"step {i + 1} comes after step {i}, which lists no file and runs alone")
    said = "; ".join(ties[:6]) + (f"; and {len(ties) - 6} more" if len(ties) > 6 else "") if ties else "the split gave no reason"
    head = f"{NARROW}: {n} steps and never two side by side, with {slots} step slots. It runs one step at a time"
    return {"steps": n, "slots": int(slots), "ties": ties, "note": f"{head}. What ties the steps together: {said}",
            "lines": [head, *[f"what ties the steps together: {x}" for x in (ties or [said])]]}
