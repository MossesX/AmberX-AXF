#!/usr/bin/env python3
"""Dry run of the splitter on a copy of a plan: the rounds, what runs side by side, each step's files, why a step waits.

    python3 apps/devconsole/plugins/pipeline/dry_split.py <plan.json> [--repo <checkout>] [--answers <folder>]
            [--as-written] [--lists <lists.json>] [--model off] [--splitter <pipeline folder>] [--studio <model.ts>] [--json]
            [--design | --compare] [--slots <n>] [--md] [--ask-timeout <seconds>]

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
- `--design` asks the new way instead (Dec 29 2026): the splitter's `design`, Fable making its own build steps from the
  whole plan, cut for `--slots` step slots (default 6, Build Studio's own), then the file pass the host makes over
  them, as `split_next` does at a take. `--compare` asks both and puts them side by side: the old way (`split`: the
  plan's steps kept as they are) and the new (`design`), each with its steps, how many start at once, the most slots
  used at the same time, every step's model and why, and for the new way which build steps cover every planning step
  (`uncovered` must be empty). `--md` prints the comparison as a table for a report. With `--answers` every answer of
  the design is kept too (`<plan id>.design.answer.json`, `.design-2.` when it was asked again, `.design-files.`).
  A design that fell back says so, with why: it is never shown as a design.
- `--repo` is the checkout the files are looked up in (default: this one). `--splitter` and `--studio` ask another
  copy of the code (Pipeline v1's folder, or a checkout of an earlier commit): how a "before" is made.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import subprocess
import sys
import time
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


def _hand(v: Any) -> str:
    m = str(v or "").strip().lower()
    return m if m in ("fable", "opus") else ""


def the_copy(doc: dict[str, Any], lists: dict[str, list[str]] | None = None, as_written: bool = False) -> dict[str, Any]:
    """A plan as it stands before its first split: title, notes and steps (id, title, text, files, checks)."""
    it = doc.get("item") or doc.get("plan") or doc
    steps = []
    for s in it.get("steps") or []:
        st = {"id": s["id"], "title": s.get("title") or "", "text": s.get("text") or "", "status": "todo",
              "files": list(s.get("files") or []), "filesFrom": s.get("filesFrom") or "plan", "after": list(s.get("after") or []),
              # a model set by hand stays set (`build-studio.plan` answers it as the step's `model`; a build handed to the pipeline as `modelPick`)
              "modelPick": _hand(s.get("modelPick") if "modelPick" in s else s.get("model")), **({"minutes": s["minutes"]} if s.get("minutes") else {})}
        if not as_written:
            st["after"] = []
            if lists and s["id"] in lists:
                st["files"], st["filesFrom"] = list(lists[s["id"]]), "plan"
        steps.append(st)
    return {"id": it.get("id") or "", "title": it.get("title") or "", "notes": it.get("notes") or "", "steps": steps,
            **({"model": _hand(it.get("model"))} if _hand(it.get("model")) else {})}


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


def keeper(sp: Any, plan: dict[str, Any], answers: Path | None, model: str = "", tag: str = "") -> Any:
    """The model pass of a dry run: the real one (`sp.ask`), unless it is off; with `answers`, every answer is kept in
    `<plan id>[.<tag>][-<n>].answer.json` (n from the second ask on) and used again the next time."""
    asked = [0]

    def asker(prompt: str, r: Path) -> tuple[str, str]:
        asked[0] += 1
        name = f"{plan['id'] or 'plan'}{'.' + tag if tag else ''}{'-' + str(asked[0]) if asked[0] > 1 else ''}.answer.json"
        kept = answers / name if answers else None
        if kept and kept.is_file():
            return json.loads(kept.read_text())["answer"], ""
        if model == "off":
            return "", "the model pass is off (--model off)"
        t0 = time.time()
        text, err = sp.ask(prompt, r, getattr(sp, "DESIGN_TIMEOUT_S", 0)) if tag == "design" else sp.ask(prompt, r)
        took = round(time.time() - t0)
        print(f"[dry split] {name[:-12]}: the model {'did not answer' if err else 'answered'} in {took} s" + (f" ({err[:160]})" if err else ""), file=sys.stderr, flush=True)
        if kept and not err:
            kept.parent.mkdir(parents=True, exist_ok=True)
            kept.write_text(json.dumps({"plan": plan["id"], "prompt": prompt, "answer": text, "seconds": took}, indent=1))  # axf-data: not data (a dry run's own output, asked for on the command line)
        return text, err

    return asker


def dry(plan: dict[str, Any], repo: Path, sp: Any = None, answers: Path | None = None, model: str = "",
        model_ts: Path | None = None) -> dict[str, Any]:
    """→ {id, title, by, model, rounds: [[step numbers]], steps: [{n, id, title, round, files, from, after, wait}], log}."""
    sp = sp or load_splitter()
    asker = keeper(sp, plan, answers, model)

    res = sp.split(plan, repo, asker=asker)
    now = [{**st, "files": x["files"], "after": x["after"], "filesFrom": x.get("filesFrom", st["filesFrom"])} for st, x in zip(plan["steps"], res["steps"])]
    g = studio_groups(now, model_ts or HERE.parent / "build-studio/model.ts")
    num = {s["id"]: i for i, s in enumerate(now, 1)}
    where = {sid: n for n, grp in enumerate(g["groups"], 1) for sid in grp}
    log = sp.explain(g["groups"], now, res) if hasattr(sp, "explain") else []
    steps = [{"n": num[s["id"]], "id": s["id"], "title": s["title"], "round": where.get(s["id"], 0), "files": s["files"],
              "from": x.get("from", ""), "after": [num[a] for a in s["after"] if a in num], "wait": g["waits"].get(s["id"], ""),
              "why": x.get("why", ""), "scope": x.get("folders") or [],
              "model": x.get("model") or "", "modelBy": x.get("modelBy") or "words", "modelWhy": x.get("modelWhy") or ""} for s, x in zip(now, res["steps"])]
    return {"id": plan["id"], "title": plan["title"], "by": res["by"], "model": res["model"],
            "rounds": [[num[x] for x in grp] for grp in g["groups"]], "steps": steps, "log": log}


DEFAULT_SLOTS = 6   # Build Studio's own number of step slots (CONTROL.stepSlots.default)


def dry_design(plan: dict[str, Any], repo: Path, sp: Any = None, slots: int = DEFAULT_SLOTS, answers: Path | None = None, model: str = "",
               model_ts: Path | None = None) -> dict[str, Any]:
    """The new way on a copy of a plan: Fable's own build steps (`design`), then the file pass over them and Build
    Studio's rounds, as the host does at a take (`split_next`).
    → {id, title, by: fable | fallback, slots, asks, refused, planning: [{n, id, title}], and when by is fable:
       rounds, steps: [{n, id, title, round, files, after, why, wait, minutes, model, modelBy, modelWhy, covers: [planning
       numbers], carried}], covers: {"<planning number>": [build step numbers]}, uncovered: [planning numbers], log;
       when it fell back: why, loud (the note the build would carry)}."""
    sp = sp or load_splitter()
    if not hasattr(sp, "design"):
        raise SystemExit("this copy of the splitter has no design pass (it only keeps the plan's steps as they are)")
    planning = [{"n": i, "id": s["id"], "title": s["title"]} for i, s in enumerate(plan["steps"], 1)]
    kept = keeper(sp, plan, answers, model, "design")

    def asker(prompt: str, r: Path) -> tuple[str, str]:
        # only the design brief is asked here: when it falls back, the old way is not asked a second time (--compare shows it beside)
        return kept(prompt, r) if "Design the build steps" in prompt else ("", "not asked again in a dry run of the design")

    d = sp.design(plan, repo, slots, asker=asker)
    out = {"id": plan["id"], "title": plan["title"], "by": d["by"], "slots": slots, "asks": d.get("asks", 0), "refused": d.get("refused") or [],
           "planning": planning, "model": d["model"]}
    if d["by"] != "fable":   # never shown as a design: what a build would carry, in its own loud words
        return {**out, "why": d.get("why") or "", "loud": (d.get("loud") or {}).get("note", ""), "log": d.get("log") or []}
    made = [{**x, "status": "todo"} for x in d["steps"]]
    res = sp.split({**plan, "steps": made}, repo, asker=keeper(sp, plan, answers, model, "design-files"), keep=True)
    now = [{**st, "files": x["files"], "after": x["after"]} for st, x in zip(made, res["steps"])]
    g = studio_groups(now, model_ts or HERE.parent / "build-studio/model.ts")
    num = {s["id"]: i for i, s in enumerate(now, 1)}
    pnum = {p["id"]: p["n"] for p in planning}
    where = {sid: n for n, grp in enumerate(g["groups"], 1) for sid in grp}
    steps = [{"n": num[s["id"]], "id": s["id"], "title": s["title"], "round": where.get(s["id"], 0), "files": s["files"],
              "after": [num[a] for a in s["after"] if a in num], "why": s.get("why") or "", "wait": g["waits"].get(s["id"], ""),
              "minutes": s.get("minutes") or 0, "model": x.get("model") or s.get("model") or "", "modelBy": x.get("modelBy") or s.get("modelBy") or "",
              "modelWhy": x.get("modelWhy") or s.get("modelWhy") or "", "covers": [pnum[c] for c in s.get("covers") or [] if c in pnum],
              "carried": len(s.get("carried") or []), "chars": len(s.get("text") or "")} for s, x in zip(now, res["steps"])]
    # counted here, not taken from the splitter's word. Keys are the planning numbers as words ("1"), as they are after a trip through JSON
    covers = {str(p["n"]): [s["n"] for s in steps if p["n"] in s["covers"]] for p in planning}
    return {**out, "rounds": [[num[x] for x in grp] for grp in g["groups"]], "steps": steps, "covers": covers,
            "uncovered": [p["n"] for p in planning if not covers[str(p["n"])]],
            "log": [*(d.get("log") or []), *(sp.explain(g["groups"], now, res) if hasattr(sp, "explain") else [])]}


MODEL_NAMES = {"fable": "Fable", "opus": "Opus"}


def shape(d: dict[str, Any], slots: int) -> dict[str, Any]:
    """What a set of rounds means for the slots: {steps, rounds, atOnce (round 1), peak (the most slots used at the same
    time: the biggest round, no more than there are slots), models: {Fable: n, Opus: n, "word lists": n}, minutes}.
    Rounds run one after another, so a round's steps are what can be in the slots together."""
    rounds = d.get("rounds") or []
    models: dict[str, int] = {}
    for s in d.get("steps") or []:
        k = MODEL_NAMES.get(s.get("model") or "", "word lists")
        models[k] = models.get(k, 0) + 1
    mins = {s["n"]: s.get("minutes") or 0 for s in d.get("steps") or []}
    return {"steps": len(d.get("steps") or []), "rounds": len(rounds), "atOnce": len(rounds[0]) if rounds else 0,
            "peak": min(max(1, slots), max((len(r) for r in rounds), default=0)), "models": models,
            "minutes": {"work": sum(mins.values()), "wall": sum(max((mins.get(n, 0) for n in r), default=0) for r in rounds)}}


