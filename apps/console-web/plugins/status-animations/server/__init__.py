"""Status animations, server part. Mounted at /api/plugins/status-animations/ (console token, 404 while the plugin is off).

Owns the animation of every pipeline build status and step status (status-animations@1, contract in ../defaults.json).
Brett's changes are kept as differences from the shipped defaults in the plugin's data folder (data-store@1), so a later
default reaches every status he never touched. Every write here is also a plugin command (REST, MCP), a console action
(voice, console-control@1) and a menu item in the settings tab.

  GET  /state                          every status with its animation (effective values, own values, what it inherits),
                                       the global defaults, the option list, the libraries and any duplicate
  GET  /status/{id}                    one status
  POST /set      {status, patch}       change options of one status (a pick that makes it look like another is refused)
  POST /global   {patch}               change the global defaults statuses inherit (and the on / preview switches)
  POST /on       {status?, on?}        turn one status's animation (or every one, no status) on, off or flip it
  POST /reset    {status?}             one status back to its default; no status = every status and the globals
  POST /swap     {a, b}                swap two statuses' animations
  POST /apply    {from, section, to}   copy one section (motion, look, still, where, all) of a status to others
  POST /preset   {status, preset}      a status takes a preset from the library
  POST /statuses {statuses: [...]}     statuses a pipeline knows that the defaults don't list: each gets its own animation

Other plugins read it through the capability `status-animations@1` (plugin_services) or the web client (web/client.ts).
"""
from __future__ import annotations

import json
import os
import re
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException

import data_store
import plugin_services

router = APIRouter()
FOLDER = Path(__file__).resolve().parents[1].name
CONTRACT: dict[str, Any] = json.loads((Path(__file__).resolve().parents[1] / "defaults.json").read_text(encoding="utf-8"))
OPTIONS: dict[str, dict] = {o["id"]: o for o in CONTRACT["options"]}
INHERIT = [o["id"] for o in CONTRACT["options"] if o.get("inherit")]
OWN = [o["id"] for o in CONTRACT["options"] if not o.get("inherit")]
SIGNATURE: list[str] = CONTRACT["signature"]
SECTIONS = {s["id"]: [o["id"] for o in CONTRACT["options"] if o["section"] == s["id"]] for s in CONTRACT["sections"]}
LISTS: dict[str, list[str]] = {
    "effects": [e["id"] for e in CONTRACT["effects"]],
    "tones": [t["id"] for t in CONTRACT["tones"]],
    "easings": [e["id"] for e in CONTRACT["easings"]],
    "directions": [d["id"] for d in CONTRACT["directions"]],
    "glowTones": ["same"] + [t["id"] for t in CONTRACT["tones"]],
}
PRESETS: dict[str, dict] = {p["id"]: p for p in CONTRACT["presets"]}
GLOBAL_KEYS = ["on", "preview", *INHERIT]
STATUS_ID = re.compile(r"^[a-z][a-z0-9-]{0,19}:[a-z0-9][a-z0-9-]{0,39}$")
_LOCK = threading.RLock()


class Refused(Exception):
    def __init__(self, message: str, http: int = 400, **extra: Any):
        super().__init__(message)
        self.http = http
        self.extra = extra


# ── storage ───────────────────────────────────────────────────────────────────────────────────────────────────────────

def data_dir() -> Path:
    base = os.environ.get("AXF_PLUGINS_DATA_DIR")
    if base:
        return Path(base) / FOLDER
    try:
        import console_context as cx

        root = Path(cx.ROOT)
    except Exception:  # noqa: BLE001 - outside the console (tests, tools): the checkout this file is in
        root = Path(__file__).resolve().parents[5]
    return root / ".axf-console" / "plugins" / FOLDER


def _file() -> Path:
    return data_dir() / "config.json"


def load() -> dict:
    j = data_store.read_json(_file(), {})
    j = j if isinstance(j, dict) else {}
    return {
        "global": j.get("global") if isinstance(j.get("global"), dict) else {},
        "statuses": j.get("statuses") if isinstance(j.get("statuses"), dict) else {},
        "extra": j.get("extra") if isinstance(j.get("extra"), dict) else {},
    }


