"""What a pipeline step needs before it can work (packages, the browser for screen tests, Python, the right Node), made
once on the server and shared, so a step's copy is ready in seconds instead of installing everything again.

Four calls (runner.py calls them; nothing here starts a step):

- `ensure_server(repo=None)` -> {ok, did, missing, python, node}: safe to run again and again (a second run with
  nothing changed reports `did: []`).
  * `python`: a link to the server's python3 in the pipeline's own bin folder, which is the bin of the shared Python
    environment (a venv made from that python3 with `--system-site-packages`, so what the server has installed stays
    visible and `python` runs in the environment); that folder goes first on the step's PATH. No system folder is
    touched.
  * Node: the version this repo asks for (`.nvmrc`, `.node-version`, `package.json` engines.node, else the
    `node-version:` the repo's CI workflows use). The server's own `node` is used when its major matches; else the
    copy under `<root>/node/v<major>/`; else that copy is installed with the tool the server already has (`n`, or
    `npx -y n` when only npm is there; `N_PREFIX` = that folder). With none of them it says exactly what is missing.
- `shared_paths()` -> where the shared things live, outside any step's copy, under `~/hub/data/<project>/` (persistent
  data goes there, never a project folder's temp space): bin, node, the npm package store and its cache, the Python
  environment and pip's cache, and the browser for screen tests (Playwright's browsers folder).
- `prepare_copy(worktree, dirs=None)` -> {ok, did, missing, sets, env}: links each package folder's `node_modules` in
  the step's copy to the shared set for that folder's lock-file hash (`<store>/<sha>-node<major>/node_modules`). A set
  is made once (an `npm ci` in the store, under a file lock so two steps never make the same set), then reused by every
  copy with the same lock file; a changed lock file makes a new set. A real `node_modules` folder already in the copy
  is left alone (said in `did`). `env` = the step session's environment (`env_for_step`).
- `env_for_step(worktree)` -> PATH (the pipeline's bin = the Python environment's bin, the right Node's bin, the rest)
  and the variables: PLAYWRIGHT_BROWSERS_PATH, npm_config_cache, PIP_CACHE_DIR, VIRTUAL_ENV, AXF_STEP_ENV.

Overrides (tests use them; never a way round anything): AXF_STEP_ENV_DIR (the shared root), AXF_STEP_ENV_NPM (the
command that fills a set, run in the set's folder), AXF_STEP_ENV_NODE_INSTALL (the command that installs Node;
`{version}` and `{prefix}` are filled in), PLAYWRIGHT_BROWSERS_PATH (the browser), AXF_STEP_ENV_NPM_DIRS (package
folders, comma separated). Nothing here starts a server or opens a port, and nothing reads ~/hub/.env.
"""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]                 # the checkout this file is in
PROJECT = "amberx-axf"
DEFAULT_DIRS = ("apps/devconsole",)    # package folders a step's copy gets by default
NPM_CI = "npm ci --no-audit --no-fund --loglevel=error"


def shared_root() -> Path:
    return Path(os.environ.get("AXF_STEP_ENV_DIR") or Path.home() / "hub" / "data" / PROJECT / "pipeline-step-env")


def shared_paths() -> dict[str, str]:
    """Where the shared things live (none inside a step's copy)."""
    root = shared_root()
    browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH")
    if not browsers:
        cache = Path.home() / ".cache" / "ms-playwright"     # where the server's Playwright already keeps its browsers
        browsers = str(cache if cache.is_dir() else root / "ms-playwright")
    return {
        "root": str(root),
        "bin": str(root / "python-env" / "bin"),   # the pipeline's own bin = the shared Python environment's bin
        "node": str(root / "node"),
        "npmStore": str(root / "npm-store"),
        "npmCache": str(root / "npm-cache"),
        "pythonEnv": str(root / "python-env"),
        "pipCache": str(root / "pip-cache"),
        "browsers": browsers,
    }


# ---------- Node: which version, where ----------

def wanted_node(repo: str | Path | None = None) -> str | None:
    """The Node major this repo asks for, from its own files (None when it names none)."""
    r = Path(repo or REPO)
    for name in (".nvmrc", ".node-version"):
        f = r / name
        if f.is_file():
            m = re.search(r"(\d+)", f.read_text())
            if m:
                return m.group(1)
    pj = r / "package.json"
    if pj.is_file():
        try:
            eng = (json.loads(pj.read_text()).get("engines") or {}).get("node") or ""
        except ValueError:
            eng = ""
        m = re.search(r"(\d+)", str(eng))
        if m:
            return m.group(1)
    seen: list[int] = []
    wf = r / ".github" / "workflows"
    for f in sorted(wf.glob("*.y*ml")) if wf.is_dir() else []:
        seen += [int(x) for x in re.findall(r"node-version:\s*['\"]?(\d+)", f.read_text(errors="replace"))]
    return str(max(seen)) if seen else None