def compare(plan: dict[str, Any], repo: Path, sp: Any = None, slots: int = DEFAULT_SLOTS, answers: Path | None = None, model: str = "",
            model_ts: Path | None = None) -> dict[str, Any]:
    """The old way and the new way on the same copy → {id, title, slots, old, new, oldShape, newShape?}."""
    sp = sp or load_splitter()
    old = dry(plan, repo, sp, answers, model, model_ts)
    new = dry_design(plan, repo, sp, slots, answers, model, model_ts)
    return {"id": plan["id"], "title": plan["title"], "slots": slots, "old": old, "new": new, "oldShape": shape(old, slots),
            **({"newShape": shape(new, slots)} if new["by"] == "fable" else {})}


def _who(s: dict[str, Any]) -> str:
    by = {"hand": "by hand", "splitter": "the splitter picked", "words": "the word lists pick: the splitter did not answer for it"}.get(s.get("modelBy") or "words", "")
    return f"{MODEL_NAMES.get(s.get('model') or '', 'not picked')} ({by}{': ' + s['modelWhy'] if s.get('modelWhy') and s.get('modelBy') != 'words' else ''})"


def _rounds(rounds: list[list[int]]) -> str:
    return " → ".join("[" + ", ".join(map(str, r)) + "]" for r in rounds) or "none"


