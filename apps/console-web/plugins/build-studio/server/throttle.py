"""The Throttle panel's server side (build-throttle@1): the load governor for build slots, seen and set from Build Studio.

Two halves, one panel:

- **Slots** (Build Studio's own, model.set_slots): how many regular slots and how many emergency slots the pipeline
  hands out (kept on the store's `control`, they gate `pipeline/next` and the report that starts a build).
- **Load** (the host service `build-throttle`, deploy/build-throttle.mjs): the CPU cap and memory cap of the parent
  cgroup every build runs in, the emergency lane's share, on / off. Kept as that host service's settings and written to
  the slices live by its `apply` action (systemctl set-property; running builds are never restarted). The live view is
  its `status` action (cgroupfs readings per lane and slot).

Raising anything (more slots, a higher CPU or memory cap, the throttle off) is Brett's own click: `owner(request)` is his
signed-in console session, never the console token that sessions, MCP and voice hold. Lowering is anyone's.
The host is reached through capability `axf.host-services@1`; when it can't be reached the panel says so and the slots
still work.
"""
from __future__ import annotations

from typing import Any

import plugin_services

SERVICE = "build-throttle"
HOST = "axf.host-services@1"
KEYS = ("enabled", "cpuPct", "memoryPct", "emergencyShare")
# The defaults and limits, the same as deploy/host-services/services/build-throttle.json (test.py keeps them equal).
DECLARED: dict[str, dict[str, Any]] = {
    "enabled": {"type": "boolean", "default": True, "title": "Throttle on"},
    "cpuPct": {"type": "integer", "default": 75, "min": 10, "max": 100, "title": "CPU cap (% of the whole box)"},
    "memoryPct": {"type": "integer", "default": 70, "min": 10, "max": 95, "title": "Memory cap (% of RAM, slows instead of killing)"},
    "emergencyShare": {"type": "integer", "default": 80, "min": 50, "max": 95, "title": "Emergency share (% of the slots' power while one runs)"},
}


class Denied(Exception):
    """Raising a limit from a command (403), or a value out of range (400 when `invalid`)."""

    def __init__(self, message: str, code: str = "denied"):
        super().__init__(message)
        self.code = code


def owner(request: Any) -> bool:
    """Brett's own signed-in browser session: never the console token, which sessions, MCP and voice hold."""
    ctl = plugin_services.get("control@1")
    if ctl is not None and hasattr(ctl, "owner"):
        try:
            return ctl.owner(request) is not None
        except Exception:  # noqa: BLE001
            pass
    user = getattr(getattr(request, "state", None), "axf_user", None)
    return bool(user is not None and getattr(user, "via", "") == "session" and getattr(user, "admin", False))


def _host() -> Any:
    return plugin_services.get(HOST)


def _err(e: Exception) -> str:
    code = getattr(e, "code", "") or type(e).__name__
    return f"{code}: {str(e)[:240]}"


def settings() -> dict[str, Any]:
    """{reachable, settings, declared, error}: the host service's saved settings (defaults when the host is out of reach)."""
    h = _host()
    if h is None:
        return {"reachable": False, "settings": {k: d["default"] for k, d in DECLARED.items()}, "declared": DECLARED, "error": "the host services client is off"}
    try:
        r = h.settings(SERVICE) or {}
        s = {k: r.get("settings", {}).get(k, DECLARED[k]["default"]) for k in KEYS}
        return {"reachable": True, "settings": s, "declared": {**DECLARED, **{k: v for k, v in (r.get("declared") or {}).items() if k in KEYS}}, "error": ""}
    except Exception as e:  # noqa: BLE001 — shown on the panel, never raised into it
        return {"reachable": False, "settings": {k: d["default"] for k, d in DECLARED.items()}, "declared": DECLARED, "error": _err(e)}


def live(sample_ms: int = 800) -> dict[str, Any]:
    """The live view (host action `status`): each lane and slot with CPU / memory use, share and throttling."""
    h = _host()
    if h is None:
        return {"ok": False, "error": "the host services client is off"}
    try:
        r = h.action(SERVICE, "status", {"sampleMs": max(200, min(3000, int(sample_ms)))}, by="build-studio", timeout=15.0) or {}
        res = r.get("result") if isinstance(r, dict) else None
        return {"ok": True, **res} if isinstance(res, dict) else {"ok": False, "error": "the host answered without a live view"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": _err(e)}


def check(current: dict[str, Any], values: dict[str, Any], is_owner: bool) -> dict[str, Any]:
    """The values to save, validated; raising a limit without Brett's own click is Denied."""
    out: dict[str, Any] = {}
    for k, v in values.items():
        if k not in KEYS:
            raise Denied(f"no throttle setting {k!r} (one of {', '.join(KEYS)})", "invalid")
        d = DECLARED[k]
        if d["type"] == "boolean":
            if not isinstance(v, bool):
                raise Denied(f"{d['title']} is true or false, not {v!r}", "invalid")
        elif isinstance(v, bool) or not isinstance(v, int) or not d["min"] <= v <= d["max"]:
            raise Denied(f"{d['title']} is a whole number from {d['min']} to {d['max']}, not {v!r}", "invalid")
        cur = current.get(k, d["default"])
        raising = (k == "enabled" and v is False and cur is not False) or (k in ("cpuPct", "memoryPct") and v > cur)
        if raising and not is_owner:
            what = "turning the throttle off" if k == "enabled" else f"raising the {d['title'].split(' (')[0]} ({cur} → {v})"
            raise Denied(f"{what} is Brett's own click in the console; a command can only tighten it")
        out[k] = v
    if not out:
        raise Denied(f"send at least one of {', '.join(KEYS)}", "invalid")
    return out


def set_load(values: dict[str, Any], is_owner: bool, by: str) -> dict[str, Any]:
    """Save the load settings on the host and apply them live. {ok, settings, applied}."""
    h = _host()
    if h is None:
        raise Denied("the host can't be reached (host services client off): the load limits can't change now", "unavailable")
    cur = settings()
    if not cur["reachable"]:
        raise Denied(f"the host can't be reached ({cur['error']}): the load limits can't change now", "unavailable")
    vals = check(cur["settings"], values, is_owner)
    reason = {"title": "Build throttle: " + ", ".join(f"{k} {v}" for k, v in vals.items()), "description": "Build Studio → Throttle: the build slots' load limits, applied live."}
    try:
        h.set_settings(SERVICE, vals, by=by, reason=reason)
        r = h.action(SERVICE, "apply", {}, by=by, reason=reason, timeout=60.0) or {}
    except Exception as e:  # noqa: BLE001
        raise Denied(f"the host refused it: {_err(e)}", "unavailable") from None
    res = r.get("result") if isinstance(r, dict) else None
    applied = bool(isinstance(res, dict) and res.get("ok"))
    return {"ok": True, "settings": {**cur["settings"], **vals}, "applied": applied,
            "applyNote": "" if applied else str((res or {}).get("output") or (res or {}).get("answer", {}).get("why") or "saved; the limits apply at the next launch")[:300]}
