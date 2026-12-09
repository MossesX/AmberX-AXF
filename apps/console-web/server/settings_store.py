"""settings-store@1, console half: one store for every plugin setting and switch (framework/spec/SETTINGS-STORE.md).

The Python twin of framework/core/settings-store.mjs (same rules, same answers: tests/test_settings_store.py replays
framework/spec/fixtures/settings-store.json). Every plugin registers all its settings and switches here, each one
`{ id, type, default, ownerOnly, rules }`; a setting's key everywhere is `<plugin>.<id>`.

    store().register(plugin, defs, actor=…)   replace the plugin's whole registration        service / owner
    store().unregister(plugin, actor=…)       the registration and every saved value go     service / owner
    store().registry(plugin=None)             the registered definitions
    store().get(key)                          settings-view@1 (saved value, else the default)
    store().all(plugin=None, rule=None)       every view, sorted by key
    store().set(key, value, actor=…)          last save wins per key; owner-only keys are the owner's alone
    store().reset(key, actor=…)               back on the default
    store().migrate(plugin, found, actor=…)   the move from the old per-plugin files         service / owner

Records are files under `<console data>/settings-store/` written through data_store.py, one per key, laid out as the
data-store@1 namespace `settings-store` (registry/<plugin>, values/<plugin>/<id>, migrations/<plugin>), so they move
to axf-data with the namespace's path rule and no change here.

The actor (`{ kind, name, via, nonHuman? }`) is built by the transport (routes_settings_store.py), never by the
caller. `actor_of` fails closed: anything that is not provably the owner or a `svc:` process is a session.

Plugins reach the store through the capability `axf.settings-store@1` (`provide()` here; `SettingsService`), never by
importing this module: a plugin registers its own settings as `svc:plugin:<folder>` and can name no other plugin.

Boot sweep: `sweep(plugins_dir)` registers what each plugin declares under `"settings"` in its plugin.json (the list
itself, or the name of a JSON file in the plugin's folder that holds it). A plugin with a bad declaration is reported
and skipped; the others still register.
"""
from __future__ import annotations

import json
import math
import re
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import data_store

SCHEMA = "settings-store@1"
VERSION = 1
FRAMES = ["settings-registration@1", "settings-value@1", "settings-migration@1", "settings-view@1"]
NAMESPACE = "settings-store"
CAPABILITY = "axf.settings-store@1"
TYPES = ["switch", "number", "text", "choice", "list", "json"]
ACTORS = ["owner", "service", "session"]
OWNER_VIA = ["console", "local"]
CODES = {
    "invalid_key": "the key is not <plugin>.<id>",
    "unknown_key": "no plugin registered this setting",
    "invalid_value": "the value does not fit the registered type",
    "invalid_definition": "a registered setting is malformed",
    "wrong_plugin": "a definition names another plugin",
    "owner_only": "the key is owner-only and the writer is not the owner",
    "owner_only_lowered": "a registration may not open an owner-only setting",
    "not_service": "only a service or the owner writes the registry",
}
LIMITS = {"settingsPerPlugin": 500, "textChars": 4000, "listItems": 500, "jsonBytes": 65536, "rulesPerSetting": 50, "labelChars": 120, "descriptionChars": 600}
PATTERNS = {
    "plugin": r"^[a-z0-9][a-z0-9-]{0,79}$",
    "id": r"^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9][A-Za-z0-9_-]*)*$",
    "rule": r"^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*$",
    "service": r"^svc:(console|orchestrator|axhub|cli|plugin:[a-z0-9][a-z0-9-]*)(/.+)?$",
}
# `\Z`, not `$`: a trailing newline is not part of a name
_PLUGIN = re.compile(PATTERNS["plugin"][:-1] + r"\Z")
_ID = re.compile(PATTERNS["id"][:-1] + r"\Z")
_RULE = re.compile(PATTERNS["rule"][:-1] + r"\Z")
_SERVICE = re.compile(PATTERNS["service"][:-1] + r"\Z")
_LEGACY_OUTSIDE = re.compile(r"(^|/)\.\.(/|$)|^/")
ID_CHARS = 80
CONSOLE_SERVICE = {"kind": "service", "name": "svc:console"}

