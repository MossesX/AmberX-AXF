"""Build Studio as the pipeline reaches it: only through the new console's shell (PIPELINE.md, build-pipeline@1).

Two parts:

`Door` runs one registered command of the shell (`POST /api/shell/run` `{command, args}`) and answers what the shell
answered. The console sits behind axHub's sign-in wall and trusts only the hub's signed headers, so from the VPS host
the call is made inside the console's own container (`docker exec -i devconsole node -e …`): the wall secret is read
there, from the container's environment, signs one request to 127.0.0.1 and never leaves the container, the image or
this process. `AXF_PIPELINE_DOOR=http://127.0.0.1:<port>` (loopback only) asks a console on this machine directly
instead (the tests' console, a scratch one). Nothing else is ever asked: not the old console, not a database.

`ShellStudio` is Build Studio's side of the contract, with the same methods the pieces call (next, running, control,
report, parallel_groups, step_slots, step_waits, kills, fixes), plus what the contract adds for the new console:

- `hello(state, note)`  says the pipeline is there (`build-studio.pipeline.hello`), on every pass
- the **driver's epoch**: every answer of Build Studio carries `driver {on, holder, epoch}`. The epoch this pass was
  first told is kept and sent with **every report**; an answer that carries another one (the driver was handed over
  in the middle of a pass) ends the pass (`DriverMoved`): nothing more is reported or started until the next pass has
  asked what is running again. With the driver off (`on` false: the old Build Studio drives) nothing is handed out,
  and `driving()` says so, so the pass does nothing at all.
- the **rules**: handed in with `next` and `running` as the contract asks (`rules`), read by drive.py through the
  rules store's one door. Build Studio then writes them into every step's brief.

A refused command raises `Refused` (its message is Build Studio's own words, which the pieces read: "every step slot
is taken…"); a console that does not answer raises `Unreachable` and the pass ends there, to be made again in two
minutes. Nothing is kept between passes.
"""
from __future__ import annotations

import json
import os
import subprocess
import urllib.error
import urllib.request
from typing import Any

BS = "build-studio"
CONTAINER = "devconsole"
DOMAIN = "devconsole.amberxai.com"
WHO = "pipeline"   # the name the calls are signed as (a hub admin's session, made inside the container)
# The largest call the door sends, in bytes of the JSON body. The console takes up to 1 MB (1024 * 1024 bytes) on
# /api/shell/run; this stays a little under it. It must hold the largest design the splitter may make (report
# `design`: 40 build steps of up to 12,000 characters each, with the plan's words carried into them, about 500 KB),
# sent whole in one call. A call over it is refused with this number in its words, never cut.
BODY_MAX = 1000 * 1024

# Run inside the console's container: one signed request to its own port. The secret never leaves the container.
SIGNED_CALL = r"""
const { createHmac } = require("node:crypto"); const http = require("node:http");
const secret = (process.env.AMBERX_WALL_SECRET || "").trim(); const host = process.argv[1]; const who = process.argv[2]; const port = process.env.PORT || 7310;
let body = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (d) => { body += d; });
process.stdin.on("end", () => {
  const ts = Math.floor(Date.now() / 1000);
  const sig = "v1." + ts + "." + createHmac("sha256", secret).update(["v1", ts, who, "admin", "*", host.toLowerCase()].join("|")).digest("hex");
  const say = (status, text) => { process.stdout.write(JSON.stringify({ status, body: text })); };
  const r = http.request({ host: "127.0.0.1", port, path: "/api/shell/run", method: "POST", headers: { host, "content-type": "application/json", "content-length": Buffer.byteLength(body),
    "x-auth-via": "session", "x-auth-user": who, "x-auth-role": "admin", "x-auth-perms": "*", "x-auth-sig": sig } },
    (res) => { let out = ""; res.setEncoding("utf8"); res.on("data", (d) => { out += d; }); res.on("end", () => say(res.statusCode, out)); });
  r.on("error", (e) => say(0, String(e && e.message || e)));
  r.end(body);
});
"""


class Refused(Exception):
    """The shell or the command said no: `code` is the shell's (invalid, failed, not_available, …), `detail` its words."""

    def __init__(self, code: str, detail: str):
        super().__init__(f"{code}: {detail}")
        self.code, self.detail = code, detail


