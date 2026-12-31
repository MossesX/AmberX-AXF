"""One step's session (host/runner.py, build p-a22af5e9, Dec 31 2026): a step runs no tests, the whole set is refused
inside it, a quick check stops at its minute, a running step's copy gets the newest work, the session has python and
node.

    python3 apps/devconsole/plugins/pipeline/host/test_runner.py      (exit 1 on a failure)

The session is a stand-in (no model, no console). Works in a scratch folder only: scratch git repositories, the shared
things under AXF_STEP_ENV_DIR, a stand-in Node installer; never touches ~/hub, never starts a server. Fails when:
- a step that asks for the whole set is let through by the session's command hook, or a single test file is refused
- the brief still tells a step to run the whole set, or lacks the step's test rules
- a step with a quick check runs past its minute (here: a short limit), or its log does not say it ran and why
- a step without one runs a test, or does not end after the load check; a broken file passes the load check
- a running step's copy does not get the newest work, is stopped, or loses its uncommitted work
- the session's PATH has no python or no node
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

TMP = Path(tempfile.mkdtemp(prefix="pv1-runner-test-"))
os.environ["AXF_STEP_ENV_DIR"] = str(TMP / "shared")
os.environ["PLAYWRIGHT_BROWSERS_PATH"] = str(TMP / "browsers")
os.environ["AXF_STEP_ENV_NODE_INSTALL"] = (
    "mkdir -p {prefix}/bin && printf '#!/bin/sh\\necho v{version}.0.0\\n' > {prefix}/bin/node && chmod +x {prefix}/bin/node")
for k in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
    os.environ.pop(k, None)
GIT_ENV = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t.invalid",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t.invalid"}
os.environ.update({k: GIT_ENV[k] for k in ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL")})

from host import runner  # noqa: E402

NODE_MAJOR = "97"

BAD: list[str] = []


def check(ok, what, detail=None):
    print(("ok   " if ok else "FAIL ") + what + ("" if ok or detail is None else f"  [{str(detail)[:900]}]"))
    if not ok:
        BAD.append(what)


def git(wt, *args):
    r = subprocess.run(["git", "-C", str(wt), *args], capture_output=True, text=True, env=GIT_ENV)
    if r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr}")
    return r.stdout.strip()


def repo(name: str) -> Path:
    r = TMP / name
    r.mkdir()
    git(r, "init", "-q", "-b", "build")
    # a Node major no server has (CI's runner and the VPS both have a Node 22 of their own, which would be used instead
    # of the stand-in install): the session must get exactly the one installed for the repo
    (r / ".nvmrc").write_text(f"{NODE_MAJOR}\n")
    (r / "a.py").write_text("X = 1\n")
    (r / "shared.txt").write_text("one\ntwo\nthree\n")
    git(r, "add", "-A")
    git(r, "commit", "-q", "-m", "start")
    return r


def hook(worktree, command: str) -> subprocess.CompletedProcess:
    """Run the session's own command hook (as Claude Code would) on one Bash command."""
    cmd = runner.session_settings({}, worktree)["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
    return subprocess.run(["sh", "-c", cmd], input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command}}),
                          capture_output=True, text=True, timeout=30)