_MISSING = object()


class SettingsStoreError(Exception):
    def __init__(self, code: str, message: str = "", **extra: Any):
        self.code = code if code in CODES else "invalid_definition"
        super().__init__(message or CODES.get(code) or code)
        self.key = extra.get("key")
        self.plugin = extra.get("plugin")
        self.id = extra.get("id")

    def frame(self) -> dict[str, Any]:
        out = {"$axf": "settings-error@1", "ok": False, "code": self.code, "message": str(self)}
        out.update({k: v for k, v in (("key", self.key), ("plugin", self.plugin), ("id", self.id)) if v})
        return out


def _fail(code: str, message: str = "", **extra: Any) -> Any:
    raise SettingsStoreError(code, message, **extra)


def _str(v: Any) -> str:
    return v if isinstance(v, str) else ""


def _is_obj(v: Any) -> bool:
    return isinstance(v, dict)


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _is_whole(v: Any) -> bool:
    return isinstance(v, int) or (isinstance(v, float) and v.is_integer())


def _same(a: Any, b: Any) -> bool:
    return data_store.canonical(a) == data_store.canonical(b)


def _chars(s: str) -> int:
    """A text's length as the engine counts it (UTF-16 units)."""
    return len(s.encode("utf-16-le")) // 2


# ── keys ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def key_of(plugin: str, sid: str) -> str:
    return f"{plugin}.{sid}"


def split_key(key: Any) -> dict[str, str]:
    """`<plugin>.<id>` → {plugin, id, key}: a plugin folder never holds a dot, so the first dot splits it."""
    s = _str(key)
    plugin, dot, sid = s.partition(".")
    if not dot or not _PLUGIN.match(plugin) or not _ID.match(sid) or len(sid) > ID_CHARS:
        _fail("invalid_key", f'"{s}" is not <plugin>.<id>', key=s)
    return {"plugin": plugin, "id": sid, "key": s}


def _plug(plugin: Any) -> str:
    p = _str(plugin)
    if not _PLUGIN.match(p):
        _fail("invalid_key", f'"{plugin}" is not a plugin folder', plugin=p)
    return p


# ── definitions ───────────────────────────────────────────────────────────────────────────────────────────────────────

def check_value(d: Any, value: Any) -> dict[str, Any]:
    """Does `value` fit the definition? → {ok, why}. Nothing is coerced: "true" is not a switch, "5" is not a number."""
    def no(why: str) -> dict[str, Any]:
        return {"ok": False, "why": why}
    yes = {"ok": True, "why": ""}
    t = d.get("type") if _is_obj(d) else None
    if t == "switch":
        return yes if isinstance(value, bool) else no("a switch is true or false")
    if t == "number":
        if not _is_num(value):
            return no("not a number")
        if d.get("integer") and not _is_whole(value):
            return no("not a whole number")
        if _is_num(d.get("min")) and value < d["min"]:
            return no(f'below the minimum {d["min"]}')
        if _is_num(d.get("max")) and value > d["max"]:
            return no(f'above the maximum {d["max"]}')
        return yes
    if t == "text":
        if not isinstance(value, str):
            return no("not text")
        most = d.get("maxLength") or LIMITS["textChars"]
        return yes if _chars(value) <= most else no(f"longer than {most} characters")
    if t == "choice":
        return yes if isinstance(value, str) and value in d["options"] else no(f'not one of {", ".join(d["options"])}')
    if t == "list":
        if not isinstance(value, list) or any(not isinstance(x, str) for x in value):
            return no("not a list of text items")
        if len(value) > LIMITS["listItems"]:
            return no(f'more than {LIMITS["listItems"]} items')
        if d.get("options") and any(x not in d["options"] for x in value):
            return no(f'an item is not one of {", ".join(d["options"])}')
        return yes
    if t == "json":
        if not _is_obj(value):
            return no("not a JSON object")
        try:
            text = data_store.canonical(json.loads(json.dumps(value, allow_nan=False)))
        except (TypeError, ValueError):
            return no("not JSON")
        return yes if len(text.encode("utf-8")) <= LIMITS["jsonBytes"] else no(f'larger than {LIMITS["jsonBytes"]} bytes')
    return no("unknown type")


