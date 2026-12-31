"""A build is split while it waits in the queue, and split again only when main changed its files (build p-a22af5e9).

    python3 apps/devconsole/plugins/pipeline/host/test_queue_split.py      (exit 1 on a failure)

Loads host/queue_split.py on its own, on a small git repository in a temp folder (no model, no console, no real data
folder). Fails when:
- a queued build with no kept split is not listed, or one with a kept split is listed again
- main changed a file the split does not use and the kept split is not used
- main changed a file it uses and the build is not split again, or the file is not named
- the kept split is gone after a restart in the middle (the module loaded again), or a temp file is left behind
"""
from __future__ import annotations

import importlib.util
import os
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
fails: list[str] = []
passed = 0


def check(ok: bool, what: str, got=None) -> None:
    global passed
    if ok:
        passed += 1
        print(f"  ok  {what}")
    else:
        fails.append(what)
        print(f"FAIL  {what}  got: {got!r}"[:600])


def load():
    spec = importlib.util.spec_from_file_location("pipeline_queue_split", HERE / "queue_split.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def git(repo: pathlib.Path, *args: str) -> str:
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
           "GIT_COMMITTER_EMAIL": "t@t", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True, env=env).stdout.strip()


def commit(repo: pathlib.Path, files: dict[str, str], msg: str) -> str:
    for rel, text in files.items():
        p = repo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", msg)
    return git(repo, "rev-parse", "HEAD")


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        t = pathlib.Path(tmp)
        os.environ["AXF_PIPELINE_V1_DIR"] = str(t / "pv1")
        repo = t / "repo"
        repo.mkdir()
        git(repo, "init", "-q", "-b", "main")
        sha0 = commit(repo, {"a/used.py": "1\n", "a/plan.md": "plan\n", "b/other.py": "1\n"}, "start")
        qs = load()

        split = {"steps": [{"id": "s1", "files": ["a/used.py"]}, {"id": "s2", "files": ["./a/new.py"]}]}
        queue = [{"id": "p-one", "state": "queued"}, {"id": "p-two", "state": "queued"}, {"id": "p-run", "state": "running"}]

        # a queued build with no split is listed, in queue order; a running one is not
        got = [b["id"] for b in qs.to_split_now(queue)]
        check(got == ["p-one", "p-two"], "queued builds with no split are listed in queue order", got)
        check(qs.on_turn("p-one", repo, sha0) == ("split", None), "no kept split: split on its turn", qs.on_turn("p-one", repo, sha0))

        rec = qs.keep("p-one", split, sha0, ["a/plan.md"])
        check(rec["files"] == ["a/new.py", "a/plan.md", "a/used.py"], "kept with every step's files and the plan's", rec["files"])
        got = [b["id"] for b in qs.to_split_now(queue)]
        check(got == ["p-two"], "a build with a kept split is not listed again", got)
        check(qs.kept("p-one") == split, "kept() gives the split back", qs.kept("p-one"))
        check(qs.kept("p-two") is None, "kept() is None for a build never split")
        left = [p.name for p in (t / "pv1" / "splits").iterdir() if p.name.startswith(".tmp-")]
        check(not left, "no temp file left behind", left)

        # main changed a file the split does not use: the kept split is used
        sha1 = commit(repo, {"b/other.py": "2\n"}, "other")
        check(qs.still_good("p-one", repo, sha1) == {"good": True, "changed": []}, "a file it does not use changed: still good",
              qs.still_good("p-one", repo, sha1))
        check(qs.on_turn("p-one", repo, sha1) == ("use", split), "a file it does not use changed: the kept split is used")

        # a restart in the middle: the module loads again, the kept split is still there
        qs = load()
        check(qs.kept("p-one") == split, "after a restart the kept split is still there", qs.kept("p-one"))
        check([b["id"] for b in qs.to_split_now(queue)] == ["p-two"], "after a restart it is still not listed")

        # main changed a file it uses: split again, the file named
        sha2 = commit(repo, {"a/used.py": "2\n", "b/other.py": "3\n"}, "used")
        res = qs.still_good("p-one", repo, sha2)
        check(res == {"good": False, "changed": ["a/used.py"]}, "a file it uses changed: not good, only that file named", res)
        check(qs.on_turn("p-one", repo, sha2) == ("split_again", ["a/used.py"]), "a file it uses changed: split again",
              qs.on_turn("p-one", repo, sha2))
        sha3 = commit(repo, {"a/plan.md": "plan 2\n"}, "plan")
        check(qs.on_turn("p-one", repo, sha3) == ("split_again", ["a/plan.md", "a/used.py"]),
              "a file the plan names counts as used", qs.on_turn("p-one", repo, sha3))

        # split again on the new main: good again from there
        qs.keep("p-one", split, sha3, ["a/plan.md"])
        check(qs.on_turn("p-one", repo, sha3) == ("use", split), "kept again on the new main: used")

        # git cannot answer (a commit that is not there): never trusted
        qs.keep("p-two", split, "0" * 40, [])
        kind, changed = qs.on_turn("p-two", repo, sha3)
        check(kind == "split_again", "a kept commit git does not know: split again", (kind, changed))

        # a bad id is refused, never written outside the folder
        try:
            qs.keep("../x", split, sha0, [])
            check(False, "a bad build id is refused")
        except ValueError:
            check(True, "a bad build id is refused")
    print(f"\n{passed} passed, {len(fails)} failed")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