def save(saved: dict) -> None:
    data_store.write_json(_file(), {"$axf": "status-animations-saved@1", **saved})


# ── values ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def clean(key: str, value: Any) -> Any:
    """One option value, checked against the contract; Refused says what is wrong in plain words."""
    o = OPTIONS.get(key)
    if key in ("on", "preview"):
        o = {"id": key, "kind": "bool", "label": key}
    if not o:
        raise Refused(f"no option {key!r}; options are {', '.join(['on', *OPTIONS])}")
    kind = o["kind"]
    if kind == "bool":
        if isinstance(value, bool):
            return value
        if isinstance(value, str) and value.lower() in ("on", "true", "yes", "1", "off", "false", "no", "0"):
            return value.lower() in ("on", "true", "yes", "1")
        raise Refused(f"{o['label']} is on or off")
    if kind == "enum":
        ids = LISTS[o["list"]]
        if isinstance(value, str) and value in ids:
            return value
        raise Refused(f"{o['label']} is one of {', '.join(ids)}")
    try:
        n = float(value)
    except (TypeError, ValueError):
        raise Refused(f"{o['label']} is a number from {o['min']} to {o['max']}") from None
    if not (o["min"] <= n <= o["max"]):
        raise Refused(f"{o['label']} is a number from {o['min']} to {o['max']}")
    return int(round(n)) if float(o.get("step", 1)).is_integer() else n


def _generated(sid: str, taken: set[str], tone: str = "") -> dict:
    """A status the defaults don't list: the first effect / tone pair no other status uses (contract.generate)."""
    g = CONTRACT["generate"]
    tones = ([tone] if tone in LISTS["tones"] else []) + [t for t in g["tones"] if t != tone]
    still = {"tint": 0, "edge": False, "bold": False, "italic": False, "dim": 0}
    for t in tones:
        for e in g["effects"]:
            cand = {"on": True, "effect": e, "tone": t, **still}
            if _sig({**CONTRACT["global"], **cand}) not in taken:
                return cand
    return {"on": True, "effect": "none", "tone": "text", **still, "tint": min(100, 5 * (len(taken) % 20))}


def catalogue(saved: dict | None = None) -> dict[str, dict]:
    """Every status in order: the contract's, then the ones a pipeline declared (POST statuses, or the build-studio@1
    capability's `contract()` when it offers one), each with its default animation."""
    saved = saved if saved is not None else load()
    out: dict[str, dict] = {k: dict(v) for k, v in CONTRACT["statuses"].items()}
    declared: list[dict] = []
    svc = plugin_services.get("build-studio@1")
    if svc is not None and callable(getattr(svc, "contract", None)):
        try:
            c = svc.contract() or {}
            declared += [{"id": f"build:{s['id']}", "label": s.get("label", s["id"]), "group": "build", "tone": s.get("tone", "")} for s in c.get("statuses", [])]
            declared += [{"id": f"step:{s}", "label": str(s).replace("-", " ").capitalize(), "group": "step"} for s in c.get("stepStatuses", [])]
        except Exception:  # noqa: BLE001 - the provider is optional; its defaults stay
            pass
    declared += [{"id": k, **v} for k, v in saved.get("extra", {}).items() if isinstance(v, dict)]
    taken = {_sig({**CONTRACT["global"], **v}) for v in out.values()}
    for d in declared:
        sid = d.get("id", "")
        if sid in out or not STATUS_ID.match(sid) or len(out) >= CONTRACT["limits"]["statuses"]:
            continue
        group = d.get("group") if d.get("group") in ("build", "step") else sid.split(":")[0]
        v = {"label": str(d.get("label") or sid.split(":")[1])[:40], "group": group, "from": "new status", **_generated(sid, taken, str(d.get("tone") or ""))}
        taken.add(_sig({**CONTRACT["global"], **v}))
        out[sid] = v
    return out


def _sig(values: dict) -> str:
    return "|".join(f"{k}={values.get(k)}" for k in SIGNATURE)