def norm_def(plugin: Any, raw: Any) -> dict[str, Any]:
    """One registered setting, normalised. `owner-only` is read as `ownerOnly`. Raises invalid_definition / wrong_plugin."""
    p = _plug(plugin)
    if not _is_obj(raw):
        _fail("invalid_definition", f"{p}: a setting is an object", plugin=p)
    sid = _str(raw.get("id"))

    def bad(why: str) -> Any:
        return _fail("invalid_definition", f'{p}.{sid or "?"}: {why}', plugin=p, id=sid)

    if not _ID.match(sid) or len(sid) > ID_CHARS:
        bad("id must match " + PATTERNS["id"])
    if "plugin" in raw and raw["plugin"] != p:
        _fail("wrong_plugin", f'{p}.{sid}: registered by {p}, names plugin "{raw["plugin"]}"', plugin=p, id=sid)
    if not isinstance(raw.get("type"), str) or raw["type"] not in TYPES:
        bad(f'type must be one of {", ".join(TYPES)}')
    owner = raw["ownerOnly"] if "ownerOnly" in raw else raw.get("owner-only")
    if not isinstance(owner, bool):
        bad("ownerOnly must be true or false")
    rules = raw.get("rules")
    if not isinstance(rules, list) or any(not _RULE.match(_str(r)) for r in rules) or len(rules) > LIMITS["rulesPerSetting"]:
        bad("rules must be a list of rule ids (may be empty)")
    if len(set(rules)) != len(rules):
        bad("rules lists a rule twice")
    d: dict[str, Any] = {"id": sid, "plugin": p, "type": raw["type"], "default": None, "ownerOnly": owner, "rules": sorted(rules),
                         "label": _str(raw.get("label")).strip()[:LIMITS["labelChars"]] or sid}
    if _str(raw.get("description")).strip():
        d["description"] = _str(raw["description"]).strip()[:LIMITS["descriptionChars"]]
    if d["type"] == "number":
        for k in ("min", "max"):
            if k in raw:
                if not _is_num(raw[k]):
                    bad(f"{k} must be a number")
                d[k] = raw[k]
        if "min" in d and "max" in d and d["min"] > d["max"]:
            bad("min is above max")
        if raw.get("integer") is True:
            d["integer"] = True
    if d["type"] == "text" and "maxLength" in raw:
        m = raw["maxLength"]
        if not _is_num(m) or not _is_whole(m) or m < 1 or m > LIMITS["textChars"]:
            bad(f'maxLength must be 1 to {LIMITS["textChars"]}')
        d["maxLength"] = int(m)
    if d["type"] == "choice" or (d["type"] == "list" and "options" in raw):
        o = raw.get("options")
        if not isinstance(o, list) or not o or any(not isinstance(x, str) or not x for x in o) or len(set(o)) != len(o):
            bad("options must be a list of distinct text values")
        d["options"] = list(o)
    if "legacy" in raw:
        lg = raw["legacy"]
        if not isinstance(lg, list) or not lg or any(not _is_obj(x) or not _str(x.get("file")) or not _str(x.get("key")) or _LEGACY_OUTSIDE.search(x["file"]) for x in lg):
            bad("legacy must list { file, key } with file inside the plugin data folder")
        d["legacy"] = [{"file": x["file"], "key": x["key"]} for x in lg]
    if "default" not in raw:
        bad("default is required")
    v = check_value(d, raw["default"])
    if not v["ok"]:
        bad(f'default: {v["why"]}')
    d["default"] = raw["default"]
    return d


