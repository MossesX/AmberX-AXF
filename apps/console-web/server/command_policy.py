"""Command policy (command-policy@1): what a plugin command does, and the policy that follows from it.

The general door (plugin_run: run any plugin command) used to carry one blanket policy, confirm, because it can run
a delete. This module answers per command instead, so the door follows the command it runs:

    classify(plugin, command, args) -> {effect, tags, why}
    resolve(plugin, command, args)  -> the same plus {policy, policyWhy, hold, known, title, tool}
    listing()                       -> every command of every plugin with its effect, tags and policy

Effect (EFFECTS), first match wins:
  1. what the command declares in its plugin.json `commands` item: `effect` (read | write | delete | irreversible),
     `irreversible: true`, `destructive: true`, `confirm: true` (it asks before it runs, so it is handled as
     irreversible), `readOnly: true` / `navigate: true` (both change no data: read);
  2. what the command registry says about it (plugin-commands@1: a route or action whose name says it deletes);
  3. its HTTP method: GET / HEAD = read, POST / PUT / PATCH = write, DELETE = delete;
  4. none of these can be read (no such plugin or command, no registry, an action with no effect): unknown.

Tags (TAGS): a declared `tags` list on the command or on the plugin's `commands` block, else the words of the
command (its plugin, id, route and action):
  vps             runs on or changes the VPS: a shell, a terminal session, a host service, a restart, a container,
                  a snapshot, maintenance
  account-switch  switches which Claude account is used

Policy (POLICIES), from the effect, the tags and the hold setting:
  read                    allow     runs at once, nothing to hold
  write                   at-once   Brett's default (hold = tagged): only tagged writes are held
  write + a tag           veto      runs after the veto countdown unless Brett stops it
  write, hold = all       veto      every write on the countdown
  delete / irreversible   confirm   Brett approves it first
  unknown                 confirm   what cannot be read is never let through

The module decides nothing by itself and changes nothing: it reads plugin.json files and the registry, and the
callers (the routes in command_policy_routes.py, the console MCP) act on the answer. `python3 command_policy.py`
checks the golden fixture framework/spec/fixtures/command-policy.json; `--write` regenerates its expectations.
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any

FRAME = "command-policy@1"
EFFECTS = ("read", "write", "delete", "irreversible", "unknown")
TAGS = ("vps", "account-switch")
POLICIES = ("allow", "at-once", "veto", "confirm")
HOLDS = ("tagged", "all")  # tagged = Brett's default: hold only VPS writes and account switches
POLICY_WORDS = {"allow": "allow", "at-once": "at once", "veto": "veto", "confirm": "confirm"}

ROOT = Path(os.environ.get("AXF_ROOT") or Path(__file__).resolve().parents[3])
PLUGIN_HOMES = ("apps/console-web/plugins",)
FIXTURE = Path(__file__).resolve().parents[3] / "framework" / "spec" / "fixtures" / "command-policy.json"

_METHOD_EFFECT = {"GET": "read", "HEAD": "read", "POST": "write", "PUT": "write", "PATCH": "write", "DELETE": "delete"}
_DECLARED_EFFECT = {"read": "read", "navigate": "read", "write": "write", "delete": "delete", "destructive": "delete",
                    "irreversible": "irreversible"}
_REGISTRY_EFFECT = {"read": "read", "navigate": "read", "write": "write", "destructive": "delete"}

# Words that say a command runs on or changes the VPS, and words that say it switches the Claude account.
_VPS_WORDS = frozenset({"shell", "ssh", "tmux", "mosh", "terminal", "host", "systemd", "systemctl", "docker", "container",
                        "containers", "snapshot", "snapshots", "maintenance", "restart", "reboot"})
_VPS_ROUTE_WORDS = frozenset({"vps"})  # counts in a route or its id only: console actions named vps.* open settings screens
_VPS_PAIRS = (("commands", "run"),)  # a stored shell command being run
_ACCOUNT_WORDS = frozenset({"account", "accounts"})
_SWITCH_WORDS = frozenset({"switch", "use", "role", "routing", "overflow", "one"})

_declared_cache: dict[str, tuple[int, dict[str, Any]]] = {}


def hold_setting(hold: str | None = None) -> str:
    """The hold in force: the one asked for, else AXF_COMMAND_POLICY_HOLD, else Brett's default (tagged)."""
    h = (hold or os.environ.get("AXF_COMMAND_POLICY_HOLD") or "tagged").strip().lower()
    return h if h in HOLDS else "tagged"