def effective(sid: str, saved: dict, cat: dict[str, dict]) -> dict:
    g = {**CONTRACT["global"], **{k: v for k, v in saved["global"].items() if k in GLOBAL_KEYS}}
    d = cat[sid]
    mine = saved["statuses"].get(sid, {}) if isinstance(saved["statuses"].get(sid), dict) else {}
    vals: dict[str, Any] = {"on": mine.get("on", d.get("on", True))}
    for k in OWN:
        vals[k] = mine.get(k, d.get(k))
    for k in INHERIT:
        vals[k] = mine[k] if k in mine else d[k] if k in d else g[k]
    return vals


def view(sid: str, saved: dict, cat: dict[str, dict]) -> dict:
    d = cat[sid]
    mine = saved["statuses"].get(sid, {}) if isinstance(saved["statuses"].get(sid), dict) else {}
    return {"id": sid, "label": d["label"], "group": d["group"], "from": d.get("from", ""), "values": effective(sid, saved, cat),
            "changed": sorted(mine.keys()), "inherits": [k for k in INHERIT if k not in mine and k not in d]}


def state() -> dict:
    with _LOCK:
        saved = load()
        cat = catalogue(saved)
        rows = [view(s, saved, cat) for s in cat]
        seen: dict[str, str] = {}
        dups = []
        for r in rows:
            s = _sig(r["values"])
            if s in seen:
                dups.append([seen[s], r["id"]])
            seen.setdefault(s, r["id"])
        g = {**CONTRACT["global"], **{k: v for k, v in saved["global"].items() if k in GLOBAL_KEYS}}
        return {"ok": True, "global": g, "statuses": rows, "duplicates": dups, "options": CONTRACT["options"], "sections": CONTRACT["sections"],
                "effects": CONTRACT["effects"], "tones": CONTRACT["tones"], "easings": CONTRACT["easings"], "directions": CONTRACT["directions"],
                "surfaces": CONTRACT["surfaces"], "presets": CONTRACT["presets"], "groups": CONTRACT["groups"], "signature": SIGNATURE}


# ── changes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

def _need(sid: Any, cat: dict[str, dict]) -> str:
    if not isinstance(sid, str) or sid not in cat:
        raise Refused(f"no status {sid!r}; statuses are {', '.join(cat)}", 404)
    return sid


def _normalise(sid: str, saved: dict, cat: dict[str, dict]) -> None:
    """Keep only what differs from the status's default (inherited keys stay when set: they override the globals)."""
    d = cat[sid]
    mine = saved["statuses"].get(sid) or {}
    keep = {k: v for k, v in mine.items() if not (k in d and d[k] == v)}
    if keep:
        saved["statuses"][sid] = keep
    else:
        saved["statuses"].pop(sid, None)


def _check_unique(saved: dict, cat: dict[str, dict], only: list[str] | None = None) -> None:
    sigs = {s: _sig(effective(s, saved, cat)) for s in cat}
    for s in only or list(cat):
        same = next((o for o in cat if o != s and sigs[o] == sigs[s]), None)
        if same:
            raise Refused(f"{cat[s]['label']} ({s}) would look exactly like {cat[same]['label']} ({same}); every status keeps its own animation. "
                          f"Change its animation, colour or still look too, or swap the two.", 409, code="duplicate", status=s, same=same)


def set_status(sid: str, patch: dict) -> dict:
    with _LOCK:
        saved = load()
        cat = catalogue(saved)
        sid = _need(sid, cat)
        if not isinstance(patch, dict) or not patch:
            raise Refused("patch is {option: value, …}")
        mine = dict(saved["statuses"].get(sid) or {})
        for k, v in patch.items():
            if v is None and k in INHERIT:
                mine.pop(k, None)  # back to inheriting the global default
                continue
            mine[k] = clean(k, v)
        saved["statuses"][sid] = mine
        _normalise(sid, saved, cat)
        _check_unique(saved, cat, [sid])
        save(saved)
        return {"ok": True, "status": view(sid, saved, cat)}


def set_global(patch: dict) -> dict:
    with _LOCK:
        saved = load()
        if not isinstance(patch, dict) or not patch:
            raise Refused("patch is {option: value, …}")
        for k, v in patch.items():
            if k not in GLOBAL_KEYS:
                raise Refused(f"{k!r} is not a global default; they are {', '.join(GLOBAL_KEYS)}")
            saved["global"][k] = clean(k, v)
        saved["global"] = {k: v for k, v in saved["global"].items() if CONTRACT["global"].get(k) != v}
        _check_unique(saved, catalogue(saved))
        save(saved)
        return state()