def norm_registration(plugin: Any, defs: Any) -> list[dict[str, Any]]:
    """A plugin's whole registration, normalised and sorted by id. Raises on a duplicate id or too many settings."""
    p = _plug(plugin)
    if not isinstance(defs, list):
        _fail("invalid_definition", f"{p}: a registration is a list of settings", plugin=p)
    if len(defs) > LIMITS["settingsPerPlugin"]:
        _fail("invalid_definition", f'{p}: more than {LIMITS["settingsPerPlugin"]} settings', plugin=p)
    out = [norm_def(p, d) for d in defs]
    seen: set[str] = set()
    for d in out:
        if d["id"] in seen:
            _fail("invalid_definition", f'{p}.{d["id"]}: registered twice', plugin=p, id=d["id"])
        seen.add(d["id"])
    return sorted(out, key=lambda d: d["id"])


# ── who is writing ────────────────────────────────────────────────────────────────────────────────────────────────────

def actor_of(raw: Any) -> dict[str, str]:
    """The actor as the store sees it. Fails closed: an owner needs `via` from OWNER_VIA and no `nonHuman` mark; a
    service needs a `svc:` name; everything else, and anything unreadable, is a session."""
    a = raw if _is_obj(raw) else {}
    name = _str(a.get("name"))[:80]
    via = _str(a.get("via"))[:40]
    if a.get("kind") == "owner" and via in OWNER_VIA and a.get("nonHuman") is not True:
        return {"kind": "owner", "name": name or "owner", "via": via}
    if a.get("kind") == "service" and _SERVICE.match(name) and a.get("nonHuman") is not True:
        return {"kind": "service", "name": name, "via": via or "service"}
    return {"kind": "session", "name": name or "unknown", "via": via if a.get("kind") == "session" and via else "session"}


def is_owner(actor: Any) -> bool:
    return actor_of(actor)["kind"] == "owner"


def check_write(d: dict[str, Any], actor: Any, value: Any, current: Any) -> dict[str, Any]:
    """May `actor` save `value`? → {ok, code, why, unchanged}. A non-owner sending an owner-only key the value already
    in force is answered ok with unchanged (a form that saves every field does not fail), and nothing is written."""
    v = check_value(d, value)
    key = key_of(d["plugin"], d["id"])
    if not v["ok"]:
        return {"ok": False, "code": "invalid_value", "why": f'{key}: {v["why"]}', "unchanged": False}
    if d["ownerOnly"] and not is_owner(actor):
        if _same(value, current):
            return {"ok": True, "code": "", "why": "", "unchanged": True}
        return {"ok": False, "code": "owner_only", "why": f"{key} is owner-only: only the owner changes it, by hand in the console", "unchanged": False}
    return {"ok": True, "code": "", "why": "", "unchanged": False}


def resolve(d: dict[str, Any], record: Any) -> dict[str, Any]:
    """settings-view@1 for one key: the saved value when there is one and it still fits, else the default."""
    out = {"$axf": "settings-view@1", "key": key_of(d["plugin"], d["id"]), "plugin": d["plugin"], "id": d["id"], "type": d["type"],
           "value": d["default"], "source": "default", "ownerOnly": d["ownerOnly"], "rules": d["rules"], "label": d["label"]}
    if _is_obj(record) and "value" in record:
        if check_value(d, record["value"])["ok"]:
            out.update(value=record["value"], source="saved", at=_str(record.get("at")), by=_str(record.get("by")), via=_str(record.get("via")))
        else:
            out["stale"] = True  # a saved value the definition no longer accepts: the default is in force until the next save
    return out


# ── migration from the per-plugin files ───────────────────────────────────────────────────────────────────────────────