def _models(m: dict[str, int]) -> str:
    return ", ".join(f"{n} {k}" for k, n in sorted(m.items())) or "none"


def side_words(c: dict[str, Any]) -> str:
    """A comparison in plain lines."""
    o, a = c["old"], c["oldShape"]
    return "\n".join([f"{c['title']} ({c['id']}), {c['slots']} step slots",
                      f"  old way (the plan's steps kept): {a['steps']} steps in {a['rounds']} rounds {_rounds(o['rounds'])}; {a['atOnce']} start at once; "
                      f"most slots used at the same time: {a['peak']}; models: {_models(a['models'])}", *design_words(c["new"], c["slots"])])


def design_words(new: dict[str, Any], slots: int) -> list[str]:
    """The new way in plain lines."""
    if new["by"] != "fable":
        return [f"  new way: NO DESIGN. {new.get('loud') or new.get('why')}"]
    b = shape(new, slots)
    out: list[str] = []
    out.append(f"  new way (Fable's own build steps): {b['steps']} steps in {b['rounds']} rounds {_rounds(new['rounds'])}; {b['atOnce']} start at once; most slots used at the same time: {b['peak']}; "
               f"models: {_models(b['models'])}; {b['minutes']['work']} min of work, about {b['minutes']['wall']} min on the clock" + (f"; asked {new['asks']} times" if new["asks"] > 1 else ""))
    for s in new["steps"]:
        out.append(f"    build step {s['n']} (round {s['round']}, {s['minutes']} min, {_who(s)}): {s['title'][:100]}")
        out.append(f"        does the plan's step {', '.join(map(str, s['covers']))}; {len(s['files'])} files; "
                   + (f"waits for step {', '.join(map(str, s['after']))}: {s['why']}" if s["after"] else "waits for no step's work"))
    out.append("    every planning step is covered" if not new["uncovered"] else f"    NOT COVERED: the plan's step {', '.join(map(str, new['uncovered']))}")
    for p in new["planning"]:
        out.append(f"      plan step {p['n']} ({p['title'][:70]}) → build step {', '.join(map(str, new['covers'][str(p['n'])])) or 'NONE'}")
    return out


