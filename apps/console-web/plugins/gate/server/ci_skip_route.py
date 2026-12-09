"""Skip CI: Brett asks for one head of one build to land without CI (ci-skip@1, framework/spec/CI-SKIP.md).

Brett, Dec 7 2026 (Tighten Up Watchdog review, rule 17): no automatic CI skips. No rule skips by itself and nobody is
asked; a skip exists only when Brett asks for it, for one head, with his own signed-in click (the console's right-click
Skip CI, action id `gate.ci-skip`, personOnly).

One route, written in full here (the command scanner reads the decorator, so plugin-commands@1 plans the same URL the
server answers). The module that mounts the gate's routes includes `router` under /api/plugins/gate:

  POST ci-skip/<build> {head, pr?, why?}   personOnly: Brett's signed-in session only. The console token, sessions,
                                           agents, MCP, the CLI and voice are refused (403, personOnly: true). `head`
                                           is the full commit (40 hex) the request is for: one head, never "whatever
                                           the head is by then". Writes the skip record (ci-skip-record@1) of that
                                           build and head: verdict `skip`, signed with his name. Asking twice for the
                                           same head changes nothing.

The lander reads the record (deploy/lander/ci-skip.mjs `decisionOf`): a person's request for exactly the head it is
about to merge lands it without waiting for CI, and main is held until it is green again (main-hold@1). A new head needs
a new request. Nothing else in the pipeline writes such a record: not a rule, not the lander, not a session.

Refused, with nothing written: a caller that is not Brett's signed-in console (403), a build that is not in the builds
store (404), a build that is closed, a fix build, a head that already landed, or the gate switched off (409), a `head`
that is not a full commit (400).

  python3 apps/console-web/plugins/gate/server/ci_skip_route.py --test    the route against a temp data folder
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

router = APIRouter()
ROOT = Path(__file__).resolve().parents[5]
RECORD_FRAME = "ci-skip-record@1"
# The console action behind the right-click Skip CI. personOnly: a person's own tap, never a command or a remote caller.
ACTION = {"id": "gate.ci-skip", "label": "Skip CI", "personOnly": True, "route": "POST /ci-skip/{build}"}
BY_REQUEST = "by-request"  # framework/core/ci-skip.mjs BY_REQUEST: the rule of a skip that was asked for
REQUESTED_STATE = "ci-skip-requested"
BUILD_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
HEAD_RE = re.compile(r"^[0-9a-f]{40}$")
RESERVED = ("skips", "hold", "decide", "rules")  # the gate's other paths under ci-skip/: never a build
CLOSED = ("landed", "built", "complete", "completed", "archived", "deleted")
# framework/core/ci-skip.mjs NOT_A_PERSON: names that sign no skip
NOT_A_PERSON = ("rule", "lander", "auto", "system", "console-token", "token", "session", "agent", "claude", "cli", "mcp", "voice")
MAX_BODY = 16 * 1024
REFUSAL = ("Only Brett skips CI, with his own signed-in click in the console (right-click a build → Skip CI). "
           "Sessions, agents, MCP, the CLI and voice never skip CI, and no rule skips it by itself.")


def _str(v: Any, n: int = 300) -> str:
    return v[:n] if isinstance(v, str) else "" if v is None else str(v)[:n]


def _obj(v: Any) -> dict[str, Any]:
    return v if isinstance(v, dict) else {}


def _ds() -> Any:
    import data_store  # the console server's data layer (server/data_store.py)
    return data_store


_gate_mod: Any = None


def _gate() -> Any:
    """The gate's CI skip module beside this file (ci_skip.py): who is a person, where the records are kept."""
    global _gate_mod
    if _gate_mod is None:
        spec = importlib.util.spec_from_file_location("axf_gate_ci_skip_shared", Path(__file__).resolve().parent / "ci_skip.py")
        mod = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
        _gate_mod = mod
    return _gate_mod