def plan_migration(defs: list[dict[str, Any]], found: Any = None, saved: Any = None) -> dict[str, list]:
    """Decide what the move from a plugin's old settings files keeps (pure). `found` = [{file, key, value, savedAt}],
    `saved` = ids that already have a value. → {moves, dropped, skipped}; see the spec's Migration section."""
    found = found if isinstance(found, list) else []
    have = set(saved or [])
    moves: list[dict] = []
    dropped: list[dict] = []
    skipped: list[dict] = []
    for d in defs:
        if not d.get("legacy"):
            continue
        cands = []
        for order, lg in enumerate(d["legacy"]):
            f = next((x for x in found if _is_obj(x) and x.get("file") == lg["file"] and x.get("key") == lg["key"] and "value" in x), None)
            if f:
                cands.append({"from": {"file": lg["file"], "key": lg["key"]}, "value": f["value"], "savedAt": _str(f.get("savedAt")), "order": order})
        if not cands:
            continue
        if d["id"] in have:
            skipped.append({"id": d["id"], "why": "already-saved"})
            continue
        if d["ownerOnly"]:
            pick = next((c for c in cands if c["order"] == 0), None)
            dropped += [{"id": d["id"], "from": c["from"], "value": c["value"], "why": "owner-only-copy"} for c in cands if c is not pick]
            if not pick:
                skipped.append({"id": d["id"], "why": "owner-only-no-primary"})
                continue
        else:
            pick = cands[0]
            for c in cands:
                if c["savedAt"] > pick["savedAt"]:
                    pick = c
            dropped += [{"id": d["id"], "from": c["from"], "value": c["value"], "why": "older-copy"} for c in cands if c is not pick and not _same(c["value"], pick["value"])]
        if not check_value(d, pick["value"])["ok"]:
            skipped.append({"id": d["id"], "why": "invalid-value"})
            dropped.append({"id": d["id"], "from": pick["from"], "value": pick["value"], "why": "invalid-value"})
            continue
        moves.append({"id": d["id"], "value": pick["value"], "from": pick["from"], "savedAt": pick["savedAt"]})
    return {"moves": moves, "dropped": dropped, "skipped": skipped}


# ── the store ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def default_dir() -> Path:
    return data_store._roots()["data"] / NAMESPACE  # noqa: SLF001 — the console's own data root