def _major(node: str) -> str | None:
    try:
        out = subprocess.run([node, "-v"], capture_output=True, text=True, timeout=20).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    m = re.match(r"v?(\d+)", out)
    return m.group(1) if m else None


def _system_path() -> str:
    """PATH without the pipeline's own folders (so a check never finds what this module put there)."""
    root = str(shared_root())
    return os.pathsep.join(p for p in os.environ.get("PATH", "").split(os.pathsep) if p and not p.startswith(root))


def node_bin(version: str | None) -> str | None:
    """The bin folder of a Node of that major, if the server has one now (its own, or the pipeline's copy)."""
    if not version:
        return None
    own = Path(shared_paths()["node"]) / f"v{version}" / "bin"
    if (own / "node").exists() and _major(str(own / "node")) == version:
        return str(own)
    sysnode = shutil.which("node", path=_system_path())
    if sysnode and _major(sysnode) == version:
        return str(Path(sysnode).parent)
    return None


def _install_node(version: str) -> tuple[bool, str]:
    prefix = Path(shared_paths()["node"]) / f"v{version}"
    custom = os.environ.get("AXF_STEP_ENV_NODE_INSTALL")
    if custom:
        cmd = custom.format(version=version, prefix=shlex.quote(str(prefix)))
        how = "AXF_STEP_ENV_NODE_INSTALL"
    elif shutil.which("n", path=_system_path()):
        cmd, how = f"n {version}", "n"
    elif shutil.which("npx", path=_system_path()):
        cmd, how = f"npx -y n {version}", "npx n"
    else:
        return False, f"node {version}: not on the server and no installer for it (n or npm); install Node {version} or n"
    prefix.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "N_PREFIX": str(prefix), "PATH": _system_path()}
    r = subprocess.run(cmd, shell=True, env=env, capture_output=True, text=True, timeout=600)
    if r.returncode != 0 or not (prefix / "bin" / "node").exists():
        return False, f"node {version}: install with {how} failed: {(r.stderr or r.stdout).strip()[-300:]}"
    return True, f"installed node {version} with {how} in {prefix}"


# ---------- the server ----------

def _link(link: Path, target: Path) -> bool:
    """Point `link` at `target`; True when anything changed."""
    if link.is_symlink() and os.readlink(link) == str(target):
        return False
    if link.is_symlink() or link.exists():
        link.unlink()
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(target)
    return True


def ensure_server(repo: str | Path | None = None) -> dict[str, Any]:
    """Make sure `python` and the right Node are there for every step. Runs again and again safely."""
    did: list[str] = []
    missing: list[str] = []
    sp = shared_paths()
    for key in ("node", "npmStore", "npmCache", "pipCache"):
        p = Path(sp[key])
        if not p.is_dir():
            p.mkdir(parents=True, exist_ok=True)
            did.append(f"made {p}")

    # python: the shared Python environment, made from the server's python3
    py3 = shutil.which("python3", path=_system_path()) or sys.executable
    venv = Path(sp["pythonEnv"])
    vpy = venv / "bin" / "python3"
    if not vpy.exists():
        r = subprocess.run([py3, "-m", "venv", "--system-site-packages", str(venv)], capture_output=True, text=True)
        if r.returncode != 0:   # no ensurepip on the server: an environment without pip still shares one python
            r = subprocess.run([py3, "-m", "venv", "--system-site-packages", "--without-pip", str(venv)], capture_output=True, text=True)
            if r.returncode == 0:
                missing.append("pip in the shared Python environment (install python3-venv on the server)")
        if r.returncode == 0:
            did.append(f"made the shared Python environment {venv} from {py3}")
        else:
            missing.append(f"the shared Python environment: python3 -m venv failed: {r.stderr.strip()[-200:]}")
    target = Path(py3)   # inside the environment's bin, so `python` runs in the environment (its pyvenv.cfg)
    if _link(Path(sp["bin"]) / "python", target):
        did.append(f"linked python -> {target}")

    # node: the version this repo asks for
    version = wanted_node(repo)
    nbin = node_bin(version)
    if not version:
        missing.append("which Node: the repo names none (.nvmrc, .node-version, package.json engines, CI node-version)")
    elif not nbin:
        ok, msg = _install_node(version)
        (did if ok else missing).append(msg)
        nbin = node_bin(version) if ok else None
    return {"ok": not missing, "did": did, "missing": missing, "python": str(target), "node": {"version": version, "bin": nbin}}


