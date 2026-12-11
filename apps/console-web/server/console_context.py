"""What the console core shares with its plugins' server parts (set by main.py before plugins load).

    import console_context as cx
    cx.ROOT, cx.current_token(), cx.persist_root(), cx.data_path(rel), cx.project(), cx.project_dir(path), cx.PLUGINS, cx.set_plugin_enabled(folder, on), cx.log(channel, text, level), cx.GITHUB_REPO,
    cx.terminal_lines(), cx.raise_alert({source, severity, title, body?, key?, link?}), cx.resolve_alerts([keys]),
    cx.asgi_app (the console's ASGI app), cx.server_loop (its event loop, once it runs), cx.mcp_server (its MCP server: plugins may add and remove tools)

Read-only by convention. Plugins never import main.py.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Callable

ROOT: Path = Path(".").resolve()
GITHUB_REPO = ""
PLUGINS: dict[str, dict[str, Any]] = {}
current_token: Callable[[], str] = lambda: ""  # noqa: E731
persist_root: Callable[[], Path | None] = lambda: None  # noqa: E731
# data_path(rel) = where a shared work file (plan, status, tracker, plan media) is read: the hub's copy, else the repo's.
data_path: Callable[[str], Path] = lambda rel: ROOT / rel  # noqa: E731
# Projects (projects@1, server/projects.py): project() = the project in force (the registry's `active`);
# project_dir(path) = where it keeps data a plugin keeps in `path` (base project: `path` itself, else path/projects/<id>);
# project_of_profile(id) = the project carrying that profile id.
project: Callable[[], dict[str, Any]] = lambda: {"id": "amberx-axf", "name": "AmberX AXF", "profile": "all", "base": True}  # noqa: E731
project_dir: Callable[[Any], Path] = lambda path: Path(path)  # noqa: E731
project_of_profile: Callable[[str], dict[str, Any]] = lambda pid: {"id": "amberx-axf", "name": "AmberX AXF", "profile": "all", "base": True}  # noqa: E731
log: Callable[..., None] = lambda *a, **k: None  # noqa: E731
plugin_enabled: Callable[[str], bool] = lambda folder: True  # noqa: E731
# Switch a plugin on/off, as the admin's Settings → Plugins switch does (the systems check's Auto fix for a plugin
# another one needs). No-op until main.py wires it.
set_plugin_enabled: Callable[[str, bool], None] = lambda folder, on: None  # noqa: E731
terminal_lines: Callable[[], list[dict[str, Any]]] = lambda: []  # noqa: E731 — copy of the console terminal (channel, level, text, at)
# Developer alerts (alert@1, server/alerts.py): one alert per key, a repeat overwrites it instead of adding another.
# No-ops until main.py wires the alert hub (it is created after the plugins load); plugins call them at request time.
raise_alert: Callable[[dict[str, Any]], dict[str, Any]] = lambda inp: {}  # noqa: E731
resolve_alerts: Callable[[list[str]], None] = lambda keys: None  # noqa: E731
alerts_changed: Callable[[], None] = lambda: None  # noqa: E731 — what readers see changed: the alert streams send it again
# The console's ASGI app (a plugin calls another plugin's route in-process) and its MCP server (the Plugin commands
# plugin adds <plugin>_<command> tools as plugins come and go). None until main.py sets them.
asgi_app: Any = None
server_loop: Any = None  # the event loop the server runs on (set at startup): in-process route calls run on it
mcp_server: Any = None


def set_context(**kw: Any) -> None:
    g = globals()
    for k, v in kw.items():
        if k not in g or k.startswith("_") or k == "set_context":
            raise KeyError(k)
        g[k] = v