class SettingsStore:
    """The store over data_store.py files. One record per key; writers in this process take one lock, so two saves of
    the same key both succeed and the later one is the value."""

    schema = SCHEMA

    def __init__(self, directory: str | Path | Callable[[], Path] | None = None, now: Callable[[], str] | None = None):
        self._dir = directory
        self._now = now or _now
        self._lock = threading.RLock()

    # records
    def dir(self) -> Path:
        d = self._dir
        return default_dir() if d is None else Path(d()) if callable(d) else Path(d)

    def _file(self, *parts: str) -> Path:
        return self.dir().joinpath(*parts[:-1], parts[-1] + ".json")

    def _read(self, *parts: str) -> Any:
        v = data_store.read_json(self._file(*parts), _MISSING)
        return v if _is_obj(v) else None

    def _write(self, data: dict[str, Any], *parts: str) -> None:
        data_store.write_json(self._file(*parts), data)

    def _remove(self, *parts: str) -> bool:
        return data_store.remove(self._file(*parts))

    def _names(self, *parts: str) -> list[str]:
        return sorted(f[:-5] for f in data_store.list_files(self.dir().joinpath(*parts)) if f.endswith(".json") and "/" not in f)

    def _defs(self, plugin: str) -> list[dict[str, Any]] | None:
        r = self._read("registry", plugin)
        return r["settings"] if r and isinstance(r.get("settings"), list) else None

    def _def(self, key: Any) -> dict[str, Any]:
        k = split_key(key)
        d = next((x for x in self._defs(k["plugin"]) or [] if x.get("id") == k["id"]), None)
        if not d:
            _fail("unknown_key", f'no plugin registered {k["key"]}', **k)
        return d

    @staticmethod
    def _may_register(actor: Any, what: str) -> dict[str, str]:
        a = actor_of(actor)
        if a["kind"] == "session":
            _fail("not_service", f"{what}: only a service or the owner writes the settings registry")
        return a

    # registry
    def register(self, plugin: Any, defs: Any, actor: Any = None) -> dict[str, Any]:
        p = _plug(plugin)
        a = self._may_register(actor, p)
        nxt = norm_registration(p, defs)
        with self._lock:
            cur = self._read("registry", p)
            before = cur["settings"] if cur and isinstance(cur.get("settings"), list) else []
            old = {d["id"]: d for d in before}
            for d in nxt:
                if (old.get(d["id"]) or {}).get("ownerOnly") is True and not d["ownerOnly"] and a["kind"] != "owner":
                    _fail("owner_only_lowered", f'{key_of(p, d["id"])} is owner-only: only the owner opens it', plugin=p, id=d["id"])
            ids = {d["id"] for d in nxt}
            diff: dict[str, Any] = {
                "added": [d["id"] for d in nxt if d["id"] not in old],
                "changed": [d["id"] for d in nxt if d["id"] in old and not _same(old[d["id"]], d)],
                "removed": [d["id"] for d in before if d["id"] not in ids],
            }
            diff["unchanged"] = bool(cur) and not (diff["added"] or diff["changed"] or diff["removed"])
            if not diff["unchanged"]:
                self._write({"$axf": "settings-registration@1", "plugin": p, "settings": nxt, "at": self._now(), "by": a["name"], "via": a["via"]}, "registry", p)
        return {"plugin": p, **diff}

    def unregister(self, plugin: Any, actor: Any = None) -> dict[str, Any]:
        p = _plug(plugin)
        self._may_register(actor, p)
        with self._lock:
            values = self._names("values", p)
            for sid in values:
                self._remove("values", p, sid)
            self._remove("migrations", p)
            had = self._remove("registry", p)
        return {"plugin": p, "registered": had, "removed": len(values)}

    def registry(self, plugin: Any = None) -> list[dict[str, Any]]:
        if plugin is not None:
            return self._defs(_plug(plugin)) or []
        out: list[dict[str, Any]] = []
        for p in self._names("registry"):
            out += self._defs(p) or []
        return out

    def plugins(self) -> list[str]:
        return [p for p in self._names("registry") if self._defs(p) is not None]

    # values
    def get(self, key: Any) -> dict[str, Any]:
        d = self._def(key)
        return resolve(d, self._read("values", d["plugin"], d["id"]))

    def all(self, plugin: Any = None, rule: Any = None) -> list[dict[str, Any]]:
        defs = [d for d in self.registry(plugin) if not rule or rule in d["rules"]]
        return sorted((resolve(d, self._read("values", d["plugin"], d["id"])) for d in defs), key=lambda v: v["key"])

    def set(self, key: Any, value: Any, actor: Any = None) -> dict[str, Any]:
        d = self._def(key)
        a = actor_of(actor)
        k = key_of(d["plugin"], d["id"])
        with self._lock:
            cur = self._read("values", d["plugin"], d["id"])
            verdict = check_write(d, a, value, resolve(d, cur)["value"])
            if not verdict["ok"]:
                _fail(verdict["code"], verdict["why"], key=k, plugin=d["plugin"], id=d["id"])
            if verdict["unchanged"]:
                return {**resolve(d, cur), "unchanged": True}
            record = {"$axf": "settings-value@1", "key": k, "plugin": d["plugin"], "id": d["id"], "value": value, "at": self._now(), "by": a["name"], "via": a["via"]}
            self._write(record, "values", d["plugin"], d["id"])
        return resolve(d, record)

    def reset(self, key: Any, actor: Any = None) -> dict[str, Any]:
        d = self._def(key)
        with self._lock:
            cur = self._read("values", d["plugin"], d["id"])
            verdict = check_write(d, actor, d["default"], resolve(d, cur)["value"])
            if not verdict["ok"]:
                _fail(verdict["code"], verdict["why"], key=key_of(d["plugin"], d["id"]), plugin=d["plugin"], id=d["id"])
            if cur and not verdict["unchanged"]:
                self._remove("values", d["plugin"], d["id"])
        return resolve(d, None)

    def migrate(self, plugin: Any, found: Any, actor: Any = None) -> dict[str, Any]:
        p = _plug(plugin)
        a = self._may_register(actor, p)
        with self._lock:
            defs = self._defs(p)
            if defs is None:
                _fail("unknown_key", f"{p} has registered no settings", plugin=p)
            plan = plan_migration(defs, found, self._names("values", p))
            at = self._now()
            for m in plan["moves"]:  # create only: the plan left out every key that already has a value, under the lock
                self._write({"$axf": "settings-value@1", "key": key_of(p, m["id"]), "plugin": p, "id": m["id"], "value": m["value"], "at": at,
                             "by": a["name"], "via": "migration", "migratedFrom": m["from"]}, "values", p, m["id"])
            report = {"$axf": "settings-migration@1", "plugin": p, "at": at, "by": a["name"], "moved": plan["moves"], "dropped": plan["dropped"], "skipped": plan["skipped"]}
            if plan["moves"] or plan["dropped"]:
                cur = self._read("migrations", p) or {}
                self._write({**report, "runs": (cur.get("runs") or 0) + 1}, "migrations", p)
        return report


