#!/usr/bin/env python3
"""Dry run of the splitter on a copy of a plan: the rounds, what runs side by side, each step's files, why a step waits.

    python3 apps/devconsole/plugins/pipeline/dry_split.py <plan.json> [--repo <checkout>] [--answers <folder>]
            [--as-written] [--lists <lists.json>] [--model off] [--splitter <pipeline folder>] [--studio <model.ts>] [--json]

It reads a file and prints; it asks Build Studio nothing, reports nothing, starts nothing. The plan in the file is a
copy (what `build-studio.plan` answers, or its `item` / `plan`): the real one is never changed, started or split again.

- The splitter is this folder's own (`host/splitter.py`), so the answer is what the pipeline would get. The rounds and
  the wait lines are Build Studio's own (`parallelGroups`, `waitLines` in ../build-studio/model.ts), asked through
  node, never a second copy of that code.
- A copy is made ready the way a plan is before its first split: every step to do, no dependency carried over from an
  earlier split, the lists a person gave. `--lists` gives those lists back to a plan that was built already (Build
  Studio keeps what a finished step really changed in their place): {"<step id>": ["folder/", ...]}. `--as-written`
  keeps the copy's lists and dependencies exactly as they are.
- The model pass is the real one (one call per plan, on this host) unless `--model off`. `--answers <folder>` keeps
  each plan's answer in `<plan id>.answer.json` and uses it again the next time, so a run can be repeated and the
  other copy of the splitter can be given the very same answer.
- `--repo` is the checkout the files are looked up in (default: this one). `--splitter` and `--studio` ask another
  copy of the code (Pipeline v1's folder, or a checkout of an earlier commit): how a "before" is made.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]


def load_splitter(folder: Path = HERE) -> Any:
    """The splitter of a pipeline folder (this one's `host/`, or Pipeline v1's `server/`), loaded as its package is."""
    pkg = folder / ("host" if (folder / "host/splitter.py").is_file() else "server")
    name = f"dry_split_{abs(hash(str(pkg)))}"
    if name not in sys.modules:
        # only the splitter and what it imports: the package's own __init__ (the whole pipeline) is not run
        spec = importlib.util.spec_from_loader(name, loader=None, is_package=True)
        mod = importlib.util.module_from_spec(spec)
        mod.__path__ = [str(pkg)]  # type: ignore[attr-defined]
        sys.modules[name] = mod
    return importlib.import_module(name + ".splitter")


def the_copy(doc: dict[str, Any], lists: dict[str, list[str]] | None = None, as_written: bool = False) -> dict[str, Any]:
    """A plan as it stands before its first split: title, notes and steps (id, title, text, files, checks)."""
    it = doc.get("item") or doc.get("plan") or doc
    steps = []
    for s in it.get("steps") or []:
        st = {"id": s["id"], "title": s.get("title") or "", "text": s.get("text") or "", "status": "todo",
              "files": list(s.get("files") or []), "filesFrom": s.get("filesFrom") or "plan", "after": list(s.get("after") or [])}
        if not as_written:
            st["after"] = []
            if lists and s["id"] in lists:
                st["files"], st["filesFrom"] = list(lists[s["id"]]), "plan"
        steps.append(st)
    return {"id": it.get("id") or "", "title": it.get("title") or "", "notes": it.get("notes") or "", "steps": steps}


_NODE = r"""
import * as mod from '%s';
const M = typeof mod.parallelGroups === 'function' ? mod : mod.default;
const steps = JSON.parse(await new Promise((r) => { let s = ''; process.stdin.on('data', (c) => (s += c)).on('end', () => r(s)); }));
const groups = M.parallelGroups(steps);
const waits = typeof M.waitLines === 'function' ? Object.fromEntries(M.waitLines(steps)) : {};
console.log('\n@@' + JSON.stringify({ groups, waits }));
"""


def studio_groups(steps: list[dict[str, Any]], model_ts: Path) -> dict[str, Any]:
    """Build Studio's own rounds and wait lines for these steps ({groups, waits})."""
    r = subprocess.run(["npx", "-y", "tsx", "--input-type=module", "-e", _NODE % str(model_ts).replace("\\", "/")],
                       input=json.dumps(steps), capture_output=True, text=True, timeout=300, cwd=str(model_ts.parents[4]))
    line = next((x for x in reversed(r.stdout.splitlines()) if x.startswith("@@")), "")
    if r.returncode != 0 or not line:
        raise SystemExit(f"Build Studio's rounds could not be asked: {(r.stderr or r.stdout).strip()[-400:]}")
    return json.loads(line[2:])