def set_on(sid: str | None, on: bool | None) -> dict:
    with _LOCK:
        saved = load()
        if not sid:
            cur = {**CONTRACT["global"], **saved["global"]}["on"]
            saved["global"]["on"] = (not cur) if on is None else bool(on)
            saved["global"] = {k: v for k, v in saved["global"].items() if CONTRACT["global"].get(k) != v}
            save(saved)
            return state()
    cur = state_of(sid)["values"]["on"]
    return set_status(sid, {"on": (not cur) if on is None else bool(on)})


def state_of(sid: str) -> dict:
    saved = load()
    cat = catalogue(saved)
    return view(_need(sid, cat), saved, cat)


def reset(sid: str | None) -> dict:
    with _LOCK:
        saved = load()
        if not sid:
            save({"global": {}, "statuses": {}, "extra": saved["extra"]})
            return state()
        cat = catalogue(saved)
        sid = _need(sid, cat)
        saved["statuses"].pop(sid, None)
        _check_unique(saved, cat, [sid])
        save(saved)
        return {"ok": True, "status": view(sid, saved, cat)}


def _own_full(sid: str, saved: dict, cat: dict[str, dict]) -> dict:
    """Everything that makes a status's animation its own: its own values plus any inherited key it overrides."""
    d = cat[sid]
    mine = saved["statuses"].get(sid) or {}
    vals = effective(sid, saved, cat)
    return {k: vals[k] for k in ["on", *OWN, *INHERIT] if k in ("on", *OWN) or k in mine or k in d}


def swap(a: str, b: str) -> dict:
    with _LOCK:
        saved = load()
        cat = catalogue(saved)
        a, b = _need(a, cat), _need(b, cat)
        if a == b:
            raise Refused("pick two different statuses to swap")
        va, vb = _own_full(a, saved, cat), _own_full(b, saved, cat)
        inherit_a = {k: v for k, v in effective(a, saved, cat).items() if k in INHERIT}
        inherit_b = {k: v for k, v in effective(b, saved, cat).items() if k in INHERIT}
        saved["statuses"][a] = {**inherit_b, **vb}
        saved["statuses"][b] = {**inherit_a, **va}
        for s in (a, b):
            _normalise(s, saved, cat)
        save(saved)
        return {"ok": True, "statuses": [view(a, saved, cat), view(b, saved, cat)]}


def apply(src: str, section: str, to: list[str] | str) -> dict:
    """Copy a section's values to other statuses. Targets it would make look like another status are skipped and named."""
    with _LOCK:
        saved = load()
        cat = catalogue(saved)
        src = _need(src, cat)
        keys = ["on", *OWN, *INHERIT] if section == "all" else SECTIONS.get(section)
        if not keys:
            raise Refused(f"section is one of all, {', '.join(SECTIONS)}")
        targets = [s for s in cat if s != src] if to in ("all", ["all"]) else [_need(s, cat) for s in (to if isinstance(to, list) else str(to).split(","))]
        vals = effective(src, saved, cat)
        done, refused = [], []
        for t in targets:
            if t == src:
                continue
            before = json.loads(json.dumps(saved["statuses"].get(t) or {}))
            saved["statuses"][t] = {**before, **{k: vals[k] for k in keys}}
            _normalise(t, saved, cat)
            try:
                _check_unique(saved, cat, [t])
                done.append(t)
            except Refused as e:
                if before:
                    saved["statuses"][t] = before
                else:
                    saved["statuses"].pop(t, None)
                refused.append({"status": t, "why": str(e), "same": e.extra.get("same")})
        save(saved)
        return {"ok": True, "applied": done, "refused": refused}


def take_preset(sid: str, preset: str) -> dict:
    p = PRESETS.get(preset)
    if not p:
        raise Refused(f"no preset {preset!r}; presets are {', '.join(PRESETS)}", 404)
    still = {"tint": 0, "edge": False, "bold": False, "italic": False, "dim": 0}
    return set_status(sid, {**still, **p["values"]})