_STORE = SettingsStore()


def store() -> SettingsStore:
    """The console's one settings store."""
    return _STORE


def registry_doc() -> dict[str, Any]:
    """The registry a schema file or a port mirrors (the same answer as the engine's `registry()`, less its namespace entry)."""
    return {"schema": SCHEMA, "version": VERSION, "frames": FRAMES, "namespace": NAMESPACE, "types": TYPES, "actors": ACTORS,
            "ownerVia": OWNER_VIA, "codes": CODES, "limits": LIMITS, "patterns": PATTERNS}


# ── the capability plugins use ────────────────────────────────────────────────────────────────────────────────────────

class SettingsService:
    """`axf.settings-store@1`: what a plugin gets from `plugin_services.get`. A plugin names its own folder and the
    store stamps its writes `svc:plugin:<folder>`: it can register and unregister only itself, and (being a service)
    can never change an owner-only key. A save on behalf of a console request goes through `set_for`, which takes the
    actor from the request (`request_actor`), never from the plugin."""

    schema = SCHEMA

    def __init__(self, target: SettingsStore | Callable[[], SettingsStore] = store, request_actor: Callable[[Any], dict[str, Any]] | None = None):
        self._target = target
        self.request_actor = request_actor

    @property
    def _s(self) -> SettingsStore:
        return self._target() if callable(self._target) else self._target

    @staticmethod
    def _actor(folder: Any) -> dict[str, str]:
        return {"kind": "service", "name": f"svc:plugin:{_plug(folder)}"}

    @staticmethod
    def _own(folder: Any, key: Any) -> None:
        if split_key(key)["plugin"] != _plug(folder):
            _fail("wrong_plugin", f"{key} is not a setting of {folder}", key=_str(key), plugin=_str(folder))

    def register(self, folder: str, definitions: list[dict[str, Any]]) -> dict[str, Any]:
        return self._s.register(folder, definitions, actor=self._actor(folder))

    def unregister(self, folder: str) -> dict[str, Any]:
        return self._s.unregister(folder, actor=self._actor(folder))

    def migrate(self, folder: str, found: list[dict[str, Any]]) -> dict[str, Any]:
        return self._s.migrate(folder, found, actor=self._actor(folder))

    def get(self, key: str) -> dict[str, Any]:
        return self._s.get(key)

    def value(self, key: str, default: Any = None) -> Any:
        """The value in force, or `default` when no plugin registered the key."""
        try:
            return self._s.get(key)["value"]
        except SettingsStoreError as e:
            if e.code in ("unknown_key", "invalid_key"):
                return default
            raise

    def all(self, plugin: str | None = None, rule: str | None = None) -> list[dict[str, Any]]:
        return self._s.all(plugin=plugin, rule=rule)

    def set(self, folder: str, key: str, value: Any) -> dict[str, Any]:
        """The plugin's own save of one of its own keys (a timer, a self-heal): refused on an owner-only key."""
        self._own(folder, key)
        return self._s.set(key, value, actor=self._actor(folder))

    def reset(self, folder: str, key: str) -> dict[str, Any]:
        self._own(folder, key)
        return self._s.reset(key, actor=self._actor(folder))

    def _request_actor(self, request: Any) -> dict[str, Any]:
        return self.request_actor(request) if self.request_actor else {"kind": "session"}

    def set_for(self, request: Any, key: str, value: Any) -> dict[str, Any]:
        """A save on behalf of a console request: the owner's own click may change an owner-only key."""
        return self._s.set(key, value, actor=self._request_actor(request))

    def reset_for(self, request: Any, key: str) -> dict[str, Any]:
        return self._s.reset(key, actor=self._request_actor(request))


