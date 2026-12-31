#!/usr/bin/env python3
"""
CI shard divider (build p-a22af5e9): cuts a slow CI suite into parts that take about the same time, so the parts run
side by side on separate machines and nothing runs twice.

    python3 scripts/ci/shards.py --suite theme-swap|web-python|plugins --parts N --index I   # the items of part I (0-based) of N
    python3 scripts/ci/shards.py --suite <suite> --list                                     # every item of the suite
    python3 scripts/ci/shards.py --record <suite> <item> <seconds>                          # add a timing
    python3 scripts/ci/shards.py --suite <suite> --parts N --plan                           # every part with its estimate

Options: --only "<items>|*" divides only those items (e.g. the plugins ci-scope put in scope; '*' or absent = all),
--root <dir> (default: this checkout), --timings <file> (default: scripts/ci/timings.json).

Items are found from the repo, never from a list written by hand:
  theme-swap  the colour and style themes apps/console-web/scripts/theme-swap.mjs goes through: every color-theme and
              style-theme asset of framework/assets (less the AmberX shell's own, tagged amberx-only, which the
              console's bake leaves out) and of apps/console-web/src/assets; printed as `<type>/<id>`.
  web-python  the console job's checks of framework/cli/ci-checks.mjs (job console), by id. With --parts 2 the two
              parts are the web checks and the Python checks, unless one side is longer than the other by more than
              the longest check: then it is the same cut by time as any other N.
  plugins     the console plugin folders (apps/console-web/plugins/<folder>/plugin.json, not _ or . folders) with a
              test of their own (test.py, toolbar.test.mjs, test.mts), the same ones `ci-scope.mjs run --job plugins` runs.

Parts are filled longest first into the lightest part, by the mean of each item's last timings (an item with no timing
counts as the mean of the others), so parts differ by at most the longest item. Every item is in exactly one part.
Items within a part print in the suite's own order.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

SUITES = ("theme-swap", "web-python", "plugins")
KEEP = 5  # timings kept per item (the mean of these is its weight)
HERE = Path(__file__).resolve().parent
DEFAULT_ROOT = HERE.parent.parent
THEME_TYPES = ("color-theme", "style-theme")
AMBERX_ONLY_TAG = "amberx-only"  # framework/cli/shared-assets.mjs AMBERX_ONLY_TAG
PLUGIN_TESTS = ("test.py", "toolbar.test.mjs", "test.mts")  # framework/cli/ci-scope.mjs pluginTestCommands
PLUGINS_REL = "apps/console-web/plugins"
PY_RUN = re.compile(r"^\s*(?:cd\s+\S+\s*&&\s*)?(?:python3?|pytest|pip3?)\b")


class ShardError(Exception):
    pass


# ---------------------------------------------------------------- items, found from the repo

def _read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def theme_items(root: Path) -> list[str]:
    """`<type>/<id>` of every colour and style theme the console is baked with (its picker lists these)."""
    out: list[str] = []
    for t in THEME_TYPES:
        seen: set[str] = set()
        for base, shared in ((root / "framework/assets" / t, True), (root / "apps/console-web/src/assets" / t, False)):
            if not base.is_dir():
                continue
            for f in sorted(base.rglob("*.json")):
                a = _read_json(f)
                if not isinstance(a, dict) or a.get("$axf") != "asset@1" or a.get("type") != t or not a.get("id"):
                    continue
                if shared and AMBERX_ONLY_TAG in (a.get("tags") or []):
                    continue
                seen.add(str(a["id"]))
        out += [f"{t}/{i}" for i in sorted(seen)]
    return out


def console_checks(root: Path) -> list[dict]:
    """[{id, run}] of the console job's checks, read from framework/cli/ci-checks.mjs by node (its CHECKS, in order)."""
    root = Path(root).resolve()
    reg = root / "framework/cli/ci-checks.mjs"
    if not reg.is_file():
        raise ShardError(f"no check registry at {reg}")
    js = ("import(process.argv[1]).then((m) => console.log(JSON.stringify(m.CHECKS.filter((c) => c.job === 'console')"
          ".map((c) => ({ id: c.id, run: c.run })))))")
    try:
        r = subprocess.run(["node", "-e", js, reg.as_uri()], capture_output=True, text=True, timeout=60, cwd=root)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ShardError(f"could not read the check registry with node: {e}") from e
    if r.returncode != 0:
        raise ShardError(f"could not read the check registry: {r.stderr.strip()[-400:]}")
    return json.loads(r.stdout)


def is_python(run: str) -> bool:
    return bool(PY_RUN.match(run or ""))


def plugin_items(root: Path) -> list[str]:
    """Plugin folders with a plugin.json and a test of their own, sorted (ci-scope's pluginGraph + pluginTestCommands)."""
    d = root / PLUGINS_REL
    if not d.is_dir():
        return []
    out = []
    for p in sorted(d.iterdir()):
        if not p.is_dir() or p.name.startswith(("_", ".")):
            continue
        if _read_json(p / "plugin.json") is None:
            continue
        if any((p / t).is_file() for t in PLUGIN_TESTS):
            out.append(p.name)
    return out


def items_of(suite: str, root: Path) -> list[str]:
    if suite == "theme-swap":
        return theme_items(root)
    if suite == "web-python":
        return [c["id"] for c in console_checks(root)]
    if suite == "plugins":
        return plugin_items(root)
    raise ShardError(f"unknown suite {suite!r} (one of {', '.join(SUITES)})")


# ---------------------------------------------------------------- timings

def load_timings(path: Path) -> dict:
    t = _read_json(path) if path.is_file() else None
    if not isinstance(t, dict):
        t = {}
    t.setdefault("suites", {})
    for s in SUITES:
        t["suites"].setdefault(s, {})
    return t