def declare(statuses: list) -> dict:
    with _LOCK:
        saved = load()
        n = 0
        for d in statuses if isinstance(statuses, list) else []:
            sid = d.get("id") if isinstance(d, dict) else None
            if not isinstance(sid, str) or not STATUS_ID.match(sid) or sid in CONTRACT["statuses"] or sid in saved["extra"]:
                continue
            saved["extra"][sid] = {"label": str(d.get("label") or sid.split(":")[1])[:40], "group": d.get("group") if d.get("group") in ("build", "step") else sid.split(":")[0], "tone": str(d.get("tone") or "")[:20]}
            n += 1
        if n:
            save(saved)
        return {**state(), "added": n}


# ── routes ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _run(fn, *a):
    try:
        return fn(*a)
    except Refused as e:
        raise HTTPException(e.http, {"ok": False, "error": str(e), **e.extra}) from None


@router.get("/state")
def get_state() -> dict[str, Any]:
    """Every status with its animation (effective values, own values, what it inherits), the global defaults, the
    option list, the libraries (effects, colours, easings, directions, surfaces, presets) and any duplicate."""
    return state()


@router.get("/status/{id}")
def get_status(id: str) -> dict[str, Any]:
    """One status's animation (id like build:building or step:running)."""
    return {"ok": True, "status": _run(state_of, id)}


@router.post("/set")
def post_set(body: dict = Body(...)) -> dict[str, Any]:
    """Change options of one status: {status, patch: {effect?, speed?, easing?, delay?, repeat?, direction?, tone?,
    intensity?, glow?, glowTone?, tint?, edge?, bold?, italic?, dim?, badge?, dialog?, grid?, on?}}; null on an inherited
    option goes back to the global default. A pick that makes it look exactly like another status is refused (409)."""
    return _run(set_status, body.get("status"), body.get("patch"))


@router.post("/global")
def post_global(body: dict = Body(...)) -> dict[str, Any]:
    """Change the global defaults: {patch: {on?, preview?, speed?, easing?, delay?, repeat?, direction?, intensity?,
    glow?, glowTone?, badge?, dialog?, grid?}}. Statuses that don't set an option of their own follow these."""
    return _run(set_global, body.get("patch"))


@router.post("/on")
def post_on(body: dict = Body(default={})) -> dict[str, Any]:
    """Turn a status's animation on or off: {status?, on?} (no `on` flips it; no status = every animation at once)."""
    on = body.get("on")
    return _run(set_on, body.get("status") or None, None if on is None else clean("on", on))


@router.post("/reset")
def post_reset(body: dict = Body(default={})) -> dict[str, Any]:
    """Reset one status to its default animation: {status}; no status resets every status and the global defaults."""
    return _run(reset, body.get("status") or None)


@router.post("/swap")
def post_swap(body: dict = Body(...)) -> dict[str, Any]:
    """Swap two statuses' animations: {a, b}."""
    return _run(swap, body.get("a"), body.get("b"))


@router.post("/apply")
def post_apply(body: dict = Body(...)) -> dict[str, Any]:
    """Copy one section of a status to others: {from, section: motion | look | still | where | all, to: [ids] | all}.
    A target it would make look exactly like another status is skipped and named in `refused`."""
    return _run(apply, body.get("from"), str(body.get("section") or ""), body.get("to") or [])


@router.post("/preset")
def post_preset(body: dict = Body(...)) -> dict[str, Any]:
    """A status takes a preset from the library: {status, preset}. Refused (409) when another status already looks like it."""
    return _run(take_preset, body.get("status"), str(body.get("preset") or ""))


@router.post("/statuses")
def post_statuses(body: dict = Body(...)) -> dict[str, Any]:
    """Statuses a pipeline knows that the defaults don't: {statuses: [{id: 'build:<id>' | 'step:<id>', label?, group?,
    tone?}]}. Each new one gets its own animation, different from every other."""
    return _run(declare, body.get("statuses"))


class StatusAnimations:
    """status-animations@1: what another plugin reads without naming this folder."""

    contract = "status-animations@1"

    def state(self) -> dict:
        return state()

    def animation(self, status: str) -> dict | None:
        try:
            return state_of(status)
        except Refused:
            return None

    def declare(self, statuses: list) -> dict:
        return declare(statuses)


plugin_services.provide("status-animations@1", StatusAnimations(), FOLDER)