# ---------- a step's copy ----------

def env_for_step(worktree: str | Path, repo: str | Path | None = None) -> dict[str, str]:
    """The step session's PATH and variables (on top of the process environment)."""
    sp = shared_paths()
    nbin = node_bin(wanted_node(repo or worktree))
    head = [sp["bin"]] + ([nbin] if nbin else [])
    env = {
        "PATH": os.pathsep.join(head + [_system_path()]),
        "PLAYWRIGHT_BROWSERS_PATH": sp["browsers"],
        "npm_config_cache": sp["npmCache"],
        "PIP_CACHE_DIR": sp["pipCache"],
        "AXF_STEP_ENV": sp["root"],
    }
    if Path(sp["pythonEnv"], "bin", "python3").exists():
        env["VIRTUAL_ENV"] = sp["pythonEnv"]
    return env


def lock_key(lock: Path, node_major: str | None) -> str:
    """The shared set's name: the lock file's hash and the Node major (native modules differ per major)."""
    return f"{hashlib.sha256(lock.read_bytes()).hexdigest()[:20]}-node{node_major or 'any'}"


@contextmanager
def _locked(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def _make_set(src: Path, key: str, env: dict[str, str]) -> tuple[Path, str | None, str | None]:
    """(set folder, what was done or None, what is missing or None). Made once per key; the lock keeps two steps
    from making the same set at the same time, and a set is only named <key> once it is whole."""
    store = Path(shared_paths()["npmStore"])
    final = store / key
    if (final / "node_modules").is_dir():
        return final, None, None
    with _locked(store / f".{key}.lock"):
        if (final / "node_modules").is_dir():   # another step made it while this one waited
            return final, None, None
        tmp = store / f".{key}.tmp"
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir(parents=True)
        for name in ("package.json", "package-lock.json", ".npmrc"):
            if (src / name).is_file():
                shutil.copy2(src / name, tmp / name)
        cmd = os.environ.get("AXF_STEP_ENV_NPM") or NPM_CI
        r = subprocess.run(cmd, shell=True, cwd=tmp, env={**os.environ, **env}, capture_output=True, text=True, timeout=900)
        if r.returncode != 0 or not (tmp / "node_modules").is_dir():
            shutil.rmtree(tmp, ignore_errors=True)
            return final, None, f"{src.name}: `{cmd}` failed: {(r.stderr or r.stdout).strip()[-300:]}"
        shutil.rmtree(final, ignore_errors=True)
        tmp.rename(final)
        return final, f"made the shared set {key} for {src}", None


def prepare_copy(worktree: str | Path, dirs: list[str] | None = None, repo: str | Path | None = None) -> dict[str, Any]:
    """Set a step's copy up from the shared things (links, no installs when the set is already there)."""
    wt = Path(worktree)
    env = env_for_step(wt, repo)
    did: list[str] = []
    missing: list[str] = []
    sets: dict[str, str] = {}
    if dirs is None:
        extra = [d.strip() for d in os.environ.get("AXF_STEP_ENV_NPM_DIRS", "").split(",") if d.strip()]
        dirs = list(DEFAULT_DIRS) + [d for d in extra if d not in DEFAULT_DIRS]
    major = wanted_node(repo or wt)
    for rel in dirs:
        src = wt / rel
        lock = src / "package-lock.json"
        if not lock.is_file():
            continue
        nm = src / "node_modules"
        if nm.exists() and not nm.is_symlink():
            did.append(f"{rel}: kept its own node_modules (not a link)")
            continue
        key = lock_key(lock, major)
        final, made, miss = _make_set(src, key, env)
        if miss:
            missing.append(miss)
            continue
        if made:
            did.append(made)
        if _link(nm, final / "node_modules"):
            did.append(f"{rel}: node_modules -> shared set {key}")
        sets[rel] = key
    return {"ok": not missing, "did": did, "missing": missing, "sets": sets, "env": env}


if __name__ == "__main__":   # python3 step_env.py [worktree]: what the server has and what a copy would get
    out = ensure_server()
    if len(sys.argv) > 1:
        out["copy"] = prepare_copy(sys.argv[1])
    print(json.dumps(out, indent=2))