def _words(*parts: Any) -> set[str]:
    return {w for p in parts for w in re.split(r"[^a-z0-9]+", str(p or "").lower()) if w}


def _clean_tags(v: Any) -> list[str]:
    return [t for t in TAGS if isinstance(v, (list, tuple)) and t in v]


def _route(entry: dict[str, Any]) -> tuple[str, str]:
    """(METHOD, path) of a command: the registry's run.route, or a declared "METHOD /path" string."""
    run = entry.get("run") if isinstance(entry.get("run"), dict) else {}
    r = run.get("route") if isinstance(run.get("route"), dict) else None
    if r:
        return str(r.get("method") or "").upper(), str(r.get("path") or "")
    if isinstance(entry.get("route"), str):
        m = re.match(r"^\s*([A-Za-z]+)\s+(\S+)", entry["route"])
        if m:
            return m.group(1).upper(), m.group(2)
    return "", ""


def _action(entry: dict[str, Any]) -> str:
    run = entry.get("run") if isinstance(entry.get("run"), dict) else {}
    return str(run.get("action") or entry.get("action") or "")


def classify_entry(plugin: dict[str, Any] | None, entry: dict[str, Any] | None, declared: dict[str, Any] | None = None,
                   args: Any = None) -> dict[str, Any]:
    """The pure part: {effect, tags, why} from one command as the registry has it (`entry`), what its plugin.json
    item declares (`declared`, with the plugin-level `tags` already folded in) and the plugin ({folder, provides})."""
    if not isinstance(entry, dict) or not entry:
        return {"effect": "unknown", "tags": [], "why": "the command cannot be read"}
    plugin = plugin if isinstance(plugin, dict) else {}
    d = declared if isinstance(declared, dict) else {}
    method, path = _route(entry)
    action = _action(entry)

    explicit = str(d.get("effect") or "").lower()
    if explicit in _DECLARED_EFFECT:
        effect, why = _DECLARED_EFFECT[explicit], f"declares effect {explicit}"
    elif d.get("irreversible") is True:
        effect, why = "irreversible", "declares irreversible"
    elif d.get("destructive") is True:
        effect, why = "delete", "declares destructive"
    elif d.get("confirm") is True:
        effect, why = "irreversible", "declares confirm: it asks before it runs"
    elif d.get("readOnly") is True:
        effect, why = "read", "declares readOnly"
    elif d.get("navigate") is True:
        effect, why = "read", "declares navigate: it opens a screen and changes no data"
    elif method == "DELETE":
        effect, why = "delete", f"DELETE {path}: DELETE is a delete"
    elif entry.get("effect") == "destructive":
        effect, why = "delete", (f"{method} {path}: " if method else f"action {action}: " if action else "") + "the registry marks it destructive"
    elif method in _METHOD_EFFECT:
        effect = _METHOD_EFFECT[method]
        # a GET the plugin marked readOnly: false is a write in the registry; keep that
        if effect == "read" and entry.get("effect") == "write":
            effect, why = "write", f"{method} {path}: the registry marks it a write"
        else:
            why = f"{method} {path}: {method} is a {effect}"
    elif entry.get("effect") in _REGISTRY_EFFECT:
        effect = _REGISTRY_EFFECT[entry["effect"]]
        why = (f"action {action}: " if action else "") + f"the registry marks it {entry['effect']}"
    else:
        effect, why = "unknown", "no declared effect and no HTTP method to read it from"

    tags = _clean_tags(d.get("tags"))
    if tags:
        why += f"; declares tags {', '.join(tags)}"
    elif "tags" not in d:
        w = _words(plugin.get("folder"), entry.get("id"), path, action)
        found = []
        vps = w & _VPS_WORDS or (w & _VPS_ROUTE_WORDS if method else set())
        own = _words(entry.get("id"), path, action)  # the pairs read the command's own words, not its plugin's
        pair = next((p for p in _VPS_PAIRS if own.issuperset(p)), None)
        if vps:
            found.append(("vps", sorted(vps)[0]))
        elif pair:
            found.append(("vps", " + ".join(pair)))
        if w & _ACCOUNT_WORDS and w & _SWITCH_WORDS:
            found.append(("account-switch", f"{sorted(w & _ACCOUNT_WORDS)[0]} + {sorted(w & _SWITCH_WORDS)[0]}"))
        tags = [t for t in TAGS if t in {f[0] for f in found}]
        if found:
            why += "; " + ", ".join(f"{t} (its name says {word})" for t, word in found)
    return {"effect": effect, "tags": tags, "why": why}