def main() -> int:
    r = repo("main")

    # ── the brief and the arguments ────────────────────────────────────────────────────────────────────────────────
    brief = ("Done means:\n1. Only the files this step lists changed.\n"
             "2. The plugin or app tests that cover those files pass (`node framework/cli/ci-scope.mjs tests --run` runs "
             "exactly what CI runs for this change; never a whole-repo sweep).\n"
             "3. Every rule above is kept (`node framework/cli/framework-rules.mjs check`).\n")
    b = runner.step_brief(brief, {"id": "s1"})
    check("ci-scope.mjs tests --run` runs exactly" not in b and "2. The tests of the files this step changes" in b
          and "framework-rules.mjs check" in b, "the brief's whole-set line is replaced, its numbering kept, other lines kept", b)
    check("## Tests in this step" in b and "a step runs no tests" in b and "no quick check" in b,
          "the brief carries the step's test rules (step_rules_text)", b)
    args = runner.claude_args({"id": "s1"}, r, base=["--permission-mode", "acceptEdits", "--settings", '{"disableAllHooks":true}'])
    st = json.loads(args[args.index("--settings") + 1])
    check(args.count("--settings") == 1 and "disableAllHooks" not in st and "step_checks.py" in json.dumps(st["hooks"])
          and args[args.index("--setting-sources") + 1] == "project,local",
          "the session's arguments carry the hook, not disableAllHooks, and leave the user's hooks out", args)

    # ── 1. a step that asks for the whole set is refused (inside its session, by its command hook) ─────────────────
    seen: dict = {}

    def asks_whole_set(brief, args, env, cwd):
        seen["refused"] = hook(cwd, "cd /repo && node framework/cli/ci-scope.mjs tests --run")
        seen["npm"] = hook(cwd, "npm test")
        seen["single"] = hook(cwd, "python3 apps/devconsole/plugins/pipeline/host/test_runner.py")
        return {"ok": True}

    out = runner.run_session({"id": "s-whole", "title": "Whole"}, r, brief, asks_whole_set, build_branch="build", prepare=False)
    ref = seen["refused"]
    check(ref.returncode == 2 and "refused inside a step" in ref.stderr and "runs once, at the end" in ref.stderr,
          "a step that asks for the whole set is refused, with a line saying why", (ref.returncode, ref.stderr))
    check(seen["npm"].returncode == 2, "npm test is refused too", seen["npm"].stderr)
    check(seen["single"].returncode == 0, "a single test file is let through", seen["single"].stderr)
    check(not runner.step_file(r).exists() and not runner.running(), "the step's record and its running entry are gone at its end")

    # ── 3. a step without a quick check runs no tests and ends after the load check ─────────────────────────────────
    ran_tests = TMP / "tests-ran"

    def writes_code(brief, args, env, cwd):
        Path(cwd, "b.py").write_text("Y = 2\n")
        Path(cwd, "test_b.py").write_text(f"open({str(ran_tests)!r}, 'w').write('ran')\n")
        return {"ok": True}

    t0 = time.monotonic()
    out = runner.run_session({"id": "s-none"}, r, brief, writes_code, build_branch="build", prepare=False)
    check(out["ok"] and not out["quick"]["ran"] and not ran_tests.exists(), "a step without a quick check runs no tests", out["log"])
    check(any("no quick check" in x and "ran no tests" in x for x in out["log"]) and any("load check of 2 changed files: ok" in x for x in out["log"]),
          "its log says the load check ran and that no quick check did", out["log"])
    check(time.monotonic() - t0 < 30, "it ends after the load check (seconds)", time.monotonic() - t0)

    def breaks_code(brief, args, env, cwd):
        Path(cwd, "c.py").write_text("def broken(:\n")
        return {"ok": True}

    out = runner.run_session({"id": "s-broken"}, r, brief, breaks_code, build_branch="build", prepare=False)
    check(not out["ok"] and not out["load"]["ok"] and "FAIL python-compile c.py" in out["load"]["out"],
          "a file that no longer loads fails the step's end", out["load"]["out"])
    Path(r, "c.py").unlink()

    # ── 2. a step with a quick check stops at its minute ────────────────────────────────────────────────────────────
    quick_step = {"id": "s-quick", "quickCheck": {"files": ["b.py"], "why": "b.py is the step's own engine"}}
    t0 = time.monotonic()
    out = runner.run_session(quick_step, r, brief, lambda **k: {"ok": True}, build_branch="build", prepare=False,
                             limit_seconds=1.5, commands=[["sh", "-c", "sleep 30"]])
    took = time.monotonic() - t0
    check(out["quick"]["ran"] and out["quick"]["stopped"] and not out["ok"] and took < 15,
          "a step with a quick check stops at its minute (here a 1.5 s limit)", (took, out["quick"]))
    check(any(x.startswith("quick check ran (b.py): stopped at its minute; why: b.py is the step's own engine") for x in out["log"]),
          "its log says the quick check ran, and why", out["log"])
    out = runner.end_step({"id": "q", "quickCheck": {"files": ["b.py"], "why": "w"}}, r, files=["b.py"])
    check(out["quick"]["ran"] and out["quick"]["ok"] and "test_b.py" in out["quick"]["out"] and ran_tests.exists(),
          "a quick check runs the tests of just its files", out["quick"])
    for f in ("b.py", "test_b.py"):
        Path(r, f).unlink()

    # ── 4. a running step's copy gets the newest work, without being stopped or losing its uncommitted work ─────────
    git(r, "branch", "step-b", "build")
    git(r, "branch", "step-c", "build")
    wt_b, wt_c = TMP / "wt-b", TMP / "wt-c"
    git(r, "worktree", "add", "-q", str(wt_b), "step-b")
    git(r, "worktree", "add", "-q", str(wt_c), "step-c")
    done_step = {"id": "s-a", "files": ["shared.txt"]}
    step_b = {"id": "s-b", "files": ["shared.txt", "a.py"]}
    step_c = {"id": "s-c", "files": ["other/"]}
    got: dict = {}

    def b_session(brief, args, env, cwd):
        # the step is mid-work: uncommitted lines in two files (one the build's branch changes too)
        Path(cwd, "a.py").write_text("X = 1\nZ = 3  # step b, not committed yet\n")
        Path(cwd, "shared.txt").write_text("one\ntwo\nthree\nfour (step b)\n")
        # meanwhile step a is put in: the build's branch moves, and the put-together stage refreshes the running steps
        git(r, "checkout", "-q", "build")
        Path(r, "shared.txt").write_text("ONE (step a)\ntwo\nthree\n")
        git(r, "commit", "-q", "-am", "put in step a")
        runner.mark_running(step_c, wt_c, "build")
        got["refresh"] = runner.refresh_running(done_step)
        got["still_running"] = [x["step"]["id"] for x in runner.running()]
        got["shared"] = Path(cwd, "shared.txt").read_text()
        got["a"] = Path(cwd, "a.py").read_text()
        runner.mark_ended(step_c)
        return {"ok": True}

    out = runner.run_session(step_b, wt_b, brief, b_session, build_branch="build", prepare=False)
    rows = {x["id"]: x for x in got["refresh"]}
    check(list(rows) == ["s-b"] and rows["s-b"]["ok"], "refresh_running brings the newest work into the step it touches, and only it", got["refresh"])
    check(got["shared"] == "ONE (step a)\ntwo\nthree\nfour (step b)\n" and "Z = 3" in got["a"],
          "the running step keeps its uncommitted work, with the newest work under it", got)
    check("s-b" in got["still_running"] and "s-c" in got["still_running"], "the running steps were not stopped", got["still_running"])
    check(git(wt_b, "merge-base", "--is-ancestor", "build", "HEAD") == "" and git(wt_c, "rev-parse", "HEAD") != git(r, "rev-parse", "build"),
          "the touched copy holds the build's branch; the untouched one was left alone")
    check(out["ok"], "the refreshed step still ends cleanly", out["log"])

    # ── 5. the session's PATH has python and node ───────────────────────────────────────────────────────────────────
    prep = runner.prepare_step({"id": "s-env"}, r, repo=r)
    seen_env: dict = {}

    def env_session(brief, args, env, cwd):
        for cmd in ("python", "node"):
            p = subprocess.run(["sh", "-c", f"command -v {cmd} && {cmd} --version 2>&1 | head -1"], env=env,
                               capture_output=True, text=True, timeout=30)
            seen_env[cmd] = (p.returncode, p.stdout.strip())
        seen_env["settings_env"] = json.loads(args[args.index("--settings") + 1])["env"]
        return {"ok": True}

    out = runner.run_session({"id": "s-env"}, r, brief, env_session, build_branch="build", repo=r)
    check(prep["ok"], "the copy is prepared from the shared things", prep["missing"])
    check(seen_env["python"][0] == 0 and str(TMP / "shared") in seen_env["python"][1] and "Python 3" in seen_env["python"][1],
          "the session's PATH has `python` (the shared environment's)", seen_env["python"])
    check(seen_env["node"][0] == 0 and seen_env["node"][1].endswith(f"v{NODE_MAJOR}.0.0") and str(TMP / "shared") in seen_env["node"][1], "the session's PATH has the Node the repo asks for", seen_env["node"])
    se = seen_env["settings_env"]
    check(se["PATH"].split(os.pathsep)[0].startswith(str(TMP / "shared")) and se["PLAYWRIGHT_BROWSERS_PATH"] == str(TMP / "browsers")
          and se.get("AXF_STEP_FILE"), "the session's settings carry the same environment (the launcher's tmux drops most variables)", se)
    check(any(x.startswith("prepared:") for x in out["log"]), "the step's log says what was prepared", out["log"])

    shutil.rmtree(TMP, ignore_errors=True)
    print(f"\n{'all passed' if not BAD else f'{len(BAD)} failed'}")
    return 1 if BAD else 0


if __name__ == "__main__":
    sys.exit(main())
