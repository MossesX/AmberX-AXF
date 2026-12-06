"""The rules list and the step pre-flight on the console (rules-first, Dec 5 2026).

Brett: "It should go without saying that you want to know the rules before you do the build." Every build reads one
rules list before any code is written (check-rules@1, generated from the axf-check@1 header of every CI check), and
every step runs a pre-flight (preflight@1) before it may finish: the checks CI would run over the files it touched and
the generators whose output it must commit. These routes are that list and those records, without the UI:

  GET  /check-rules                      every check: id, the exact command CI runs, the paths it applies to, its rules
                                         and the generators whose output a change must commit. ?paths=a,b (or repeated
                                         ?paths=) cuts it to what a change to those paths must pass (selectFor)
  GET  /preflight/{build}/{step}         a step's recorded pre-flight, with its status for the step's HEAD:
                                         green, red, stale (green for an older commit) or none
  GET  /preflight/{build}                the same for every step of the build
  POST /preflight/{build}/{step}/run     start `preflight.mjs run` in the step's worktree (202). Refused (409) unless the
                                         step is building and its worktree is there, or while one already runs for it

Nothing is re-implemented here: every answer is the CLIs' own (`node framework/cli/check-rules.mjs list|for --json`,
`node framework/cli/preflight.mjs status|run --json`), so REST, MCP (the check-rules / preflight-* plugin commands),
`axf` and the CLI say the same thing. A CLI that cannot run or answers no JSON is a 502 or 504 with its words.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

ROOT = Path(__file__).resolve().parents[5]
CHECK_RULES_CLI = ROOT / "framework" / "cli" / "check-rules.mjs"
PREFLIGHT_CLI = ROOT / "framework" / "cli" / "preflight.mjs"
FRAME = "preflight@1"
RUNNING = "building"  # the one step status in which a session works in the worktree (pipeline-2@1 STEP_FLOW)
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$")
PATH_RE = re.compile(r"^[^\x00-\x1f]{1,400}$")
MAX_PATHS = 200
READ_TIMEOUT_S = 60
PARALLEL = 4  # status reads at once for a whole build (the console's node spawn cap is 4 too)

_runs: dict[str, subprocess.Popen[Any]] = {}
_runs_lock = threading.Lock()


def _worktrees_root() -> Path:
    return Path(os.environ.get("AXF_PIPELINE_WORKTREES") or "/root/axf-builds")


def _log_dir() -> Path:
    return Path(os.environ.get("AXF_PREFLIGHT_LOG_DIR") or ROOT / ".axf-console" / "plugins" / "build-orchestrator" / "preflight")


def cli_json(cmd: list[str], timeout: float = READ_TIMEOUT_S, cwd: Path | None = None) -> tuple[int, Any]:
    """Run a node CLI that prints one JSON document on stdout (pretty or one line) → (exit code, the document).
    A non-zero exit that still printed JSON is an answer (a red status exits 1); no JSON is a 502, a timeout a 504."""
    name = Path(cmd[1]).name
    try:
        p = subprocess.run(cmd, cwd=cwd or ROOT, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise HTTPException(504, f"{name} took longer than {timeout:g} s (the host is busy); try again") from None
    except OSError as e:
        raise HTTPException(502, f"{name} could not start: {str(e)[:300]}") from None
    out = (p.stdout or "").strip()
    doc: Any = None
    if out:
        try:
            doc = json.loads(out)
        except json.JSONDecodeError:
            try:
                doc = json.loads(out.splitlines()[-1])
            except json.JSONDecodeError:
                doc = None
    if doc is None:
        raise HTTPException(502, f"{name}: {((p.stderr or '') + (p.stdout or '')).strip()[-500:] or 'no output'}")
    return p.returncode, doc


def _id(value: str, what: str) -> str:
    if not ID_RE.match(value or ""):
        raise HTTPException(400, f"not a {what} id: {value[:80]!r}")
    return value


def split_paths(values: list[str]) -> list[str]:
    """?paths=a,b and ?paths=a&paths=b → each path once, in order. A path that looks like an option is refused."""
    out: list[str] = []
    for v in values:
        for p in str(v).split(","):
            p = p.strip()
            if not p or p in out:
                continue
            if p.startswith("-") or not PATH_RE.match(p):
                raise HTTPException(400, f"not a repo path: {p[:80]!r}")
            out.append(p)
    if len(out) > MAX_PATHS:
        raise HTTPException(400, f"at most {MAX_PATHS} paths in one ask")
    return out


def _build_row(build: str) -> dict[str, Any]:
    from . import paging

    try:
        b = paging.store_build(build)
    except Exception as e:  # noqa: BLE001 - the data layer down is a 503 with its words
        raise HTTPException(503, f"the builds store could not be read: {str(e)[:300]}") from None
    if not isinstance(b, dict):
        raise HTTPException(404, f"no build {build}")
    return b


def _step_of(b: dict[str, Any], step: str) -> dict[str, Any]:
    for s in b.get("steps") or []:
        if isinstance(s, dict) and (s.get("id") == step or s.get("uid") == step):
            return s
    raise HTTPException(404, f"no step {step} in build {b.get('id')}")


def worktree_of(b: dict[str, Any], s: dict[str, Any]) -> Path | None:
    """The step's worktree when it is there: the one the dispatcher recorded, else <worktrees>/<build>--<step>."""
    for cand in (s.get("worktree"), str(_worktrees_root() / f"{b.get('id')}--{s.get('id')}")):
        if isinstance(cand, str) and cand and Path(cand).is_dir():
            return Path(cand)
    return None