def policy_for(effect: str, tags: list[str] | None = None, hold: str | None = None) -> dict[str, str]:
    """{policy, policyWhy} a classified command gets under a hold setting."""
    tags = list(tags or [])
    hold = hold_setting(hold)
    if effect == "read":
        return {"policy": "allow", "policyWhy": "a read runs at once"}
    if effect == "write":
        if hold == "all":
            return {"policy": "veto", "policyWhy": "a write: every write is held for the veto countdown"}
        if tags:
            what = " and ".join({"vps": "a VPS write", "account-switch": "an account switch"}[t] for t in tags)
            return {"policy": "veto", "policyWhy": f"{what} is held for the veto countdown"}
        return {"policy": "at-once", "policyWhy": "a write that is neither a VPS write nor an account switch runs at once"}
    if effect == "delete":
        return {"policy": "confirm", "policyWhy": "a delete asks for approval"}
    if effect == "irreversible":
        return {"policy": "confirm", "policyWhy": "an irreversible command asks for approval"}
    return {"policy": "confirm", "policyWhy": "a command that cannot be read asks for approval"}


# ---------------------------------------------------------------------- the registry and plugin.json

def _registry() -> dict[str, Any] | None:
    """The command registry from whichever plugin provides plugin-commands@1 (None when none does)."""
    try:
        import plugin_services
        svc = plugin_services.get("plugin-commands@1")
        reg = svc.registry() if svc is not None else None
        return reg if isinstance(reg, dict) else None
    except Exception:  # noqa: BLE001 — no registry reads as unknown, never as an error
        return None


def _declared_items(folder: str) -> dict[str, Any]:
    """A plugin's plugin.json `commands` block as {tags, byId, byRoute, byAction} (cached on the file's mtime)."""
    empty: dict[str, Any] = {"tags": None, "byId": {}, "byRoute": {}, "byAction": {}}
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", folder or ""):
        return empty
    for home in PLUGIN_HOMES:
        f = ROOT / home / folder / "plugin.json"
        try:
            mtime = f.stat().st_mtime_ns
        except OSError:
            continue
        hit = _declared_cache.get(str(f))
        if hit and hit[0] == mtime:
            return hit[1]
        out: dict[str, Any] = {"tags": None, "byId": {}, "byRoute": {}, "byAction": {}}
        try:
            block = json.loads(f.read_text(encoding="utf-8")).get("commands")
        except (OSError, ValueError):
            block = None
        if isinstance(block, dict):
            if isinstance(block.get("tags"), list):
                out["tags"] = block["tags"]
            for it in block.get("items") if isinstance(block.get("items"), list) else []:
                if not isinstance(it, dict):
                    continue
                if isinstance(it.get("id"), str):
                    out["byId"].setdefault(it["id"], it)
                method, path = _route(it)
                if method:
                    out["byRoute"].setdefault(f"{method} {path}", it)
                if isinstance(it.get("action"), str):
                    out["byAction"].setdefault(it["action"], it)
        _declared_cache[str(f)] = (mtime, out)
        return out
    return empty