class Unreachable(BaseException):
    """The console did not answer (not running, being deployed, no docker here): the pass is made again later.
    Not an Exception on purpose: the pieces answer a refused report with `except Exception` and carry on, and a
    console that is gone must end the pass, not be read as one more refusal."""


class DriverMoved(BaseException):
    """The driver was handed over since this pass began: nothing more may be moved by it. Ends the pass (see Unreachable)."""


class Door:
    """One way to run a command of the new console's shell. `how` says which (for the status line), never a secret."""

    def __init__(self, env: dict[str, str] | None = None):
        e = os.environ if env is None else env
        self.url = (e.get("AXF_PIPELINE_DOOR") or "").strip().rstrip("/")
        self.container = e.get("AXF_DEVCONSOLE_CONTAINER") or CONTAINER
        self.domain = e.get("AXF_DEVCONSOLE_DOMAIN") or DOMAIN
        if self.url and not self.url.startswith(("http://127.0.0.1:", "http://localhost:", "http://[::1]:")):
            raise ValueError("AXF_PIPELINE_DOOR is a console on this machine (http://127.0.0.1:<port>); the live one is asked inside its container")
        self.how = self.url or f"the {self.container} container"

    def _ask(self, payload: str, timeout: int) -> tuple[int, str]:
        if self.url:
            req = urllib.request.Request(f"{self.url}/api/shell/run", method="POST", data=payload.encode(), headers={"Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    return r.status, r.read().decode(errors="replace")
            except urllib.error.HTTPError as e:
                return e.code, e.read().decode(errors="replace")
            except OSError as e:
                raise Unreachable(f"the console at {self.url} did not answer ({type(e).__name__})") from None
        try:
            out = subprocess.run(["docker", "exec", "-i", self.container, "node", "-e", SIGNED_CALL, self.domain, WHO],
                                 input=payload, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout + 10)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise Unreachable(f"the {self.container} container could not be asked ({type(e).__name__})") from None
        if out.returncode != 0:
            raise Unreachable(f"the {self.container} container did not take the call ({(out.stderr or '').strip()[:160] or 'exit ' + str(out.returncode)})")
        try:
            got = json.loads(out.stdout or "null")
            return int(got["status"]), str(got["body"])
        except (ValueError, KeyError, TypeError):
            raise Unreachable(f"the {self.container} container answered something that is not an answer") from None

    def run(self, command: str, args: dict[str, Any] | None = None, timeout: int = 40) -> dict[str, Any]:
        """Run one command. Returns the shell's answer (a dict with ok true). Raises Refused or Unreachable."""
        # ensure_ascii=False: a character outside ASCII (…, –, é) goes as its own UTF-8 bytes, not a 6-byte \uXXXX
        payload = json.dumps({"command": command, "args": args or {}}, ensure_ascii=False)
        size = len(payload.encode())
        if size > BODY_MAX:
            raise Refused("invalid", f"{command}: the call is {size:,} bytes, over the door's limit of {BODY_MAX:,} bytes "
                                     f"({BODY_MAX // 1024} KB); nothing was sent")
        status, text = self._ask(payload, timeout)
        if status == 0 or status >= 502:
            raise Unreachable(f"the console did not answer {command} ({text[:120] or status})")
        try:
            got = json.loads(text or "null")
        except ValueError:
            got = None
        if not isinstance(got, dict):
            if status in (401, 403):
                raise Unreachable(f"the console did not let the pipeline in ({status}): its sign-in wall is not set up for {self.how}")
            raise Unreachable(f"the console answered {status} for {command}, and not with an answer")
        if got.get("ok") is False:
            raise Refused(str(got.get("code") or "failed"), str(got.get("message") or got.get("code") or "refused")[:400])
        return got


def slim(rules: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """The rules as they are handed to Build Studio: what a brief needs (id, title, text, who it applies to)."""
    out = []
    for r in rules or []:
        if isinstance(r, dict) and r.get("title"):
            out.append({"id": str(r.get("id") or ""), "title": str(r["title"]), "text": str(r.get("text") or ""), "appliesTo": list(r.get("appliesTo") or [])})
    return out


class ShellStudio:
    """Build Studio through the shell: the methods the pipeline's pieces call, the hello, the epoch and the rules."""

    contract = "build-pipeline@1"

    keeps_clashes = True   # this Build Studio keeps a report's `clash` and a step's `beyond` (PIPELINE.md §8)

    def __init__(self, door: Door, rules: list[dict[str, Any]] | None = None, adapter: str = "pipeline", label: str = "Pipeline"):
        self.door, self.adapter, self.label = door, adapter, label
        self.rules = slim(rules)
        self.epoch: int | None = None   # the driver's epoch this pass was first told
        self.driver: dict[str, Any] = {}
        self.reports = 0

    # -- the driver ---------------------------------------------------------------------------------------------------

    def _seen(self, got: dict[str, Any]) -> dict[str, Any]:
        d = got.get("driver")
        if isinstance(d, dict):
            self.driver = d
            e = d.get("epoch")
            if isinstance(e, int):
                if self.epoch is None:
                    self.epoch = e
                elif e != self.epoch:
                    raise DriverMoved(f"the driver was handed over during this pass (it began at {self.epoch}, now {e}): nothing more is moved until the next pass")
        return got

    def _run(self, command: str, args: dict[str, Any] | None = None) -> dict[str, Any]:
        return self._seen(self.door.run(f"{BS}.{command}", args))

    def driving(self) -> bool:
        """Whether this Build Studio drives the builds (the lock of PIPELINE.md, section 6). Off = the old one does."""
        if not self.driver:
            self._run("pipeline.status")
        return bool(self.driver.get("on"))

    def status(self) -> dict[str, Any]:
        return self._run("pipeline.status")

    def hello(self, state: str, note: str = "") -> dict[str, Any]:
        """Say the pipeline is there. Refused while the old Build Studio drives (Refused: nothing is handed out then)."""
        return self._run("pipeline.hello", {"adapter": self.adapter, "label": self.label, "state": state, "note": note[:400]})

    # -- what the pieces call (build-studio@1 as Pipeline v1 knew it) ------------------------------------------------------

    def _rules(self, args: dict[str, Any]) -> dict[str, Any]:
        """The call with the rules handed in; without them when they would not fit (the brief then gets them at launch)."""
        if self.rules and len(json.dumps({**args, "rules": self.rules}, ensure_ascii=False).encode()) < BODY_MAX - 2048:
            return {**args, "rules": self.rules}
        return args

    def next(self, limit: int = 1, lane: str = "live") -> list[dict[str, Any]]:
        return list(self._run("pipeline.next", self._rules({"limit": int(limit), "lane": lane})).get("builds") or [])

    def queued(self, lane: str = "live") -> list[dict[str, Any]]:
        """Every queued build of the lane with its steps (their real files are worked out before one is taken)."""
        return list(self._run("pipeline.next", {"limit": 1, "lane": lane, "queued": True}).get("queued") or [])

    def running(self, lane: str = "live") -> list[dict[str, Any]]:
        return list(self._run("pipeline.running", self._rules({"lane": lane})).get("builds") or [])

    def control(self, lane: str = "live") -> dict[str, Any]:
        return dict(self._run("pipeline.next", {"limit": 1, "lane": lane}).get("control") or {})

    def parallel_groups(self, item_id: str) -> list[list[str]]:
        return list(self._run("pipeline.groups", {"id": item_id}).get("groups") or [])

    def step_slots(self, item_id: str = "") -> dict[str, Any]:
        return dict(self._run("pipeline.slots", {"id": item_id} if item_id else {}).get("slots") or {})

    def step_waits(self, item_id: str, steps: list[str] | None = None) -> list[dict[str, Any]]:
        return list(self._run("pipeline.waits", {"id": item_id, **({"steps": steps} if steps is not None else {})}).get("waits") or [])

    def kills(self) -> list[dict[str, Any]]:
        return list(self._run("pipeline.kills").get("kills") or [])

    def fixes(self, item_id: str) -> str:
        return str(self._run("pipeline.fixes", {"id": item_id}).get("brief") or "")

    def report(self, report: dict[str, Any], by: str = "pipeline") -> dict[str, Any]:
        """One report, with the driver's epoch on it. Build Studio refuses one whose epoch is not the driver's now."""
        if self.epoch is None:
            self.driving()
        if self.epoch is None:
            raise Refused("invalid", "Build Studio did not say who drives: no report is sent without the driver's epoch")
        got = self._run("pipeline.report", {"report": {**report, "epoch": self.epoch}, "by": by})
        self.reports += 1
        return {"ok": True, "item": got.get("build") or {}}