def provide(folder: str, request_actor: Callable[[Any], dict[str, Any]] | None = None, target: SettingsStore | Callable[[], SettingsStore] = store) -> SettingsService:
    """Offer the store to plugins as `axf.settings-store@1`. `folder` is the provider plugin_services checks for
    "enabled": an installed plugin the caller names (this module names no plugin folder). While that plugin is
    disabled or removed, `plugin_services.get` answers None, like any capability."""
    import plugin_services  # noqa: PLC0415

    _plug(folder)

    svc = SettingsService(target, request_actor)
    plugin_services.provide(CAPABILITY, svc, folder)
    return svc


# ── boot sweep: what every plugin declares in its plugin.json ─────────────────────────────────────────────────────────

def declared(folder: Path, manifest: dict[str, Any] | None = None) -> list[Any] | None:
    """The settings a plugin declares: `"settings"` in its plugin.json, the list itself or the name of a JSON file in
    the plugin's folder holding the list (or `{ "settings": [...] }`). None = it declares none."""
    folder = Path(folder)
    m = manifest if manifest is not None else json.loads((folder / "plugin.json").read_text("utf-8"))
    decl = m.get("settings") if _is_obj(m) else None
    if decl is None:
        return None
    if isinstance(decl, str):
        f = (folder / decl).resolve()
        if folder.resolve() not in f.parents:
            _fail("invalid_definition", f"{folder.name}: settings file {decl!r} leaves the plugin's folder", plugin=folder.name)
        try:
            decl = json.loads(f.read_text("utf-8"))
        except (OSError, ValueError) as e:
            _fail("invalid_definition", f"{folder.name}: settings file {decl!r} is unreadable ({e})", plugin=folder.name)
        if _is_obj(decl):
            decl = decl.get("settings")
    if not isinstance(decl, list):
        _fail("invalid_definition", f"{folder.name}: \"settings\" is a list of settings or the name of a file holding one", plugin=folder.name)
    return decl


def sweep(plugins_dir: str | Path, target: SettingsStore | None = None, actor: dict[str, Any] | None = None,
          log: Callable[[str, str], Any] | None = None) -> dict[str, Any]:
    """Register every plugin's declared settings (boot; safe to run again: an unchanged registration writes nothing).
    A plugin that declares none keeps whatever it registered through the capability. One bad plugin never stops the
    rest. → {registered: [{plugin, added, changed, removed, unchanged}], skipped: [folder…], errors: [{plugin, code, message}]}"""
    s = target or store()
    a = actor or CONSOLE_SERVICE
    out: dict[str, Any] = {"$axf": "settings-sweep@1", "registered": [], "skipped": [], "errors": []}
    d = Path(plugins_dir)
    for folder in sorted(d.iterdir()) if d.is_dir() else []:
        if not folder.is_dir() or folder.name.startswith(("_", ".")) or not (folder / "plugin.json").is_file():
            continue
        try:
            defs = declared(folder)
            if defs is None:
                out["skipped"].append(folder.name)
                continue
            out["registered"].append(s.register(folder.name, defs, actor=a))
        except SettingsStoreError as e:
            out["errors"].append({"plugin": folder.name, "code": e.code, "message": str(e)})
        except (OSError, ValueError, data_store.DataStoreError) as e:
            out["errors"].append({"plugin": folder.name, "code": "unreadable", "message": str(e)})
    if log:
        changed = [r["plugin"] for r in out["registered"] if not r["unchanged"]]
        log("settings-store", f'{len(out["registered"])} plugin(s) registered ({len(changed)} changed), {len(out["errors"])} refused')
        for e in out["errors"]:
            log("settings-store", f'{e["plugin"]}: {e["code"]}: {e["message"]}')
    return out