def _gate_enabled() -> bool:
    """The `ciSkip` section's switch in the gate rule set (the lander reads the same file). Unreadable = on."""
    folder = Path(os.environ["AXF_GATE_DIR"]) if os.environ.get("AXF_GATE_DIR") else ROOT / ".axf-console" / "plugins" / "gate"
    try:
        doc = _ds().read_json(folder / "rules.json", None)
    except Exception:  # noqa: BLE001 — no rule set to read: the default is on
        return True
    return _obj(_obj(doc).get("ciSkip")).get("enabled") is not False


def _build_row(build: str) -> dict[str, Any] | None:
    return _ds().build_row(build)


# What the mounting module may hand in: its own `person` (one wall, one answer), the builds store, the gate's switch,
# and `after(record)` (the console's own follow-up, such as resolving an alert). Each has a default that stands alone.
_deps: dict[str, Callable[..., Any]] = {
    "person": lambda request: _gate().person(request),
    "skips_dir": lambda: _gate().skips_dir(),
    "build": _build_row,
    "enabled": _gate_enabled,
    "after": lambda record: None,
}


def configure(**deps: Callable[..., Any]) -> None:
    _deps.update({k: v for k, v in deps.items() if k in _deps and callable(v)})


# ---------------------------------------------------------------------- pure: the record of a request

def skip_id(build: str, head: str) -> str:
    """One record per build and head (deploy/lander/ci-skip.mjs skipId)."""
    return "-".join(x for x in ("ci-skip", re.sub(r"[^A-Za-z0-9._-]+", "-", build[:80]), head[:12]) if x)


def person_name(v: Any) -> str:
    name = _str(v, 80).strip()
    return name if name and name.lower() not in NOT_A_PERSON else ""


def pr_in_flight(row: dict[str, Any]) -> int:
    """The PR the build is landing through, from its steps (the lowest open one), or 0."""
    prs = sorted({int(s["pr"]) for s in row.get("steps") or [] if isinstance(s, dict) and s.get("status") == "in-pr" and str(s.get("pr") or "").isdigit() and int(s["pr"]) > 0})
    return prs[0] if prs else 0


def refusal(row: dict[str, Any] | None, old: dict[str, Any] | None, head: str, enabled: bool = True) -> tuple[str, str] | None:
    """Why this build and head cannot be asked for: (code, message), or None when it can."""
    if not row or row.get("deleted"):
        return ("not_found", "no such build in the builds store")
    if not enabled:
        return ("conflict", "The CI skip gate is switched off (Builds → VPS Configuration → CI skip): nothing lands without CI.")
    if row.get("status") in CLOSED:
        return ("conflict", f"This build is {row.get('status')}: there is nothing left to land.")
    if row.get("fixFor"):
        return ("conflict", "A fix build never skips CI: it lands on one green run.")
    if _obj(old).get("state") == "landed" and _str(_obj(old).get("headSha"), 64) == head:
        return ("conflict", "This head already landed without CI.")
    return None


def already_asked(old: dict[str, Any] | None, head: str) -> bool:
    """Is a person's request for exactly this head on the record already (and not taken back)?"""
    o = _obj(old)
    word = _str(_obj(o.get("decision")).get("decision") if isinstance(o.get("decision"), dict) else o.get("decision"), 40).lower()
    return _str(o.get("headSha"), 64) == head and o.get("verdict") == "skip" and bool(person_name(o.get("decidedBy"))) and word in ("", "approved")


def requested(old: dict[str, Any] | None, *, build: str, head: str, pr: int, by: str, at: str, why: str = "") -> dict[str, Any]:
    """The skip record of a person's request (framework/core/ci-skip.mjs skipRequest, plus what the console shows).
    What an older record of the same build and head carried stays, except the answer: this request is the answer."""
    reasons = [x for x in (why.strip()[:400], f"{by} asked for this head to land without CI.") if x]
    return {**_obj(old), "$axf": RECORD_FRAME, "id": skip_id(build, head), "build": build, "pr": pr or _obj(old).get("pr") or None,
            "rule": BY_REQUEST, "verdict": "skip", "decidedBy": by, "decidedAt": at, "at": at, "headSha": head,
            "mainSha": _str(_obj(old).get("mainSha"), 64), "reasons": reasons, "state": REQUESTED_STATE,
            "decision": {"decision": "approved", "by": by, "at": at},
            "request": {"action": ACTION["id"], "by": by, "at": at, "why": why.strip()[:400]}}