def dry(plan: dict[str, Any], repo: Path, sp: Any = None, answers: Path | None = None, model: str = "",
        model_ts: Path | None = None) -> dict[str, Any]:
    """→ {id, title, by, model, rounds: [[step numbers]], steps: [{n, id, title, round, files, from, after, wait}], log}."""
    sp = sp or load_splitter()
    kept = answers / f"{plan['id'] or 'plan'}.answer.json" if answers else None

    def asker(prompt: str, r: Path) -> tuple[str, str]:
        if kept and kept.is_file():
            return json.loads(kept.read_text())["answer"], ""
        if model == "off":
            return "", "the model pass is off (--model off)"
        text, err = sp.ask(prompt, r)
        if kept and not err:
            kept.parent.mkdir(parents=True, exist_ok=True)
            kept.write_text(json.dumps({"plan": plan["id"], "prompt": prompt, "answer": text}, indent=1))  # axf-data: not data (a dry run's own output, asked for on the command line)
        return text, err

    res = sp.split(plan, repo, asker=asker)
    now = [{**st, "files": x["files"], "after": x["after"], "filesFrom": x.get("filesFrom", st["filesFrom"])} for st, x in zip(plan["steps"], res["steps"])]
    g = studio_groups(now, model_ts or HERE.parent / "build-studio/model.ts")
    num = {s["id"]: i for i, s in enumerate(now, 1)}
    where = {sid: n for n, grp in enumerate(g["groups"], 1) for sid in grp}
    log = sp.explain(g["groups"], now, res) if hasattr(sp, "explain") else []
    steps = [{"n": num[s["id"]], "id": s["id"], "title": s["title"], "round": where.get(s["id"], 0), "files": s["files"],
              "from": x.get("from", ""), "after": [num[a] for a in s["after"] if a in num], "wait": g["waits"].get(s["id"], ""),
              "why": x.get("why", ""), "scope": x.get("folders") or []} for s, x in zip(now, res["steps"])]
    return {"id": plan["id"], "title": plan["title"], "by": res["by"], "model": res["model"],
            "rounds": [[num[x] for x in grp] for grp in g["groups"]], "steps": steps, "log": log}


def words(d: dict[str, Any]) -> str:
    """The dry run in plain lines."""
    n = len(d["steps"])
    side = max((len(r) for r in d["rounds"]), default=0)
    out = [f"{d['title']} ({d['id']}): {n} step{'' if n == 1 else 's'} in {len(d['rounds'])} round{'' if len(d['rounds']) == 1 else 's'}"
           + (f", up to {side} side by side" if side > 1 else ", one at a time")]
    for i, r in enumerate(d["rounds"], 1):
        out.append(f"  round {i}: step {', '.join(map(str, r))}" + (" side by side" if len(r) > 1 else ""))
    for s in d["steps"]:
        out.append(f"  step {s['n']} (round {s['round']}): {s['title'][:90]}")
        out.append(f"      files ({len(s['files'])}): {', '.join(s['files']) or 'none found'}")
        out.append(f"      {s['wait'] or ('Starts at once' if s['round'] == 1 else 'Runs when its round comes')}")
    m = d["model"]
    if m.get("asked"):
        out.append("  model pass: " + (f"not used ({m['error']})" if m.get("error") else "named files and dependencies"))
    return "\n".join(out)


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="Dry run of the splitter on a copy of a plan. Changes nothing.")
    ap.add_argument("plans", nargs="+")
    ap.add_argument("--repo", default=str(REPO))
    ap.add_argument("--answers")
    ap.add_argument("--lists")
    ap.add_argument("--as-written", action="store_true")
    ap.add_argument("--model", default="")
    ap.add_argument("--splitter", default=str(HERE), help="the pipeline folder whose splitter is asked (default: this one)")
    ap.add_argument("--studio", default="", help="the Build Studio model.ts whose rounds are asked (default: this console's)")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    lists = json.loads(Path(a.lists).read_text()) if a.lists else None
    sp = load_splitter(Path(a.splitter).resolve())
    got = [dry(the_copy(json.loads(Path(p).read_text()), lists, a.as_written), Path(a.repo).resolve(), sp,
               Path(a.answers) if a.answers else None, a.model, Path(a.studio).resolve() if a.studio else None) for p in a.plans]
    print(json.dumps(got, indent=1) if a.json else "\n\n".join(words(d) for d in got))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
