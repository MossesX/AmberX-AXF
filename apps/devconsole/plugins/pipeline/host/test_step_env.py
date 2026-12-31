"""A step's setup comes from shared things on the server (host/step_env.py), with stand-ins for npm and the Node installer.

    python3 apps/devconsole/plugins/pipeline/host/test_step_env.py

Works in a scratch folder only (AXF_STEP_ENV_DIR); never touches ~/hub, never starts a server, never reads ~/hub/.env.
Fails when:
- the repo's own Node version is not read (this checkout asks for 22 through its CI workflows; .nvmrc wins over it)
- `python` or `node` does not resolve on the PATH env_for_step gives (node = the version the repo asks for)
- a second ensure_server changes anything
- a second prepare_copy with the same lock file installs anything, or the copy's node_modules is not the shared set
- a changed lock file does not make a new shared set (and the old one is not kept for copies still on it)
- a copy's own real node_modules folder is replaced
- a prepared step takes a minute or more to start (stand-ins: the time is the module's own work)
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

TMP = Path(tempfile.mkdtemp(prefix="pv-step-env-"))
COUNT = TMP / "npm-runs"
os.environ["AXF_STEP_ENV_DIR"] = str(TMP / "shared")
os.environ["PLAYWRIGHT_BROWSERS_PATH"] = str(TMP / "browsers")
# stand-in npm ci: one line per run, a node_modules with the lock file's copy in it
os.environ["AXF_STEP_ENV_NPM"] = f"echo run >> {COUNT} && mkdir -p node_modules && cp package-lock.json node_modules/.lock"
# stand-in Node installer: a `node` that answers the asked version
os.environ["AXF_STEP_ENV_NODE_INSTALL"] = ("mkdir -p {prefix}/bin && printf '#!/bin/sh\\necho v{version}.0.0\\n' > {prefix}/bin/node"
                                           " && chmod +x {prefix}/bin/node")

import step_env as se  # noqa: E402

fails: list[str] = []


def check(ok: bool, what: str, detail: object = "") -> None:
    print(("ok   " if ok else "FAIL ") + what + ("" if ok else f"  -- {detail}"))
    if not ok:
        fails.append(what)


def runs() -> int:
    return len(COUNT.read_text().splitlines()) if COUNT.exists() else 0


def which(cmd: str, env: dict[str, str]) -> str:
    r = subprocess.run(["sh", "-c", f"command -v {cmd} && {cmd} --version 2>&1 | head -1"], env={**os.environ, **env},
                       capture_output=True, text=True)
    return r.stdout.strip()


# the repo's own version file
check(se.wanted_node(se.REPO) == "22", "this repo asks for Node 22 (its CI workflows)", se.wanted_node(se.REPO))
rp = TMP / "repo"
(rp / ".github" / "workflows").mkdir(parents=True)
(rp / ".github" / "workflows" / "ci.yml").write_text("with: { node-version: 18 }\n")
(rp / "package.json").write_text('{"engines": {"node": ">=21"}}')
check(se.wanted_node(rp) == "21", "package.json engines wins over the CI workflows", se.wanted_node(rp))
(rp / ".nvmrc").write_text("v23\n")
check(se.wanted_node(rp) == "23", ".nvmrc wins over package.json", se.wanted_node(rp))

# the server
t0 = time.monotonic()
first = se.ensure_server(se.REPO)
check(first["ok"], "ensure_server: nothing missing", first["missing"])
check(bool(first["did"]), "ensure_server: the first run sets things up", first)
check(first["node"]["version"] == "22" and bool(first["node"]["bin"]), "ensure_server: Node 22 is there", first["node"])
check(not str(first["node"]["bin"]).startswith("/usr"), "ensure_server: no system folder used for another Node", first["node"])
second = se.ensure_server(se.REPO)
check(second["did"] == [] and second["ok"], "ensure_server twice: the second run changes nothing", second)
for k, p in se.shared_paths().items():
    if k != "browsers":
        check(p.startswith(str(TMP / "shared")), f"shared path {k} is outside any step's copy", p)

# a step's copy
wt = TMP / "wt"
app = wt / "apps" / "devconsole"
app.mkdir(parents=True)
(app / "package.json").write_text('{"name": "x"}')
(app / "package-lock.json").write_text('{"lockfileVersion": 3, "v": 1}')
shutil.copytree(se.REPO / ".github" / "workflows", wt / ".github" / "workflows")

t1 = time.monotonic()
p1 = se.prepare_copy(wt)
check(p1["ok"] and runs() == 1, "prepare_copy: the first copy makes the shared set once", (p1, runs()))
nm = app / "node_modules"
check(nm.is_symlink() and Path(os.readlink(nm)).parent.parent == Path(se.shared_paths()["npmStore"]),
      "prepare_copy: node_modules is a link into the shared store", os.readlink(nm) if nm.is_symlink() else nm)
env = p1["env"]
py = which("python", env)
check(py.startswith(se.shared_paths()["bin"]) and "Python 3" in py, "python resolves on the step's PATH", py)
nd = which("node", env)
check(nd.startswith(str(first["node"]["bin"])) and "v22." in nd, "node 22 resolves on the step's PATH", nd)
check(env["PLAYWRIGHT_BROWSERS_PATH"] == str(TMP / "browsers"), "the browser path is given by an environment variable", env)
check(env.get("VIRTUAL_ENV") == se.shared_paths()["pythonEnv"], "the shared Python environment is named", env)
r = subprocess.run(["sh", "-c", "python -c 'import sys; print(sys.prefix)'"], env={**os.environ, **env}, capture_output=True, text=True)
check(r.stdout.strip() == se.shared_paths()["pythonEnv"], "`python` runs in the shared Python environment", r.stdout + r.stderr)

wt2 = TMP / "wt2"
shutil.copytree(wt, wt2, symlinks=True)
(wt2 / "apps/devconsole/node_modules").unlink()
p2 = se.prepare_copy(wt2)
check(p2["ok"] and runs() == 1, "a second prepare_copy with the same lock file installs nothing", (p2, runs()))
check(p2["sets"] == p1["sets"], "the second copy gets the same shared set", (p1["sets"], p2["sets"]))
p2b = se.prepare_copy(wt2)
check(p2b["did"] == [] and runs() == 1, "prepare_copy again on a ready copy does nothing", p2b)

(wt2 / "apps/devconsole/package-lock.json").write_text('{"lockfileVersion": 3, "v": 2}')
p3 = se.prepare_copy(wt2)
check(p3["ok"] and runs() == 2 and p3["sets"] != p1["sets"], "a changed lock file makes a new shared set", (p3, runs()))
check((wt2 / "apps/devconsole/node_modules/.lock").read_text().endswith('"v": 2}'), "the copy links the new set", "")
check((nm / ".lock").read_text().endswith('"v": 1}'), "the old set stays for copies still on it", "")
wt3 = TMP / "wt3"
shutil.copytree(wt2, wt3, symlinks=True)
(wt3 / "apps/devconsole/node_modules").unlink()
se.prepare_copy(wt3)
check(runs() == 2, "the new set is made once and reused", runs())

wt4 = TMP / "wt4"
shutil.copytree(wt, wt4, symlinks=True)
(wt4 / "apps/devconsole/node_modules").unlink()
(wt4 / "apps/devconsole/node_modules").mkdir()
p4 = se.prepare_copy(wt4)
check(not (wt4 / "apps/devconsole/node_modules").is_symlink() and runs() == 2, "a copy's own node_modules folder is kept", p4)

t_ready = time.monotonic()
start = se.ensure_server(se.REPO)
se.prepare_copy(TMP / "wt3")
took = time.monotonic() - t_ready
check(took < 60, f"a step with the shared set ready starts in under a minute ({took:.2f}s)", took)
print(f"first server setup {t1 - t0:.2f}s (stand-in Node), first copy {t_ready - t1:.2f}s for all copies, a ready step {took:.2f}s")

shutil.rmtree(TMP, ignore_errors=True)
print("\n" + (f"{len(fails)} failed: {fails}" if fails else "all passed"))
sys.exit(1 if fails else 0)
