"""A test result is kept by what went into it (build p-a22af5e9, Dec 31 2026).

    python3 apps/devconsole/plugins/pipeline/host/test_test_cache.py      (exit 1 on a failure)

Loads host/test_cache.py on its own, in a scratch folder (no model, no console, no real state folder). Fails when:
- an unchanged test runs again instead of using the kept result
- one changed byte in a file the test reads does not run it again
- a changed file the test does not read runs it again
- a stopped (or broken-off) run is kept, or a kept red result comes back as anything but red
- the extra (lock files, tool versions) does not count, or a temp file is left behind
"""
from __future__ import annotations

import importlib.util
import os
import pathlib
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
    spec = importlib.util.spec_from_file_location("pipeline_test_cache", HERE / "test_cache.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="axf-test-cache-") as t:
        tmp = pathlib.Path(t)
        os.environ["AXF_PIPELINE_STATE"] = str(tmp / "state")
        TC = load()
        repo = tmp / "repo"
        (repo / "src").mkdir(parents=True)
        (repo / "src" / "a.py").write_text("A = 1\n")
        (repo / "src" / "b.py").write_text("B = 2\n")
        (repo / "other.py").write_text("X = 0\n")
        reads = ["src/b.py", "src/a.py"]
        runs = {"n": 0}
        verdict = {"state": "pass"}

        def run():
            runs["n"] += 1
            return {**verdict, "took": runs["n"]}

        first = TC.run_or_kept("t.one", reads, repo, run)
        check(first["kept"] is False and runs["n"] == 1 and first["result"]["state"] == "pass", "the first run runs the test", first)
        again = TC.run_or_kept("t.one", reads, repo, run)
        check(again["kept"] is True and runs["n"] == 1 and again["result"] == first["result"],
              "an unchanged test uses the kept result and is not run again", again)
        check(TC.key("t.one", reads, repo) == TC.key("t.one", list(reversed(reads)), repo), "the order the files are named in does not count")
        check(TC.key("t.one", reads, repo) != TC.key("t.two", reads, repo), "the test's own name counts")

        (repo / "other.py").write_text("X = 1\n")
        same = TC.run_or_kept("t.one", reads, repo, run)
        check(same["kept"] is True and runs["n"] == 1, "a changed file the test does not read does not run it again", same)

        (repo / "src" / "a.py").write_text("A = 2\n")   # one byte changed
        changed = TC.run_or_kept("t.one", reads, repo, run)
        check(changed["kept"] is False and runs["n"] == 2, "one changed byte in a file it reads runs it again", changed)

        (repo / "src" / "a.py").unlink()
        gone = TC.run_or_kept("t.one", reads, repo, run)
        check(gone["kept"] is False and runs["n"] == 3, "a file it reads that is gone runs it again", gone)
        (repo / "src" / "a.py").write_text("A = 2\n")

        k1 = TC.key("t.one", reads, repo, extra=["package-lock.json:abc", "node 22.1"])
        k2 = TC.key("t.one", reads, repo, extra=["package-lock.json:abc", "node 22.2"])
        check(k1 != k2 and k1 != TC.key("t.one", reads, repo), "the extra (lock files, tool versions) counts", [k1, k2])

        for stopped in ("stopped", "timeout", "error", "broke", None):
            verdict.clear()
            if stopped:
                verdict["state"] = stopped
            n = runs["n"]
            a = TC.run_or_kept(f"t.stop.{stopped}", reads, repo, run)
            b = TC.run_or_kept(f"t.stop.{stopped}", reads, repo, run)
            check(a["kept"] is False and b["kept"] is False and runs["n"] == n + 2,
                  f"a run that ended {stopped or 'with no state'} is not kept: it runs again", [a, b])
        check(TC.put(TC.key("t.x", reads, repo), {"state": "stopped"}) is False, "put refuses a stopped result")

        verdict.clear()
        verdict["state"] = "fail"
        n = runs["n"]
        red = TC.run_or_kept("t.red", reads, repo, run)
        red2 = TC.run_or_kept("t.red", reads, repo, run)
        check(red["kept"] is False and red2["kept"] is True and runs["n"] == n + 1 and red2["result"]["state"] == "fail",
              "a kept red result is used too, and it is still red", red2)

        k = TC.key("t.red", reads, repo)
        bad = TC.state_dir() / f"{k}.json"
        bad.write_text("{not json")
        check(TC.get(k) is None, "an unreadable kept file counts as never kept")
        check(TC.get("0" * 64) is None, "a key never kept gives None")
        try:
            TC.get("../../etc/passwd")
            check(False, "a key that is not a hash is refused")
        except ValueError:
            check(True, "a key that is not a hash is refused")

        left = [p.name for p in TC.state_dir().iterdir() if p.name.startswith(".tmp-")]
        check(not left, "no temp file is left behind", left)
        check(str(TC.state_dir()).startswith(str(tmp)), "the kept results live under the state folder it was given", str(TC.state_dir()))

    print(f"\n{passed} passed, {len(fails)} failed")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
