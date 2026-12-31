"""The door takes the largest design the splitter may make (Dec 30 2026): one report, sent whole.

    python3 apps/devconsole/plugins/pipeline/host/test_door_limit.py

The real `Door` and `ShellStudio` (host/door.py) against a stand-in console on 127.0.0.1 (`AXF_PIPELINE_DOOR`) that
answers with exactly the body it was sent. No docker, no Build Studio, no model. Fails when:
- a split report with `design` holding 40 build steps of 12,000 characters each (the splitter's DESIGN_MAX_STEPS and
  DESIGN_TEXT_MAX) is refused, or reaches the console with any step's text changed or cut
- the same design written in non-ASCII text (…, é, –) does not fit
- a call over the door's limit is sent, or its refusal does not name the real limit (worked out from BODY_MAX)
- BODY_MAX is not 1000 * 1024, or is not under the console's 1 MB limit on /api/shell/run
- `_rules` no longer hands the rules in with a call that fits, or no longer leaves them out of one that would not
"""
from __future__ import annotations

import importlib.util
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("pipeline_host_door", HERE / "door.py")
door = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(door)

passed = fails = 0


def check(ok: bool, what: str, got=None) -> None:
    global passed, fails
    if ok:
        passed += 1
        print(f"ok   {what}")
    else:
        fails += 1
        print(f"FAIL {what}" + (f": {str(got)[:600]}" if got is not None else ""))


CONSOLE_MAX = 1024 * 1024   # the console's limit on /api/shell/run (apps/devconsole/server, set by another step)
seen: dict = {"bodies": [], "bytes": []}


class Console(BaseHTTPRequestHandler):
    """Takes up to the console's own limit, like the real one, and answers with what it was sent."""

    def do_POST(self):  # noqa: N802
        n = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(n)
        if n > CONSOLE_MAX:
            out = json.dumps({"ok": False, "code": "invalid", "message": "the body is over 1 MB"}).encode()
            self.send_response(413)
        else:
            seen["bytes"].append(n)
            got = json.loads(raw.decode("utf-8"))
            seen["bodies"].append(got)
            out = json.dumps({"ok": True, "echo": got, "driver": {"on": True, "epoch": 7}}, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):  # quiet
        pass


srv = ThreadingHTTPServer(("127.0.0.1", 0), Console)
threading.Thread(target=srv.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{srv.server_address[1]}"

try:
    # the number every step of this build agrees on, and under the console's own limit
    check(door.BODY_MAX == 1000 * 1024, "BODY_MAX is 1000 * 1024 bytes", door.BODY_MAX)
    check(door.BODY_MAX < CONSOLE_MAX, "BODY_MAX is a little under the console's 1 MB limit", [door.BODY_MAX, CONSOLE_MAX])

    d = door.Door({"AXF_PIPELINE_DOOR": url})
    s = door.ShellStudio(d, rules=[{"id": "r1", "title": "Rule one", "text": "Keep it.", "appliesTo": ["*"]}])

    def design(fill: str) -> list[dict]:
        steps = []
        for i in range(40):
            head = f"Step {i + 1}: "
            text = (head + fill * 12000)[:12000]
            steps.append({"id": f"b{i + 1}", "title": f"Build step {i + 1}", "text": text,
                          "files": [f"apps/devconsole/plugins/x/f{i}_{k}.ts" for k in range(8)], "after": [f"b{i}"] if i else [],
                          "why": "the plan's step " + str(i + 1), "minutes": 30, "covers": [f"p{i + 1}"], "modelPick": "opus"})
        return steps

    for label, fill in (("ASCII", "Make the list and sort it. "), ("non-ASCII", "Liste triée… é – ")):
        steps = design(fill)
        check(all(len(x["text"]) == 12000 for x in steps), f"{label}: the design is 40 steps of 12,000 characters each")
        seen["bodies"].clear()
        seen["bytes"].clear()
        s.epoch = None
        s.driver = {}
        try:
            # the report the splitter sends (split_next): through ShellStudio.report and the real door
            s.report({"id": "p-big", "status": "splitting", "design": {"slots": 6, "steps": steps}, "note": "40 build steps"})
            err = None
        except Exception as e:  # noqa: BLE001
            err = e
        check(err is None, f"{label}: the 40-step design goes through the door", err)
        rep = next((b for b in seen["bodies"] if b.get("command") == "build-studio.pipeline.report"), None)
        got_steps = (((rep or {}).get("args") or {}).get("report") or {}).get("design", {}).get("steps") or []
        check(len(got_steps) == 40, f"{label}: the console got all 40 steps", len(got_steps))
        check(got_steps == steps, f"{label}: every step reached the console whole, its text unchanged",
              [i for i, (a, b) in enumerate(zip(got_steps, steps)) if a != b][:5])
        check(seen["bytes"] and max(seen["bytes"]) <= door.BODY_MAX, f"{label}: the call was {max(seen['bytes'] or [0]):,} bytes, inside BODY_MAX")
        check(((rep or {}).get("args") or {}).get("report", {}).get("epoch") == 7, f"{label}: the report carries the driver's epoch")

    # a call over the limit: refused before it is sent, with the real limit in its words
    seen["bodies"].clear()
    big = "x" * (door.BODY_MAX + 1)
    try:
        d.run("build-studio.pipeline.report", {"report": {"id": "p-huge", "note": big}})
        err = None
    except door.Refused as e:
        err = e
    check(isinstance(err, door.Refused) and err.code == "invalid", "a call over the limit is refused (invalid)", err)
    words = str(getattr(err, "detail", ""))
    check(f"{door.BODY_MAX:,} bytes" in words and f"{door.BODY_MAX // 1024} KB" in words,
          "the refusal names the real limit, worked out from BODY_MAX", words)
    check("60 KB" not in words and "64 KB" not in words, "the refusal gives no old number", words)
    check(not seen["bodies"], "nothing of the refused call reached the console", len(seen["bodies"]))

    # just at the limit still goes (the unit is bytes of the JSON body)
    seen["bodies"].clear()
    shell = len(json.dumps({"command": "c", "args": {"t": ""}}).encode())
    d.run("c", {"t": "y" * (door.BODY_MAX - shell)})
    check(len(seen["bodies"]) == 1 and len(seen["bodies"][0]["args"]["t"]) == door.BODY_MAX - shell, "a call of exactly BODY_MAX bytes is sent whole")

    # _rules: handed in when they fit, left out when they would not
    small = s._rules({"limit": 1, "lane": "live"})
    check(small.get("rules") == s.rules and small["limit"] == 1, "_rules hands the rules in with a call that fits", small)
    near = {"pad": "z" * (door.BODY_MAX - 1500)}
    check("rules" not in s._rules(near), "_rules leaves the rules out of a call they would push over the limit")
    seen["bodies"].clear()
    s.next(1)
    nx = next((b for b in seen["bodies"] if b.get("command") == "build-studio.pipeline.next"), {})
    check((nx.get("args") or {}).get("rules") == s.rules, "next() still sends the rules through the door", nx)
    check("rules" not in door.ShellStudio(d)._rules({"a": 1}), "_rules with no rules adds none")
finally:
    srv.shutdown()

print(f"host/test_door_limit.py: {passed} passed, {fails} failed")
sys.exit(1 if fails else 0)
