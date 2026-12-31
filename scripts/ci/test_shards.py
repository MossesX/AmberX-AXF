#!/usr/bin/env python3
"""Tests of scripts/ci/shards.py (the CI shard divider): python3 scripts/ci/test_shards.py

On a scratch repo (themes, plugins, a check registry) and on this checkout: every item is in exactly one part for N
from 1 to 8, an item without a timing is still in a part, parts differ by at most the longest item, a new plugin folder
or theme shows up with no list edited, --record keeps the last runs, and theme-swap --parts 4 gives four parts.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
import shards  # noqa: E402

FAILS: list[str] = []
COUNT = 0


def check(cond: bool, what: str) -> None:
    global COUNT
    COUNT += 1
    print(("  ok   " if cond else "  FAIL ") + what)
    if not cond:
        FAILS.append(what)


def cli(*args: str, root: Path | None = None, timings: Path | None = None) -> subprocess.CompletedProcess:
    a = [sys.executable, str(HERE / "shards.py"), *args]
    if root:
        a += ["--root", str(root)]
    if timings:
        a += ["--timings", str(timings)]
    return subprocess.run(a, capture_output=True, text=True, timeout=120)


def write(p: Path, data) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data) if not isinstance(data, str) else data, encoding="utf-8")


def scratch_repo(d: Path) -> None:
    for t, ids in (("color-theme", ["alpha", "beta", "gamma", "delta", "eps"]), ("style-theme", ["soft", "sharp", "glass"])):
        for i in ids:
            write(d / f"framework/assets/{t}/{i}.json", {"$axf": "asset@1", "type": t, "id": i, "tags": []})
    write(d / "framework/assets/color-theme/shell.json", {"$axf": "asset@1", "type": "color-theme", "id": "shell", "tags": ["amberx-only"]})
    write(d / "framework/assets/color-theme/broken.json", "{not json")
    write(d / "apps/console-web/src/assets/color-theme/own.json", {"$axf": "asset@1", "type": "color-theme", "id": "own"})
    for f, test in (("a-plug", "test.py"), ("b-plug", "toolbar.test.mjs"), ("c-plug", "test.mts"), ("d-plug", "test.py")):
        write(d / f"apps/console-web/plugins/{f}/plugin.json", {"id": f})
        write(d / f"apps/console-web/plugins/{f}/{test}", "")
    write(d / "apps/console-web/plugins/no-tests/plugin.json", {"id": "no-tests"})
    write(d / "apps/console-web/plugins/_template/plugin.json", {"id": "t"})
    write(d / "apps/console-web/plugins/_template/test.py", "")
    write(d / "apps/console-web/plugins/no-manifest/test.py", "")
    checks = [{"id": f"web-{k}", "job": "console", "run": f"node framework/spec/w{k}.mjs"} for k in range(6)]
    checks += [{"id": f"py-{k}", "job": "console", "run": f"python3 services/p{k}.py"} for k in range(4)]
    checks += [{"id": "eng", "job": "engine", "run": "node x.mjs"}]
    write(d / "framework/cli/ci-checks.mjs", f"export const CHECKS = {json.dumps(checks)};\n")


def exactly_once(items: list[str], parts: list[list[str]]) -> bool:
    flat = [i for p in parts for i in p]
    return sorted(flat) == sorted(items) and len(flat) == len(set(flat))


def spread_ok(parts: list[list[str]], w: dict[str, float]) -> bool:
    loads = [sum(w[i] for i in p) for p in parts]
    return max(loads) - min(loads) <= max(w.values(), default=0) + 1e-9


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="axf-shards-"))
    try:
        repo = tmp / "repo"
        scratch_repo(repo)
        timings = tmp / "timings.json"
        write(timings, {"suites": {"plugins": {"a-plug": [30, 50], "b-plug": [5]}, "theme-swap": {"color-theme/alpha": [9]},
                                   "web-python": {"web-0": [100], "web-1": [5], "py-0": [3]}}})

        print("items are found from the repo")
        themes = shards.items_of("theme-swap", repo)
        check(themes == ["color-theme/alpha", "color-theme/beta", "color-theme/delta", "color-theme/eps", "color-theme/gamma",
                         "color-theme/own", "style-theme/glass", "style-theme/sharp", "style-theme/soft"], f"themes: {themes}")
        check("color-theme/shell" not in themes, "an amberx-only theme stays out (the console's bake leaves it out)")
        plugins = shards.items_of("plugins", repo)
        check(plugins == ["a-plug", "b-plug", "c-plug", "d-plug"], f"plugins with a test of their own: {plugins}")
        wp = shards.items_of("web-python", repo)
        check(len(wp) == 10 and "eng" not in wp, "web-python: the console job's checks only")

        print("every item is in exactly one part, N = 1..8, every suite")
        for suite in shards.SUITES:
            items = shards.items_of(suite, repo)
            for n in range(1, 9):
                parts, w = shards.plan(suite, n, repo, timings)
                check(len(parts) == n and exactly_once(items, parts) and spread_ok(parts, w),
                      f"{suite} N={n}: {n} parts, each item once, spread <= longest item")
        print("the same through the command line")
        for n in (1, 3, 8):
            got = [cli("--suite", "plugins", "--parts", str(n), "--index", str(i), root=repo, timings=timings).stdout.split() for i in range(n)]
            check(exactly_once(plugins, got), f"cli plugins N={n}: each folder printed in exactly one part")
        r = cli("--suite", "theme-swap", "--list", root=repo, timings=timings)
        check(r.stdout.split() == themes, "--list prints every item")

        print("an item with no timing")
        w = shards.weights(plugins, {"a-plug": [30, 50], "b-plug": [5]})
        check(w["a-plug"] == 40 and w["b-plug"] == 5, "a timed item weighs the mean of its runs")
        check(w["c-plug"] == 22.5 and w["d-plug"] == 22.5, "an untimed item counts as the mean of the others")
        check(shards.weights(["x", "y"], {}) == {"x": 1.0, "y": 1.0}, "no timings at all: every item even")
        parts, _ = shards.plan("plugins", 2, repo, tmp / "missing.json")
        check(exactly_once(plugins, parts), "no timings file: every item still in a part")

        print("parts take about the same time")
        w = {f"i{k}": float(v) for k, v in enumerate([90, 70, 40, 33, 30, 21, 12, 9, 8, 5, 3, 2, 1])}
        for n in range(1, 9):
            p = shards.divide(list(w), w, n)
            check(exactly_once(list(w), p) and spread_ok(p, w), f"longest first into the lightest part, N={n}")
        check(shards.divide(["a", "b"], {"a": 1.0, "b": 1.0}, 2) == shards.divide(["a", "b"], {"a": 1.0, "b": 1.0}, 2), "the cut is deterministic")

        print("web-python: web checks and Python checks, unless one side is much longer")
        even = tmp / "even.json"
        write(even, {"suites": {"web-python": {**{f"web-{k}": [1] for k in range(6)}, **{f"py-{k}": [1.5] for k in range(4)}}}})
        parts, _ = shards.plan("web-python", 2, repo, even)
        check(parts == [[f"web-{k}" for k in range(6)], [f"py-{k}" for k in range(4)]], f"close sides: web | python ({parts})")
        parts, w = shards.plan("web-python", 2, repo, timings)
        check(parts[0] != [f"web-{k}" for k in range(6)] and exactly_once(wp, parts) and spread_ok(parts, w),
              "web side far longer: a finer cut by time")

        print("a new plugin folder or theme shows up with no list edited")
        write(repo / "apps/console-web/plugins/new-plug/plugin.json", {"id": "new-plug"})
        write(repo / "apps/console-web/plugins/new-plug/test.py", "")
        write(repo / "framework/assets/style-theme/fresh.json", {"$axf": "asset@1", "type": "style-theme", "id": "fresh"})
        for n in (1, 4, 8):
            got = [cli("--suite", "plugins", "--parts", str(n), "--index", str(i), root=repo, timings=timings).stdout.split() for i in range(n)]
            check(sum(g.count("new-plug") for g in got) == 1, f"new-plug in exactly one of {n} parts")
        got = [cli("--suite", "theme-swap", "--parts", "4", "--index", str(i), root=repo, timings=timings).stdout.split() for i in range(4)]
        check(sum(g.count("style-theme/fresh") for g in got) == 1, "a new style theme is in exactly one part")

        print("--only divides the items in scope")
        parts, _ = shards.plan("plugins", 2, repo, timings, ["b-plug", "new-plug", "gone"])
        check(exactly_once(["b-plug", "new-plug"], parts), "--only: only those, each once, unknown names dropped")

        print("--record")
        rec = tmp / "rec.json"
        codes = [cli("--record", "plugins", "a-plug", str(s), timings=rec).returncode for s in range(1, 8)]
        check(codes == [0] * 7, "seven timings recorded")
        t = json.loads(rec.read_text())
        check(t["suites"]["plugins"]["a-plug"] == [3.0, 4.0, 5.0, 6.0, 7.0], f"keeps the last {shards.KEEP} runs ({t['suites']['plugins']['a-plug']})")
        check(cli("--record", "nope", "x", "1", timings=rec).returncode == 2, "an unknown suite is refused")
        check(cli("--record", "plugins", "x", "-1", timings=rec).returncode == 2, "negative seconds are refused")
        check(cli("--record", "plugins", "x", "abc", timings=rec).returncode == 2, "seconds that are not a number are refused")

        print("bad command lines")
        check(cli("--suite", "plugins", "--parts", "3", "--index", "3", root=repo).returncode == 2, "--index past the parts is refused")
        check(cli("--suite", "plugins", "--parts", "0", "--index", "0", root=repo).returncode == 2, "--parts 0 is refused")
        check(cli("--suite", "other", "--list", root=repo).returncode == 2, "an unknown suite is refused")

        print("this checkout")
        real = HERE / "timings.json"
        tj = json.loads(real.read_text())
        check(set(tj.get("suites", {})) == set(shards.SUITES), "timings.json has every suite")
        parts4 = [cli("--suite", "theme-swap", "--parts", "4", "--index", str(i)).stdout.split() for i in range(4)]
        check(all(parts4), f"theme-swap --parts 4: four parts, none empty ({[len(p) for p in parts4]})")
        check(exactly_once(shards.items_of("theme-swap", ROOT), parts4), "theme-swap: every theme once")
        for suite, n in (("web-python", 2), ("plugins", 3)):
            items = shards.items_of(suite, ROOT)
            parts, w = shards.plan(suite, n, ROOT, real)
            check(bool(items) and exactly_once(items, parts) and spread_ok(parts, w), f"{suite} --parts {n}: {len(items)} items, each once, balanced")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\n{COUNT - len(FAILS)} of {COUNT} checks passed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
