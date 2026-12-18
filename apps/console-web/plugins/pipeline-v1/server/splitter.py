"""Pipeline v1's splitter guess: which files each step of a build will touch, worked out before the build starts.

Build Studio groups steps by the files they list (`build-studio@1.parallel_groups`: steps that share no file run side by
side, a step that lists none runs alone). A plan's steps often list no files, so every step ran alone, one after another.
Before a build starts, `guess(step, repo)` reads the step's title and text and lists where it will work:

- **paths it names** that exist in the repo (`framework/cli/axf.mjs`, `apps/console-web/plugins/ui-review/`): a file as
  itself, a folder as `folder/` (it meets every file inside). A path written relative to a plugin it names
  (`server/model.py` beside "Build Studio") is read inside that plugin.
- **plugins it names**: a console plugin's name (`Build Studio`, `Pipeline v1`, `UI Review`) or folder (`build-studio`,
  `build studio`) puts the whole plugin folder on the list (`apps/console-web/plugins/<folder>/`). Names of one word
  (`Claude`, `Notes`, `Terminal`) are too common in plain text to tell anything and are never read as a plugin.

What it can't tell stays empty: that step still runs alone, as before. A guess is coarse on purpose (a whole plugin
folder), so two steps that work in one plugin never run side by side. Steps whose files the plan lists keep them: the
splitter only fills steps that list none (or that it filled itself before). The splitter reports its guesses as the
step's `files` with `filesFrom: "splitter"`; touching more than the guess never fails a step (finish_step reports it).

Pure apart from reading the repo's folder names (no git, nothing written).
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

PLUGINS = "apps/console-web/plugins"
PATH_RE = re.compile(r"[A-Za-z0-9_.@-]+(?:/[A-Za-z0-9_.@-]+)+/?")
MAX_FILES = 40


def _fold(s: str) -> str:
    return " " + " ".join(re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).split()) + " "


def plugin_names(repo: Path) -> dict[str, list[str]]:
    """{folder: [folded names of two words or more]}: the folder (dashes as spaces) and plugin.json's name."""
    out: dict[str, list[str]] = {}
    base = repo / PLUGINS
    if not base.is_dir():
        return out
    for d in sorted(base.iterdir()):
        if not d.is_dir() or d.name.startswith(("_", ".")) or not (d / "plugin.json").is_file():
            continue
        try:
            name = str(json.loads((d / "plugin.json").read_text()).get("name") or "")
        except (OSError, ValueError):
            name = ""
        names = [n for n in dict.fromkeys([_fold(d.name), _fold(name)]) if len(n.split()) >= 2]
        if names:
            out[d.name] = names
    return out


def _paths(text: str) -> list[str]:
    return [m.group(0).rstrip(".") for m in PATH_RE.finditer(text or "")]


def guess(step: dict[str, Any], repo: Path, names: dict[str, list[str]] | None = None) -> list[str]:
    """The files and folders (ending in '/') a step will work in, repo-relative, in the order found; [] = can't tell."""
    names = plugin_names(repo) if names is None else names
    text = f"{step.get('title') or ''}\n{step.get('text') or ''}"
    folded = _fold(text)
    plugins = [f"{PLUGINS}/{folder}/" for folder, ns in names.items() if any(n in folded for n in ns)]
    found: list[str] = []
    for p in _paths(text):
        for cand in [p, *(pl + p for pl in plugins)]:
            at = repo / cand.rstrip("/")
            if ".." in Path(cand).parts or not at.exists():
                continue
            found.append(cand.rstrip("/") + "/" if at.is_dir() else cand.rstrip("/"))
            break
    # a named plugin folder covers every path found inside it
    out = list(dict.fromkeys([*plugins, *(f for f in found if not any(f.startswith(pl) for pl in plugins))]))
    return out[:MAX_FILES]


def guesses(steps: list[dict[str, Any]], repo: Path) -> list[dict[str, Any]]:
    """For every step the splitter may fill (lists no files, or it filled them before): {id, files} with what it found
    now (files may be [] = can't tell). Steps whose files the plan lists are left out."""
    names = plugin_names(repo)
    return [{"id": s["id"], "files": guess(s, repo, names)} for s in steps
            if not s.get("files") or s.get("filesFrom") == "splitter"]