# ---------------------------------------------------------------------- the route

def _fail(code: str, message: str, status: int, **extra: Any) -> JSONResponse:
    return JSONResponse({"ok": False, "code": code, "message": message, **extra}, status_code=status)


@router.post("/ci-skip/{build}")
async def ci_skip_request(build: str, request: Request) -> JSONResponse:
    """personOnly. Brett asks for one head of one build to land without CI: {head (full sha), pr?, why?}."""
    who = person_name(_deps["person"](request))
    if not who:
        return _fail("forbidden", REFUSAL, 403, personOnly=True, requires="person", action=ACTION["id"])
    if build in RESERVED or not BUILD_RE.match(build):
        return _fail("not_found", "no such build", 404)
    raw = await request.body()
    try:
        body = json.loads(raw or b"{}") if len(raw) <= MAX_BODY else {}
    except ValueError:
        body = {}
    body = body if isinstance(body, dict) else {}
    given = {**body, **_obj(body.get("input"))}  # a page's body, or plugin-commands' { input, by, reason }
    head = _str(given.get("head") or given.get("headSha"), 64).strip().lower()
    if not HEAD_RE.match(head):
        return _fail("invalid", "head is the full commit (40 hex) the skip is for: one head, never a branch or a short sha", 400)
    pr_given = given.get("pr")
    if pr_given not in (None, "") and not (str(pr_given).isdigit() and int(pr_given) > 0):
        return _fail("invalid", "pr is the pull request's number", 400)
    reason = given.get("reason")
    why = _str(given.get("why") or (_obj(reason).get("description") or _obj(reason).get("title") if isinstance(reason, dict) else reason), 400)

    def apply() -> dict[str, Any]:
        ds, f = _ds(), Path(_deps["skips_dir"]()) / f"{skip_id(build, head)}.json"
        row = _deps["build"](build)
        old = ds.read_json(f, None)
        old = old if isinstance(old, dict) else None
        bad = refusal(row, old, head, bool(_deps["enabled"]()))
        if bad:
            return {"ok": False, "code": bad[0], "message": bad[1]}
        landing = pr_in_flight(row or {})
        pr = int(pr_given) if pr_given not in (None, "") else landing
        if landing and pr != landing:
            return {"ok": False, "code": "conflict", "message": f"This build is landing through PR #{landing}, not #{pr}."}
        if already_asked(old, head):
            return {"ok": True, "already": True, "skip": old, "by": person_name(_obj(old).get("decidedBy")), "head": head}
        at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        rec = requested(old, build=build, head=head, pr=pr, by=who, at=at, why=why)
        ds.write_json(f, rec)
        try:
            _deps["after"](rec)
        except Exception:  # noqa: BLE001 — the request is on the record; the follow-up is the console's own
            pass
        return {"ok": True, "already": False, "skip": rec, "by": who, "head": head}

    try:
        r = await run_in_threadpool(apply)
    except Exception as e:  # noqa: BLE001 — axf-data down in cutover
        return _fail("unavailable", f"the CI skip data could not be reached: {str(e)[:200]}", 503)
    return JSONResponse(r, status_code=200 if r.get("ok") else {"not_found": 404, "conflict": 409}.get(str(r.get("code")), 500))


# ---------------------------------------------------------------------- the route against a temp data folder