def record(path: Path, suite: str, item: str, seconds: float) -> None:
    if suite not in SUITES:
        raise ShardError(f"unknown suite {suite!r} (one of {', '.join(SUITES)})")
    if not item:
        raise ShardError("no item named")
    if not (seconds >= 0) or seconds == float("inf"):
        raise ShardError(f"seconds must be a number of 0 or more, not {seconds!r}")
    t = load_timings(path)
    runs = [x for x in t["suites"][suite].get(item, []) if isinstance(x, (int, float))]
    t["suites"][suite][item] = (runs + [round(float(seconds), 1)])[-KEEP:]
    t["suites"] = {s: dict(sorted(v.items())) for s, v in t["suites"].items()}
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(t, indent=1) + "\n", encoding="utf-8")  # axf-data: not data (CI's own timing table in the repo, read by the shard divider; not app data)
    os.replace(tmp, path)


def weights(items: list[str], suite_timings: dict) -> dict[str, float]:
    """Each item's weight: the mean of its kept timings; an item with none counts as the mean of the others (else 1)."""
    known: dict[str, float] = {}
    for i in items:
        runs = [float(x) for x in suite_timings.get(i, []) if isinstance(x, (int, float)) and x >= 0]
        if runs:
            known[i] = sum(runs) / len(runs)
    fill = sum(known.values()) / len(known) if known else 1.0
    return {i: known.get(i, fill) for i in items}


# ---------------------------------------------------------------- dividing

def divide(items: list[str], w: dict[str, float], n: int) -> list[list[str]]:
    """Longest first into the lightest part (ties: the lower part). Every item in exactly one part, suite order kept."""
    if n < 1:
        raise ShardError("--parts must be 1 or more")
    order = {i: k for k, i in enumerate(items)}
    parts: list[list[str]] = [[] for _ in range(n)]
    load = [0.0] * n
    for i in sorted(items, key=lambda x: (-w[x], order[x])):
        k = min(range(n), key=lambda j: (load[j], j))
        parts[k].append(i)
        load[k] += w[i]
    return [sorted(p, key=order.__getitem__) for p in parts]


def web_python_sides(checks: list[dict], w: dict[str, float]) -> list[list[str]] | None:
    """The web checks and the Python checks as two parts, when they are close enough (within the longest check)."""
    web = [c["id"] for c in checks if not is_python(c["run"])]
    py = [c["id"] for c in checks if is_python(c["run"])]
    if not web or not py:
        return None
    gap = abs(sum(w[i] for i in web) - sum(w[i] for i in py))
    return [web, py] if gap <= max(w.values()) else None


def plan(suite: str, n: int, root: Path, timings_path: Path, only: list[str] | None = None) -> tuple[list[list[str]], dict[str, float]]:
    checks = console_checks(root) if suite == "web-python" else None
    items = [c["id"] for c in checks] if checks is not None else items_of(suite, root)
    if only is not None:
        keep = set(only)
        items = [i for i in items if i in keep]
        if checks is not None:
            checks = [c for c in checks if c["id"] in keep]
    w = weights(items, load_timings(timings_path)["suites"].get(suite, {}))
    if checks is not None and n == 2 and items:
        sides = web_python_sides(checks, w)
        if sides:
            return sides, w
    return divide(items, w, n), w


# ---------------------------------------------------------------- command line

def _words(v: str | None) -> list[str] | None:
    if v is None or v.strip() == "*":
        return None
    return v.split()


def main(argv: list[str]) -> int:
    def opt(name: str, default=None):
        if name in argv:
            k = argv.index(name)
            if k + 1 >= len(argv):
                raise ShardError(f"{name} needs a value")
            return argv[k + 1]
        return default

    if not argv or "--help" in argv or "-h" in argv:
        print(__doc__.strip())
        return 0 if argv else 2
    root = Path(opt("--root") or os.environ.get("AXF_SHARDS_ROOT") or DEFAULT_ROOT).resolve()
    timings_path = Path(opt("--timings") or HERE / "timings.json")
    if "--record" in argv:
        k = argv.index("--record")
        args = argv[k + 1:k + 4]
        if len(args) < 3:
            raise ShardError("usage: --record <suite> <item> <seconds>")
        try:
            secs = float(args[2])
        except ValueError as e:
            raise ShardError(f"seconds must be a number, not {args[2]!r}") from e
        record(timings_path, args[0], args[1], secs)
        return 0
    suite = opt("--suite")
    if suite not in SUITES:
        raise ShardError(f"--suite must be one of {', '.join(SUITES)}")
    only = _words(opt("--only"))
    if "--list" in argv:
        items = items_of(suite, root)
        for i in items if only is None else [x for x in items if x in set(only)]:
            print(i)
        return 0
    try:
        n = int(opt("--parts", ""))
    except ValueError as e:
        raise ShardError("--parts N is needed (a whole number, 1 or more)") from e
    parts, w = plan(suite, n, root, timings_path, only)
    if "--plan" in argv:
        for k, p in enumerate(parts):
            print(f"part {k}: {len(p)} item(s), about {sum(w[i] for i in p):.1f} s: {' '.join(p)}")
        return 0
    try:
        idx = int(opt("--index", ""))
    except ValueError as e:
        raise ShardError("--index I is needed (0-based, under --parts)") from e
    if not 0 <= idx < n:
        raise ShardError(f"--index must be from 0 to {n - 1}")
    for i in parts[idx]:
        print(i)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except ShardError as e:
        print(f"shards: {e}", file=sys.stderr)
        sys.exit(2)