def _cell(t: Any) -> str:
    return str(t).replace("|", "/").replace("\n", " ")


def side_md(c: dict[str, Any]) -> str:
    """A comparison as tables for a report."""
    o, new, a = c["old"], c["new"], c["oldShape"]
    out = [f"### {_cell(c['title'])} ({c['id']})", "", f"For {c['slots']} step slots.", "",
           "| | Steps | Start at once | Most slots used at the same time | Rounds | Models |", "| --- | --- | --- | --- | --- | --- |",
           f"| Old way (the plan's steps kept as they are) | {a['steps']} | {a['atOnce']} | {a['peak']} | {a['rounds']}: {_rounds(o['rounds'])} | {_models(a['models'])} |"]
    if new["by"] != "fable":
        return "\n".join([*out, f"| New way | no design | | | | |", "", f"**The design fell back.** {_cell(new.get('loud') or new.get('why'))}"])
    b = c["newShape"]
    out += [f"| New way (Fable's own build steps) | {b['steps']} | {b['atOnce']} | {b['peak']} | {b['rounds']}: {_rounds(new['rounds'])} | {_models(b['models'])} |", "",
            f"New way: {b['minutes']['work']} minutes of work, about {b['minutes']['wall']} minutes on the clock when every round's steps run side by side"
            + (f". Fable was asked {new['asks']} times (the first answer was refused: {_cell('; '.join(new['refused'][0][:3]))})." if new["asks"] > 1 and new["refused"] else "."), "",
            "Old way, step by step:", "", "| Step | Round | Files | Model and why | Why it waits |", "| --- | --- | --- | --- | --- |"]
    for s in o["steps"]:
        out.append(f"| {s['n']}. {_cell(s['title'][:80])} | {s['round']} | {len(s['files'])} | {_cell(_who(s))} | {_cell(s['wait'] or ('Starts at once' if s['round'] == 1 else ''))} |")
    out += ["", "New way, step by step:", "", "| Build step | Round | Minutes | Files | Model and why | Does the plan's step | Waits for |", "| --- | --- | --- | --- | --- | --- | --- |"]
    for s in new["steps"]:
        out.append(f"| {s['n']}. {_cell(s['title'][:80])} | {s['round']} | {s['minutes']} | {len(s['files'])} | {_cell(_who(s))} | {', '.join(map(str, s['covers']))} | "
                   + (_cell(f"step {', '.join(map(str, s['after']))}: {s['why']}") if s["after"] else _cell(s["wait"] or "nothing") if s["round"] > 1 else "nothing") + " |")
    out += ["", "Every planning step and the build steps that do its work" + (" (all covered):" if not new["uncovered"] else f" (**NOT COVERED: {new['uncovered']}**):"), "",
            "| The plan's step | Build steps |", "| --- | --- |"]
    for p in new["planning"]:
        out.append(f"| {p['n']}. {_cell(p['title'][:90])} | {', '.join(map(str, new['covers'][str(p['n'])])) or '**none**'} |")
    return "\n".join(out)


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
    ap.add_argument("--design", action="store_true", help="the new way: Fable's own build steps from the whole plan")
    ap.add_argument("--compare", action="store_true", help="the old way and the new way, side by side")
    ap.add_argument("--slots", type=int, default=DEFAULT_SLOTS, help="the step slots a design is cut for (default 6)")
    ap.add_argument("--md", action="store_true", help="with --compare: tables for a report")
    ap.add_argument("--ask-timeout", type=int, default=0, help="seconds one model call may take (default: the splitter's own)")
    a = ap.parse_args(argv)
    lists = json.loads(Path(a.lists).read_text()) if a.lists else None
    sp = load_splitter(Path(a.splitter).resolve())
    if a.ask_timeout > 0:   # to measure how long a real answer takes: the pipeline itself keeps the splitter's own limit
        sp.ASK_TIMEOUT_S = sp.DESIGN_TIMEOUT_S = a.ask_timeout
    how = compare if a.compare else dry_design if a.design else None
    rest = (Path(a.answers) if a.answers else None, a.model, Path(a.studio).resolve() if a.studio else None)
    got = []
    for p in a.plans:
        copy = the_copy(json.loads(Path(p).read_text()), lists, a.as_written)
        got.append(how(copy, Path(a.repo).resolve(), sp, a.slots, *rest) if how else dry(copy, Path(a.repo).resolve(), sp, *rest))
    if a.json:
        print(json.dumps(got, indent=1))
    elif a.compare:
        print("\n\n".join((side_md if a.md else side_words)(c) for c in got))
    elif a.design:
        print("\n\n".join("\n".join([f"{d['title']} ({d['id']}), {a.slots} step slots", *design_words(d, a.slots)]) for d in got))
    else:
        print("\n\n".join(words(d) for d in got))
    return 0 if all((c.get("new") or c).get("uncovered", []) == [] for c in got) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