def _selftest() -> int:
    import tempfile

    tmp = Path(tempfile.mkdtemp(prefix="axf-gate-ci-skip-route-"))
    skips = tmp / "ci-skip" / "skips"
    skips.mkdir(parents=True)
    os.environ.update(AXF_CI_SKIP_DIR=str(skips), AXF_GATE_DIR=str(tmp / "gate"), AXF_STATE=str(tmp / "console" / "state.json"), AXF_BUILDS_STORE=str(tmp / "store.json"))
    os.environ.setdefault("AXF_DATA_DIR", "off")
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "server"))
    import wall  # the console's wall
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    callers = {"brett": wall.Caller("brett", "admin", frozenset({"*"}), "session"), "token": wall.TOKEN_CALLER,
               "user": wall.Caller("sam", "user", frozenset(), "session"), "admin-token": wall.Caller("brett", "admin", frozenset({"*"}), "token")}

    @app.middleware("http")
    async def who(request: Request, call_next: Any) -> Any:  # the console's wall, reduced to "who is this"
        c = callers.get(request.headers.get("x-test-caller", ""))
        if c is not None:
            request.state.axf_user = c
        return await call_next(request)

    builds = {"b-one": {"id": "b-one", "status": "running-ci", "steps": [{"id": "s1", "status": "in-pr", "pr": 945}]},
              "b-done": {"id": "b-done", "status": "landed", "steps": []},
              "b-fix": {"id": "b-fix", "status": "running-ci", "fixFor": {"build": "b-one", "attempt": 1}, "steps": []}}
    after: list[dict[str, Any]] = []
    on = [True]
    configure(build=lambda b: builds.get(b), enabled=lambda: on[0], after=after.append)
    app.include_router(router, prefix="/api/plugins/gate")
    c = TestClient(app)
    base, brett, head = "/api/plugins/gate/ci-skip", {"x-test-caller": "brett", "origin": "http://testserver"}, "a" * 40
    n = 0

    def ok(cond: bool, what: str) -> None:
        nonlocal n
        if not cond:
            print(f"✗ {what}")
            sys.exit(1)
        n += 1

    files = lambda: sorted(p.name for p in skips.iterdir())  # noqa: E731
    # who may ask: Brett's signed-in session on the console's own origin, nobody else
    for name, headers in (("no caller", {}), ("the console token", {"x-test-caller": "token"}), ("an admin token", {"x-test-caller": "admin-token", "origin": "http://testserver"}),
                          ("a signed-in user who is not an admin", {"x-test-caller": "user", "origin": "http://testserver"}),
                          ("Brett's session from another origin", {"x-test-caller": "brett", "origin": "http://elsewhere"}),
                          ("a call that names a session", {**brett, "x-axf-session": "s1"}), ("a call that names an agent", {**brett, "x-axf-agent": "a1"})):
        r = c.post(f"{base}/b-one", json={"head": head}, headers=headers)
        ok(r.status_code == 403 and r.json()["personOnly"] is True and r.json()["requires"] == "person" and r.json()["action"] == "gate.ci-skip", f"{name} is refused (403, personOnly)")
    ok(files() == [] and after == [], "a refused call writes nothing")
    # what may be asked for
    ok(c.post(f"{base}/b-one", json={}, headers=brett).status_code == 400, "no head: 400")
    ok(c.post(f"{base}/b-one", json={"head": "abc1234"}, headers=brett).status_code == 400, "a short sha is not one head: 400")
    ok(c.post(f"{base}/b-one", json={"head": head, "pr": "x"}, headers=brett).status_code == 400, "a bad pr: 400")
    ok(c.post(f"{base}/nope", json={"head": head}, headers=brett).status_code == 404, "an unknown build: 404")
    ok(c.post(f"{base}/decide", json={"head": head}, headers=brett).status_code == 404, "a reserved path is never a build")
    ok(c.post(f"{base}/b-done", json={"head": head}, headers=brett).status_code == 409, "a landed build: 409")
    ok(c.post(f"{base}/b-fix", json={"head": head}, headers=brett).status_code == 409, "a fix build never skips CI: 409")
    ok(c.post(f"{base}/b-one", json={"head": head, "pr": 7}, headers=brett).status_code == 409, "another PR than the one the build lands through: 409")
    on[0] = False
    ok(c.post(f"{base}/b-one", json={"head": head}, headers=brett).status_code == 409, "the gate switched off: 409")
    on[0] = True
    ok(files() == [] and c.get(f"{base}/b-one").status_code == 405, "nothing was written so far; the route is POST only")
    # the request
    r = c.post(f"{base}/b-one", json={"head": head.upper(), "why": "docs typo, CI is stuck"}, headers=brett)
    j = r.json()
    ok(r.status_code == 200 and j["ok"] and j["already"] is False and j["by"] == "brett" and j["head"] == head, "Brett's request is taken")
    rec = json.loads((skips / "ci-skip-b-one-aaaaaaaaaaaa.json").read_text())
    ok(files() == ["ci-skip-b-one-aaaaaaaaaaaa.json"] and rec == j["skip"], "one record, for this build and head")
    ok([rec["$axf"], rec["build"], rec["pr"], rec["rule"], rec["verdict"], rec["decidedBy"], rec["headSha"], rec["state"]] == [RECORD_FRAME, "b-one", 945, "by-request", "skip", "brett", head, REQUESTED_STATE],
       "the record: a skip for one head, signed by the person, the PR read from the build")
    ok(rec["decision"] == {"decision": "approved", "by": "brett", "at": rec["at"]} and rec["request"]["action"] == "gate.ci-skip" and rec["reasons"] == ["docs typo, CI is stuck", "brett asked for this head to land without CI."], "what was asked, by whom, why")
    ok(len(after) == 1 and after[0]["id"] == rec["id"], "the console's follow-up ran once")
    r = c.post(f"{base}/b-one", json={"input": {"head": head}}, headers=brett)
    ok(r.status_code == 200 and r.json()["already"] is True and json.loads((skips / "ci-skip-b-one-aaaaaaaaaaaa.json").read_text()) == rec and len(after) == 1, "asked twice for the same head: nothing changes")
    r = c.post(f"{base}/b-one", json={"head": "b" * 40, "pr": 945}, headers=brett)
    ok(r.status_code == 200 and len(files()) == 2, "another head is another request, with its own record")
    # a refusal on the record is answered by the new request; a landed head is closed for good
    # axf-data: not data (self-test fixture in a temp folder)
    (skips / "ci-skip-b-one-aaaaaaaaaaaa.json").write_text(json.dumps({**rec, "verdict": "no", "decision": {"decision": "declined", "by": "brett"}, "ci": "failure"}))
    r = c.post(f"{base}/b-one", json={"head": head}, headers=brett)
    again = json.loads((skips / "ci-skip-b-one-aaaaaaaaaaaa.json").read_text())
    ok(r.status_code == 200 and r.json()["already"] is False and again["verdict"] == "skip" and again["decision"]["decision"] == "approved" and again["ci"] == "failure", "asking again after a refusal is a new request; what the record carried stays")
    # axf-data: not data (self-test fixture in a temp folder)
    (skips / "ci-skip-b-one-aaaaaaaaaaaa.json").write_text(json.dumps({**rec, "state": "landed"}))
    ok(c.post(f"{base}/b-one", json={"head": head}, headers=brett).status_code == 409, "a head that already landed: 409")
    # pure pieces
    ok(skip_id("a build/x", head) == "ci-skip-a-build-x-aaaaaaaaaaaa" and person_name("Rule") == "" and person_name("console-token") == "" and person_name(" Brett ") == "Brett", "ids as the lander makes them; a rule or a token is nobody")
    ok(not already_asked({**rec, "decidedBy": "rule"}, head) and not already_asked(rec, "b" * 40) and already_asked(rec, head), "only a person's request for exactly this head is a request")
    print(f"ok ci_skip_route: {n} checks")
    return 0


if __name__ == "__main__":
    sys.exit(_selftest() if "--test" in sys.argv[1:] else 0)
