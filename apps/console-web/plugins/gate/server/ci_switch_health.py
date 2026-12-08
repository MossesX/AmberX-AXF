"""Does CI see the VPS setting "Run CI on main after a merge"? A systems-check item (axf.health@1), read-only.

  gate-ci-switch   amber while the repo Actions variable AXF_CI_RUN_ON_MAIN (the copy CI reads) can't be read or
                   says something other than the VPS setting (<console root>/.axf-console/ci-scope.json).

The setting lives on the VPS and is never committed to main (rule 46). A GitHub runner can't read the VPS, so the
store writes the repo variable first and the VPS file second (framework/cli/ci-scope.mjs setFlag). That write needs a
GitHub token with "Variables: read and write" on the repo; giving a token a permission is Brett's call, so the item
has no Fix button, only the exact steps. The answer comes from `node framework/cli/ci-scope.mjs flag get --mirror`,
which only reads. Pure functions here; routes.py registers the check and runs the CLI.
"""
from __future__ import annotations

from typing import Any, Callable

CAPABILITY = "axf.health@1"
OWNER = "gate"
CHECK_ID = "gate-ci-switch"
VARIABLE = "AXF_CI_RUN_ON_MAIN"
STEPS = [
    "See what the VPS and GitHub say (changes nothing): node framework/cli/ci-scope.mjs flag get --mirror",
    "1. Give the GitHub token the console uses \"Variables: read and write\" on the repo: the GitHub App (GitHub → Settings → Developer settings → "
    "GitHub Apps → the AXF app → Permissions → Repository → Variables), then accept the new permission on the install; or, for a fine-grained "
    "personal token in GITHUB_TOKEN, add the repository permission \"Variables: read and write\".",
    "2. Copy the VPS value to GitHub: node framework/cli/ci-scope.mjs flag sync",
    "Until then CI reads the variable as unset, which is off (the default): main is not tested again after a merge, and switching it on is refused.",
]


def check(get: dict[str, Any]) -> dict[str, Any]:
    """The verdict from one `ci-scope.mjs flag get --mirror` answer."""
    if not get or get.get("ok") is False:
        return {"status": "unknown", "summary": f"The CI switch can't be read: {str((get or {}).get('message') or (get or {}).get('error') or 'no answer')[:200]}", "unreachable": True}
    on = get.get("runOnMainAfterMerge") is True
    mirror = get.get("mirror")
    if mirror is None:
        return {"status": "warn", "summary": f"GitHub won't show the repo variable {VARIABLE} to this VPS, so \"Run CI on main after a merge\" can't be changed. "
                                             f"The VPS says {'on' if on else 'off'}; CI reads off while the variable is unset.",
                "details": STEPS}
    if get.get("inSync") is False:
        return {"status": "warn", "summary": f"CI reads {VARIABLE}={mirror or 'unset (off)'}, but the VPS setting says {'on' if on else 'off'}.",
                "details": [STEPS[2]] + STEPS[:1]}
    return {"status": "ok", "summary": f"Run CI on main after a merge is {'on' if on else 'off'}; CI reads the same ({VARIABLE}={mirror or 'unset'})."}


def ensure(services: Any, get: Callable[[], dict[str, Any]]) -> bool:
    """Register the check once the systems check provides axf.health@1 (call again until it lands)."""
    reg = services.get(CAPABILITY) if services is not None else None
    if reg is None:
        return False
    try:
        reg.register({"id": CHECK_ID, "label": "CI reads the VPS setting \"Run CI on main after a merge\"", "service": "github", "order": 33, "interval": 3600,
                      "push": False,  # a standing permission, not an incident
                      "run": lambda: check(get()),
                      "breaks": "Switching \"Run CI on main after a merge\" is refused, or CI acts on a different value than the console shows.",
                      "instructions": STEPS}, OWNER)
    except Exception:  # noqa: BLE001: the plugin works without its check
        return False
    return True