def _status(b: dict[str, Any], s: dict[str, Any]) -> dict[str, Any]:
    """One step's pre-flight: preflight.mjs status, read for the step's own HEAD when its worktree is here. Without the
    worktree the record is given as recorded (status = its state, or none) and `worktree: false` says HEAD was not read."""
    build, step = str(b.get("id")), str(s.get("id"))
    wt = worktree_of(b, s)
    cmd = ["node", str(PREFLIGHT_CLI), "status", "--build", build, "--step", step]
    if wt:
        cmd += ["--root", str(wt)]
    _, doc = cli_json([*cmd, "--json"])
    if not isinstance(doc, dict):
        raise HTTPException(502, "preflight.mjs status answered no object")
    out = {"$axf": FRAME, "build": build, "step": step, "stepStatus": s.get("status"), "worktree": bool(wt), **{k: v for k, v in doc.items() if k != "$axf"}}
    out["build"], out["step"] = build, step
    if not wt:
        rec = doc.get("preflight")
        out["status"] = rec.get("state") if isinstance(rec, dict) and rec.get("state") in ("green", "red") else "none"
        out["head"] = None
    return out


def _running(key: str) -> bool:
    p = _runs.get(key)
    return p is not None and p.poll() is None


def start_run(b: dict[str, Any], s: dict[str, Any]) -> dict[str, Any]:
    build, step = str(b.get("id")), str(s.get("id"))
    if s.get("status") != RUNNING:
        raise HTTPException(409, f"{build} {step} is {s.get('status') or 'not started'}, not running: a pre-flight is run for a step that is building")
    wt = worktree_of(b, s)
    if not wt:
        raise HTTPException(409, f"the worktree of {build} {step} is not on this host ({s.get('worktree') or 'none recorded'})")
    key = f"{build}--{step}"
    with _runs_lock:
        if _running(key):
            raise HTTPException(409, f"a pre-flight of {build} {step} is already running (pid {_runs[key].pid})")
        logs = _log_dir()
        logs.mkdir(parents=True, exist_ok=True)
        log = logs / f"{key}.log"
        cmd = ["node", str(PREFLIGHT_CLI), "run", "--build", build, "--step", step, "--root", str(wt), "--json"]
        try:
            with open(log, "w", encoding="utf-8") as fh:
                p = subprocess.Popen(cmd, cwd=wt, stdin=subprocess.DEVNULL, stdout=fh, stderr=subprocess.STDOUT, start_new_session=True)
        except OSError as e:
            raise HTTPException(502, f"preflight.mjs could not start: {str(e)[:300]}") from None
        _runs[key] = p
    return {"ok": True, "$axf": FRAME, "build": build, "step": step, "started": True, "pid": p.pid, "worktree": str(wt), "log": str(log),
            "command": f"node framework/cli/preflight.mjs run --build {build} --step {step}"}


def router_for(actor: Callable[[Request], str] | None = None) -> APIRouter:
    r = APIRouter()

    @r.get("/check-rules")
    def check_rules(request: Request) -> Any:
        """The rules list CI enforces (check-rules@1); ?paths= cuts it to what a change to those paths must pass."""
        paths = split_paths(request.query_params.getlist("paths"))
        if paths:
            _, doc = cli_json(["node", str(CHECK_RULES_CLI), "for", *paths, "--json"])
        else:
            _, doc = cli_json(["node", str(CHECK_RULES_CLI), "list", "--json"])
        if not isinstance(doc, dict):
            raise HTTPException(502, "check-rules.mjs answered no object")
        return {"ok": True, "paths": paths, **doc}

    @r.get("/preflight/{build}/{step}")
    def preflight_step(build: str, step: str) -> dict[str, Any]:
        """A step's recorded pre-flight (preflight@1) and its status for the step's HEAD."""
        b = _build_row(_id(build, "build"))
        return {"ok": True, **_status(b, _step_of(b, _id(step, "step")))}

    @r.get("/preflight/{build}")
    def preflight_build(build: str) -> dict[str, Any]:
        """Every step's pre-flight in one answer, in step order, with counts by status."""
        b = _build_row(_id(build, "build"))
        steps = [s for s in (b.get("steps") or []) if isinstance(s, dict) and s.get("id")]

        def one(s: dict[str, Any]) -> dict[str, Any]:
            if not s.get("preflight") and not worktree_of(b, s):  # nothing recorded and no HEAD to read: no CLI spawn
                return {"$axf": FRAME, "build": b.get("id"), "step": s.get("id"), "stepStatus": s.get("status"), "worktree": False, "status": "none", "head": None, "preflight": None}
            return _status(b, s)

        with ThreadPoolExecutor(max_workers=PARALLEL) as ex:
            items = list(ex.map(one, steps))
        counts: dict[str, int] = {}
        for it in items:
            counts[it["status"]] = counts.get(it["status"], 0) + 1
        return {"ok": True, "$axf": FRAME, "build": b.get("id"), "steps": items, "counts": counts}

    @r.post("/preflight/{build}/{step}/run")
    def preflight_run(build: str, step: str) -> JSONResponse:
        """Start a step's pre-flight in its worktree; the result is recorded on the step when it ends."""
        b = _build_row(_id(build, "build"))
        return JSONResponse(start_run(b, _step_of(b, _id(step, "step"))), status_code=202)

    return r
