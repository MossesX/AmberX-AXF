#!/usr/bin/env python3
"""Self-test for the tool-reach health check ("axHub lists every console tool", server/tool_reach.py).

    python3 apps/console-web/plugins/systems-check/test_tool_reach.py      (pytest picks up test_tool_reach too)

No network: axHub is a fake describe_service that holds a tool list and can cut it at a cap, the way the hub cut the
console's list at 500 on Dec 5 2026. Checks the measurement (green when the counts match, the missing names when the
hub lists fewer, the sample tools, a paged answer, a count with no names), the health@1 item through a real Monitor
(the auto fix asks the hub to read the list again before the item turns red; red raises one phone alert per episode
and closes it when the hub lists everything again; a hub that can't be read is unknown, never red), the alert type
in notify.json, the saved state and GET tool-reach.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import types
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
NOW = 1_800_000_000.0
SAMPLES = ("plan_studio_2_build", "plan_studio_2_add", "gate_auto_lander_settings_set")


def _load() -> Any:
    """The plugin's server package under a private name, on a temp data folder (the same way test.py loads it)."""
    name = "axf_console_plugins.systems_check_tool_reach_test"
    if name in sys.modules:
        return sys.modules[name]
    os.environ["AXF_SYSTEMS_CHECK_DIR"] = tempfile.mkdtemp(prefix="axf-sc-reach-")
    os.environ["AXF_SYSCHECK_NO_SCHEDULE"] = "1"  # no background health runs during the test
    os.environ.pop("AXHUB_TOKEN", None)           # the real hub is never called from here
    server = str(HERE.parent.parent / "server")
    if server not in sys.path:
        sys.path.insert(0, server)
    import console_context as cx
    import credentials
    credentials.init(Path(tempfile.mkdtemp(prefix="axf-sc-reach-cred-")))
    plugins = {f.parent.name: {"folder": f.parent.name, "server": "loaded", "error": None}
               for f in (REPO / "apps/console-web/plugins").glob("*/plugin.json") if not f.parent.name.startswith("_")}
    cx.set_context(ROOT=REPO, GITHUB_REPO="MossesX/AmberX-AXF", PLUGINS=plugins, current_token=lambda: "t" * 32, persist_root=lambda: None,
                   log=lambda *a, **k: None, plugin_enabled=lambda f: f in plugins)
    sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
    spec = importlib.util.spec_from_file_location(name, HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
    mod = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
    sys.modules[name] = mod
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


class Hub:
    """A fake axHub describe_service for one service: it holds the first `cap` tools it was given (None = all of
    them), answers `page` of them per call with the true total, and looks tools up by exact name."""

    def __init__(self, tools: list[str], cap: int | None = None, page: int | None = None) -> None:
        self.tools, self.cap, self.page = list(tools), cap, page
        self.calls: list[dict[str, Any]] = []
        self.down = ""
        self.refresh_lifts_cap = False

    def held(self) -> list[str]:
        return self.tools if self.cap is None else self.tools[:self.cap]

    def __call__(self, arguments: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(dict(arguments))
        if self.down:
            raise self.error(self.down)
        if arguments.get("refresh") and self.refresh_lifts_cap:
            self.cap = None
        held = self.held()
        if "tools" in arguments:
            assert len(arguments["tools"]) <= 30, "describe_service takes at most 30 names per call"
            return {"service": arguments["service"], "total": len(held), "tools": [{"name": n} for n in arguments["tools"] if n in held]}
        shown = held if self.page is None else held[:self.page]
        return {"service": arguments["service"], "total": len(held), "tools": [{"name": n} for n in shown]}


def test_tool_reach() -> int:
    mod = _load()
    health = sys.modules[f"{mod.__name__}.health"]
    tr = sys.modules[f"{mod.__name__}.tool_reach"]
    Hub.error = tr.ReachError  # type: ignore[attr-defined]
    done = 0

    def check(cond: Any, msg: str) -> None:
        nonlocal done
        assert cond, f"FAIL: {msg}"
        done += 1
        print(f"  ✓ {msg}")

    # the console side: 620 tools, the three sample tools past position 500 (where the hub's list used to stop)
    served = [f"tool_{i:03d}" for i in range(617)] + list(SAMPLES)
    names = sorted(served)

    # ---- the measurement
    check(tr.SAMPLE_TOOLS == SAMPLES and tr.SERVICE == "axf-console", "the check watches axf-console and the three tools that fell off")
    m = tr.measure(names, Hub(served))
    check(m["ok"] and m["served"] == m["listed"] == 620 and m["missing"] == [] and m["missingCount"] == 0, "counts match: nothing missing")
    check(set(m["samples"].values()) == {"listed"} and m["checkedAt"].endswith("Z"), "every sample tool is listed; the measurement is stamped")
    j = tr.judge(m)
    check(j["status"] == "ok" and "all 620 tools" in j["summary"], "green: axHub lists all 620 tools the console serves")

    m = tr.measure(names, Hub(served, cap=500))
    check(not m["ok"] and m["listed"] == 500 and m["missingCount"] == 120 and len(m["missing"]) == 120, "the hub lists 500 of 620: 120 missing")
    check(set(SAMPLES) <= set(m["missing"]) and set(m["samples"].values()) == {"missing"}, "the missing tools are named, the samples among them")
    j = tr.judge({**m, "since": "2026-12-05T22:14:00Z"})
    check(j["status"] == "error" and j["missing"] == 120 and "120 console tools are missing from axHub since Dec 5 22:14 UTC" in j["summary"]
          and "serves 620" in j["summary"] and "lists 500" in j["summary"], "red says how many are missing, since when, and both counts")
    check(any(d.startswith("Not callable through axHub: plan_studio_2_build") for d in j["details"]) and any("more" in d for d in j["details"]),
          "the details name the sample tools that aren't callable and the first missing names")

    paged = Hub(served, page=100)  # a hub that answers 100 tools of 620 per call: the rest are looked up by name
    m = tr.measure(names, paged)
    check(m["ok"] and m["listed"] == 620 and m["missing"] == [] and len(paged.calls) > 1, "a paged answer is no cut: the other names are looked up")
    m = tr.measure(names, Hub(served, cap=500, page=100))
    check(not m["ok"] and len(m["missing"]) == 120, "a paged answer of a cut list still finds the 120")

    m = tr.measure(names, Hub(served + ["hub_only_1", "hub_only_2"]))
    check(m["ok"] and m["listed"] == 622 and "(axHub lists 622)" in tr.judge(m)["summary"], "the hub listing more than the console serves is green")
    m = tr.measure(names, lambda a: {"total": 500, "tools": []} if "tools" not in a else {"tools": [{"name": n} for n in a["tools"]]})
    check(not m["ok"] and m["missingCount"] == 120 and m["missing"] == [] and "didn't say which" in " ".join(tr.judge(m)["details"]),
          "a lower count with no names is still red")
    m = tr.measure(names, lambda a: {"listed": 500, "reported": 620, "total": 620, "toolsStale": True, "tools": [{"name": n} for n in names[:500]]})
    check(m["listed"] == 500 and m["reported"] == 620 and m["stale"] and "reported 620" in " ".join(tr.judge(m)["details"]),
          "listed / reported are read when the hub answers them")
    one = tr.measure(names, Hub([n for n in served if n != "plan_studio_2_add"] + ["x"]))
    check(not one["ok"] and one["missing"] == ["plan_studio_2_add"] and one["samples"]["plan_studio_2_add"] == "missing"
          and "1 console tool is missing" in tr.judge(one)["summary"], "equal counts hide nothing: one sample tool not callable is red")
    gone = tr.measure([n for n in names if n != "plan_studio_2_add"], Hub([n for n in served if n != "plan_studio_2_add"]))
    check(gone["ok"] and gone["samples"]["plan_studio_2_add"] == "not-served", "a sample tool the console no longer serves is not axHub's to list")
    check(tr.judge(None, "axHub timed out")["status"] == "unknown", "no measurement is unknown, with the reason")

    # ---- the health@1 item: green, then red with one alert, then green again
    hub = Hub(served)
    clock = [NOW]
    pushed: list[dict[str, Any]] = []
    resolved: list[str] = []
    reg = health.Registry()
    cid = tr.register(reg, "systems-check", probe=lambda: tr.run(lambda: names, hub), fix=lambda: tr.refresh(lambda: names, hub), when=lambda: True)
    spec = reg.checks()[cid]
    check(cid == "tool-reach" and spec["label"] == "axHub lists every console tool" and spec["service"] == "axhub" and "plugin_run" in spec["breaks"],
          "registered as tool-reach, with what it breaks")
    check(reg.autofix(cid)["label"] == "Ask axHub to read the console's tool list again" and reg.autofix(cid)["mode"] == "auto", "its auto fix runs by itself")
    sf = Path(os.environ["AXF_SYSTEMS_CHECK_DIR"]) / "health-tool-reach.json"
    mon = health.Monitor(reg, mod.SVC.core.item, lambda: sf, raise_alert=pushed.append, resolve=resolved.extend, clock=lambda: clock[0],
                         background=False, recheck=lambda c: mon.annotate(mon.run_ids([c])))

    def item() -> dict[str, Any]:
        clock[0] += 60
        mon.run(force=True)  # a red item's auto fix runs after this pass; the state below is the one after it
        return next(i for i in mon.annotate(mon.items()) if i["id"] == cid)

    it = item()
    check(it["status"] == "ok" and not pushed and "all 620 tools" in it["summary"], "counts match: the item is green, no alert")
    check(tr.load()["ok"] and tr.load()["served"] == 620 and "since" not in tr.load(), "the measurement is saved, with no since while green")

    hub.cap = 500  # the hub cuts the list
    hub.calls.clear()
    it = item()
    check(it["status"] == "error" and "120 console tools are missing from axHub" in it["summary"], "the hub lists fewer: the item is red")
    check(any(c.get("refresh") is True and c.get("service") == "axf-console" for c in hub.calls) and "Auto fix tried" in it["summary"],
          "the auto fix asked axHub to read the list again first")
    check(len(mon.history()) == 1 and "still leaves out 120 tools" in mon.history()[0]["message"], "the fix says the hub still cuts the list")
    check(len(pushed) == 1, "one alert")
    a = pushed[0]
    check(a["key"] == "system:tool-reach" and a["source"] == "system" and a["severity"] == "error" and a["title"] == "Broken: axHub lists every console tool",
          "the alert is system:tool-reach, an error from the systems check")
    check("120 console tools are missing" in a["body"] and "Breaks:" in a["body"] and "Since " in a["body"], "it says how many are missing, what breaks and since when")
    since = tr.load()["since"]
    check(since and tr.load()["missingCount"] == 120 and not tr.load()["ok"], "missing since when is saved")
    for _ in range(3):
        it = item()
    check(it["status"] == "error" and len(pushed) == 1 and len(mon.history()) == 1, "still red three runs later: no second alert, no second fix")
    check(tr.load()["since"] == since and f"since {tr._when(since)}" in it["summary"], "since stays the start of the episode")  # noqa: SLF001

    hub.cap = None  # the hub pages the whole list
    it = item()
    check(it["status"] == "ok" and resolved == ["system:tool-reach"] and len(pushed) == 1, "the hub lists them all again: green, the alert closes")
    check(tr.load()["ok"] and "since" not in tr.load(), "since is cleared")

    hub.cap = 500
    it = item()
    check(it["status"] == "error" and len(pushed) == 2 and len(mon.history()) == 2, "a new cut is a new episode: one more fix, one more alert")
    stamps = iter(f"2026-12-07T0{h}:00:00Z" for h in range(5))
    saved = [tr._remember(tr.measure(names, Hub(served, cap=cap), now=lambda: next(stamps))).get("since") for cap in (None, 500, 500, None, 500)]  # noqa: SLF001
    check(saved == [None, "2026-12-07T01:00:00Z", "2026-12-07T01:00:00Z", None, "2026-12-07T04:00:00Z"], "since: kept through an episode, gone when green, new on the next cut")

    hub.cap = None
    item()
    hub.cap, hub.refresh_lifts_cap = 500, True  # a stale hub list that a re-read repairs
    it = item()
    check(it["status"] == "ok" and len(pushed) == 2 and "now lists all 620 console tools" in mon.history()[-1]["message"],
          "a list the re-read repairs never turns red and never alerts")

    hub.down = "axHub didn't answer"
    it = item()
    check(it["status"] == "unknown" and "axHub didn't answer" in it["summary"] and len(pushed) == 2, "a hub that can't be read is unknown: no red, no alert")
    hub.down = ""
    check(tr.run(lambda: None, hub)["status"] == "unknown", "so is a console whose MCP server isn't up")

    # ---- the alert type the phone shows it under
    types_ = json.loads((HERE / "notify.json").read_text(encoding="utf-8"))["types"]
    t = next(x for x in types_ if x["id"] == "systems-check.tool-reach")
    check(t["match"] == {"source": "system", "keyPrefix": "system:tool-reach"} and t["push"] is True and a["key"].startswith(t["match"]["keyPrefix"]),
          "notify.json declares the alert the monitor raises (pushed to the phone)")

    # ---- the built-in registration and the route
    builtin = mod.REGISTRY.checks().get("tool-reach")
    check(builtin is not None and builtin["owner"] and not builtin["when"](), "the plugin registers the check; with no hub token it shows no item")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    app = FastAPI()
    app.include_router(mod.router, prefix="/p")
    c = TestClient(app)
    hub.cap, hub.refresh_lifts_cap = 500, False
    tr.check(lambda: names, hub)
    r = c.get("/p/tool-reach")
    body = r.json()
    check(r.status_code == 200 and {"served", "listed", "missing", "checkedAt"} <= set(body), "GET tool-reach answers {served, listed, missing, checkedAt}")
    check(body["served"] == 620 and body["listed"] == 500 and len(body["missing"]) == 120 and body["ok"] is False and "$axf" not in body,
          "with the last measurement: 620 served, 500 listed, the 120 names")
    r = c.get("/p/tool-reach?force=1").json()
    check(r["ok"] is None and "AXHUB_TOKEN" in r["error"] and r["listed"] == 500, "forced with no hub connection: what is known, with the error")
    return done


if __name__ == "__main__":
    print("systems-check tool-reach self-test")
    n = test_tool_reach()
    print(f"✓ tool-reach — {n} checks: green when the counts match, red and one alert when the hub lists fewer")