def _declared_for(folder: str, entry: dict[str, Any]) -> dict[str, Any]:
    items = _declared_items(folder)
    method, path = _route(entry)
    it = items["byId"].get(str(entry.get("id") or "")) or (items["byRoute"].get(f"{method} {path}") if method else None) \
        or items["byAction"].get(_action(entry)) or {}
    d = dict(it)
    if "tags" not in d and items["tags"] is not None:
        d["tags"] = items["tags"]
    return d


def _split(plugin: str, command: str) -> tuple[str, str]:
    """plugin + command as given, or one "<plugin>/<command>" path in either argument (plugin_run's form)."""
    plugin, command = str(plugin or "").strip(), str(command or "").strip()
    path = command if "/" in command else plugin if "/" in plugin and not command else ""
    if path:
        plugin, _, command = path.partition("/")
    return plugin.split(":")[-1], command


def tool_name(folder: Any, entry: dict[str, Any]) -> str:
    """The command's own MCP tool: the name it declares, else <plugin>_<command>."""
    return str(entry.get("tool") or f"{folder}_{entry.get('id')}".replace("-", "_"))


def _find_tool(reg: dict[str, Any] | None, tool: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    for p in (reg or {}).get("plugins", []):
        if isinstance(p, dict) and p.get("app", "console-web") == "console-web":
            for c in p.get("commands", []):
                if isinstance(c, dict) and tool_name(p.get("folder"), c) == tool:
                    return p, c
    return None, None


def _find(reg: dict[str, Any] | None, plugin: str, command: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    plugins = [p for p in (reg or {}).get("plugins", []) if isinstance(p, dict) and p.get("folder") == plugin]
    p = next((x for x in plugins if x.get("app") == "console-web"), plugins[0] if plugins else None)
    if p is None:
        return None, None
    cmds = [c for c in p.get("commands", []) if isinstance(c, dict)]
    c = next((x for x in cmds if x.get("id") == command), None) \
        or next((x for x in cmds if str(x.get("id") or "").replace("-", "_") == command.replace("-", "_")), None)
    return p, c


def classify(plugin: str, command: str, args: Any = None, registry: dict[str, Any] | None = None) -> dict[str, Any]:
    """{effect, tags, why} for one plugin command. `command` may be the id, "<plugin>/<command>" as plugin_run takes
    it, or (with no plugin named) the command's own tool name. `args` is the input the command would run with; no effect depends on it today, it is part of the
    contract so a command can later declare one that does."""
    return {k: v for k, v in resolve(plugin, command, args, registry=registry).items() if k in ("effect", "tags", "why")}


def resolve(plugin: str, command: str, args: Any = None, hold: str | None = None,
            registry: dict[str, Any] | None = None) -> dict[str, Any]:
    """classify + the policy the command gets: {plugin, command, known, effect, tags, why, policy, policyWhy, hold}."""
    plugin, command = _split(plugin, command)
    hold = hold_setting(hold)
    reg = registry if registry is not None else _registry()
    out: dict[str, Any] = {"plugin": plugin, "command": command}
    if reg is None:
        c: dict[str, Any] = {"effect": "unknown", "tags": [], "why": "the command registry cannot be read"}
        out["known"] = False
    else:
        p, entry = _find(reg, plugin, command) if plugin else _find_tool(reg, command)
        if p is not None and not plugin:
            plugin = out["plugin"] = str(p.get("folder") or "")
        if p is None and not plugin:
            c = {"effect": "unknown", "tags": [], "why": f"no command or tool {command or '(none named)'}"}
        elif p is None:
            c = {"effect": "unknown", "tags": [], "why": f"no plugin {plugin or '(none named)'}"}
        elif entry is None:
            c = {"effect": "unknown", "tags": [], "why": f"{plugin} has no command {command or '(none named)'}"}
        else:
            c = classify_entry(p, entry, _declared_for(plugin, entry), args)
            out.update(command=entry.get("id") or command, title=entry.get("title") or "", tool=tool_name(plugin, entry),
                       enabled=bool(p.get("enabled", True)))
        out["known"] = entry is not None if p is not None else False
    return {**out, **c, **policy_for(c["effect"], c["tags"], hold), "hold": hold}


def listing(hold: str | None = None, registry: dict[str, Any] | None = None) -> dict[str, Any]:
    """Every command of every plugin with its effect, tags and policy, and the counts per effect and policy."""
    hold = hold_setting(hold)
    reg = registry if registry is not None else _registry()
    items: list[dict[str, Any]] = []
    for p in (reg or {}).get("plugins", []):
        if not isinstance(p, dict):
            continue
        for entry in p.get("commands", []):
            if not isinstance(entry, dict):
                continue
            c = classify_entry(p, entry, _declared_for(str(p.get("folder") or ""), entry))
            method, path = _route(entry)
            items.append({"plugin": p.get("folder"), "command": entry.get("id"), "title": entry.get("title") or "",
                          "tool": tool_name(p.get("folder"), entry), "enabled": bool(p.get("enabled", True)),
                          **({"route": f"{method} {path}"} if method else {"action": _action(entry)} if _action(entry) else {}),
                          **c, **policy_for(c["effect"], c["tags"], hold)})
    return {"$axf": FRAME, "ok": reg is not None, "hold": hold, "holds": list(HOLDS), "effects": list(EFFECTS), "tags": list(TAGS),
            "policies": [{"id": p, "label": POLICY_WORDS[p]} for p in POLICIES],
            "counts": {"effect": {e: sum(1 for i in items if i["effect"] == e) for e in EFFECTS},
                       "policy": {p: sum(1 for i in items if i["policy"] == p) for p in POLICIES},
                       "tag": {t: sum(1 for i in items if t in i["tags"]) for t in TAGS}},
            "total": len(items), "items": items,
            **({} if reg is not None else {"message": "the command registry cannot be read: every command is unknown until it can"})}


# ---------------------------------------------------------------------- the golden fixture

def fixture_answer(case: dict[str, Any]) -> dict[str, Any]:
    """What a fixture case must answer: classify_entry on its {plugin, entry, declared, args} + the policy per hold."""
    c = classify_entry(case.get("plugin"), case.get("entry"), case.get("declared"), case.get("args"))
    return {**c, "policy": {h: policy_for(c["effect"], c["tags"], h)["policy"] for h in HOLDS}}


def check_fixture(write: bool = False, path: Path = FIXTURE) -> list[str]:
    """Problems with the golden fixture ([] = every case answers what it expects); `write` refreshes `expect`."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    bad: list[str] = []
    for case in doc.get("cases", []):
        got = fixture_answer(case)
        if write:
            case["expect"] = got
        elif case.get("expect") != got:
            bad.append(f"{case.get('name')}: expected {json.dumps(case.get('expect'))}, got {json.dumps(got)}")
    if write:
        doc["lists"] = {"effects": list(EFFECTS), "tags": list(TAGS), "policies": list(POLICIES), "holds": list(HOLDS)}
        path.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return []
    lists = doc.get("lists") or {}
    for key, want in (("effects", EFFECTS), ("tags", TAGS), ("policies", POLICIES), ("holds", HOLDS)):
        if lists.get(key) != list(want):
            bad.append(f"lists.{key}: expected {list(want)}")
    seen_effects = {c.get("expect", {}).get("effect") for c in doc.get("cases", [])}
    seen_tags = {t for c in doc.get("cases", []) for t in c.get("expect", {}).get("tags", [])}
    seen_policies = {p for c in doc.get("cases", []) for p in (c.get("expect", {}).get("policy") or {}).values()}
    bad += [f"no case for effect {e}" for e in EFFECTS if e not in seen_effects]
    bad += [f"no case for tag {t}" for t in TAGS if t not in seen_tags]
    bad += [f"no case for policy {p}" for p in POLICIES if p not in seen_policies]
    return bad


if __name__ == "__main__":
    problems = check_fixture(write="--write" in sys.argv[1:])
    for line in problems:
        print(f"FAIL {line}")
    print("command-policy fixture: " + ("written" if "--write" in sys.argv[1:] else "ok" if not problems else f"{len(problems)} problem(s)"))
    sys.exit(1 if problems else 0)
