"""The lander's settings as a console service (axf.lander-settings@1): read and set them without a browser.

One true source: the lander's own settings file on the VPS, through its one writer deploy/lander/settings.mjs
(lander-settings@1). The console-control inventory lists every lander setting as `setting:lander.<key>` on the lander
card of the Pipeline screen's Services view (control-settings.json in this plugin); console-control reads and sets them
through this service, so REST /api/console-control, the console_control_* MCP tools, `axf console set …` and voice all
reach the same writer. A value the lander refuses comes back as a refusal with its words; nothing is saved.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[5]
CLI = ROOT / "deploy" / "lander" / "settings.mjs"
SERVICE = "axf.lander-settings@1"
PREFIX = "lander."


def run(*args: str, timeout: int = 30) -> dict[str, Any]:
    """One settings.mjs command → its JSON answer ({ok: false, code, error} on a refusal or a failure)."""
    try:
        p = subprocess.run(["node", str(CLI), *args, "--json"], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "code": "unavailable", "error": f"the lander's settings could not be read: {str(e)[:200]}"}
    lines = p.stdout.strip().splitlines()
    try:
        out = json.loads(lines[-1]) if lines else None
    except json.JSONDecodeError:
        out = None
    if not isinstance(out, dict):
        return {"ok": False, "code": "failed", "error": (p.stderr or p.stdout or "no output").strip()[-300:]}
    return out


def _text(v: Any) -> str:
    return ("on" if v else "off") if isinstance(v, bool) else json.dumps(v) if isinstance(v, (list, dict)) else str(v)


class LanderSettings:
    """get() → { settings: [{ key: 'lander.<key>', value }], values: { 'lander.<key>': value } };
    set({ 'lander.<key>': value }, by) → { ok, values } or { ok: false, code, message }."""

    def get(self) -> dict[str, Any]:
        r = run("get")
        vals = {f"{PREFIX}{k}": v for k, v in (r.get("settings") or {}).items()} if r.get("ok") else {}
        # a list (required checks) is shown and set as one line: names separated by " | " (they hold commas)
        shown = {k: (" | ".join(v) if isinstance(v, list) else v) for k, v in vals.items()}
        return {"ok": bool(r.get("ok")), "settings": [{"key": k, "value": v} for k, v in shown.items()], "values": shown, "owner": r.get("owner", ""), "file": r.get("file", "")}

    def set(self, values: dict[str, Any], by: str = "console-control") -> dict[str, Any]:
        pairs = []
        for k, v in (values or {}).items():
            if not str(k).startswith(PREFIX):
                return {"ok": False, "code": "invalid", "message": f"{k} is not a lander setting (lander.<key>)"}
            pairs.append(f"{str(k)[len(PREFIX):]}={_text(v)}")
        if not pairs:
            return {"ok": False, "code": "invalid", "message": "nothing to set"}
        r = run("set", *pairs, "--by", str(by or "console-control")[:80])
        if not r.get("ok"):
            return {"ok": False, "code": "validation" if r.get("code") == "invalid" else str(r.get("code") or "failed"), "message": str(r.get("error") or "refused")[:400]}
        return {"ok": True, "changed": [f"{PREFIX}{k}" for k in r.get("changed") or []], "values": self.get()["values"]}


def provide(owner: str) -> bool:
    """Offer the service to the console (plugin_services); False when the console's service registry is not there (tests)."""
    try:
        import plugin_services
        plugin_services.provide(SERVICE, LanderSettings(), owner)
        return True
    except Exception:  # noqa: BLE001 — the routes work without the service
        return False
