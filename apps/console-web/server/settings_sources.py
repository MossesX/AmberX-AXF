"""settings-sources@1 resolver: who owns a setting key, and may this store write it?

The Python twin of framework/core/settings-sources.mjs (same rules, same answers: both replay
framework/spec/fixtures/settings-sources.json). The registry is framework/schemas/settings-sources.json plus the
part each plugin ships as settings-sources.json in its own folder.

    owner_of(reg, key, store="")       the source that owns `key` (stored key, per-item key or alias), or None
    check_write(reg, key, store)       {ok, code, why, known, key, store, owner}; a write from a store that is not the
                                       key's owner is refused ('not_owner'), and so is a retired read alias ('alias')
    guard_write(reg, key, store)       the same, raising SettingsSourceError on a refusal
    resolve_key(reg, key, store="")    the one key to read and write instead
    registry()                         the loaded registry (cached per file mtimes)

`store` is the writer's module reference as the registry spells it (`framework/cli/build-limit.mjs`,
`plugin:build-orchestrator/pipeline.mjs`; a repo path under apps/console-web/plugins/ is the same thing).
A key no source names is not policed (known False).
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

SCHEMA = "settings-sources@1"
PLUGINS = "apps/console-web/plugins/"
ROOT = Path(__file__).resolve().parents[3]


class SettingsSourceError(Exception):
    def __init__(self, r: dict[str, Any]):
        super().__init__(r.get("why") or "refused")
        self.code = r.get("code") or ""
        self.owner = r.get("owner")
        self.key = r.get("key")
        self.store = r.get("store")


def _s(v: Any) -> str:
    return v if isinstance(v, str) else "" if v is None else str(v)


def store_ref(ref: Any) -> str:
    """One spelling for a store reference: `plugin:<folder>/<file>` for anything under the plugins folder."""
    s = re.sub(r"^\./", "", _s(ref).strip().replace("\\", "/"))
    return f"plugin:{s[len(PLUGINS):]}" if s.startswith(PLUGINS) else s


def same_store(a: Any, b: Any) -> bool:
    return bool(store_ref(a)) and store_ref(a) == store_ref(b)


def per_item_match(pattern: Any, key: Any) -> bool:
    p = _s(pattern)
    if not p:
        return False
    rx = "[^.]+".join(re.escape(x) for x in re.split(r"<[^>]+>", p))
    return re.fullmatch(rx, _s(key)) is not None


def owned_key(s: dict[str, Any]) -> str:
    """The name a source's key goes by outside its own file: `<scope>.<key>` when the store declares a scope (its key
    names are common words such as `enabled`), else the key itself."""
    st = s.get("store") or {}
    return f'{st["scope"]}.{_s(st.get("key"))}' if st.get("scope") else _s(st.get("key"))


def _owns(s: dict[str, Any], key: str) -> bool:
    st = s.get("store") or {}
    return bool(st) and (owned_key(s) == key or (not st.get("scope") and per_item_match(st.get("perItem"), key)))


def _distinct_name(key: str) -> bool:
    return "." in key or len(key) >= 9


def _sources(reg: Any) -> list[dict[str, Any]]:
    src = reg.get("sources") if isinstance(reg, dict) else None
    return [s for s in src if isinstance(s, dict)] if isinstance(src, list) else []


def owner_of(reg: Any, key: Any, store: Any = "") -> dict[str, Any] | None:
    k = _s(key)
    st = store_ref(store)
    sources = _sources(reg)
    for s in sources:
        if _owns(s, k):
            return {"source": s, "alias": None}
    for s in sources:
        for a in s.get("aliases") or []:
            if a.get("key") == k and (same_store(a.get("module"), st) if st else _distinct_name(k)):
                return {"source": s, "alias": a}
    if st and _distinct_name(k):
        for s in sources:
            for a in s.get("aliases") or []:
                if a.get("key") == k:
                    return {"source": s, "alias": a}
    # a scoped store owns every `<scope>.<key>` no source names one by one
    for sc in scopes_of(reg):
        scope = _s(sc.get("scope"))
        if k.startswith(f"{scope}.") and len(k) > len(scope) + 1:
            return {"source": {"id": f"scope:{scope}", "label": _s(sc.get("label")) or scope,
                               "store": {"file": _s(sc.get("file")), "key": k[len(scope) + 1:], "scope": scope, "module": sc.get("module")}}, "alias": None}
    return None


def scopes_of(reg: Any) -> list[dict[str, Any]]:
    """The registry's scopes, the usable ones: each names its scope and the module that owns it."""
    sc = reg.get("scopes") if isinstance(reg, dict) else None
    return [x for x in sc if isinstance(x, dict) and _s(x.get("scope")) and _s(x.get("module"))] if isinstance(sc, list) else []


def scope_of(reg: Any, file: Any, decl: str = "") -> str:
    """The scope a defaults table belongs to (`file` declares it, `decl` is its name), or '' for an unscoped store."""
    f = store_ref(file)
    for x in scopes_of(reg):
        if same_store(x.get("declaredIn") or x.get("module"), f) and (not x.get("decl") or x.get("decl") == decl):
            return _s(x.get("scope"))
    return ""


def _owner_view(s: dict[str, Any]) -> dict[str, str]:
    st = s.get("store") or {}
    return {"id": _s(s.get("id")), "label": _s(s.get("label")), "key": owned_key(s), "module": store_ref(st.get("module")), "file": _s(st.get("file"))}


def check_write(reg: Any, key: Any, store: Any = "") -> dict[str, Any]:
    k = _s(key)
    st = store_ref(store)
    hit = owner_of(reg, k, st)
    if not hit:
        return {"ok": True, "code": "", "why": "", "known": False, "key": k, "store": st, "owner": None}
    owner = _owner_view(hit["source"])
    if hit["alias"]:
        return {"ok": False, "code": "alias", "known": True, "key": k, "store": st, "owner": owner,
                "why": f'{k} is a retired read alias of "{owner["label"]}": its one true source is {owner["key"]} in {owner["module"]}; nothing stores {k} again'}
    if not same_store(owner["module"], st):
        return {"ok": False, "code": "not_owner", "known": True, "key": k, "store": st, "owner": owner,
                "why": f'{k} ("{owner["label"]}") is owned by {owner["module"]}: {st or "this store"} may read it, never write it'}
    return {"ok": True, "code": "", "why": "", "known": True, "key": k, "store": st, "owner": owner}


def guard_write(reg: Any, key: Any, store: Any = "") -> dict[str, Any]:
    r = check_write(reg, key, store)
    if not r["ok"]:
        raise SettingsSourceError(r)
    return r


def resolve_key(reg: Any, key: Any, store: Any = "") -> dict[str, Any]:
    hit = owner_of(reg, key, store)
    if not hit:
        return {"key": _s(key), "module": store_ref(store), "file": "", "alias": False, "known": False}
    st = hit["source"].get("store") or {}
    return {"key": owned_key(hit["source"]) if hit["alias"] else _s(key), "module": store_ref(st.get("module")), "file": _s(st.get("file")), "alias": bool(hit["alias"]), "known": True}


# ---------------------------------------------------------------------- the registry on disk

_cache: dict[str, Any] = {"sig": None, "reg": None}


def registry_files(root: Path = ROOT) -> list[Path]:
    out = [root / "framework" / "schemas" / "settings-sources.json"]
    plugins = root / PLUGINS
    if plugins.is_dir():
        out += sorted(p / "settings-sources.json" for p in plugins.iterdir() if p.is_dir() and not p.name.startswith("_") and (p / "settings-sources.json").is_file())
    return [f for f in out if f.is_file()]


def load_registry(root: Path = ROOT) -> dict[str, Any]:
    reg: dict[str, Any] = {"$axf": SCHEMA, "sources": [], "scopes": [], "files": []}
    for f in registry_files(root):
        try:
            doc = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        reg["sources"] += [s for s in doc.get("sources") or [] if isinstance(s, dict)]
        reg["scopes"] += [s for s in doc.get("scopes") or [] if isinstance(s, dict)]
        reg["files"].append(str(f.relative_to(root)))
    return reg


def registry(root: Path = ROOT) -> dict[str, Any]:
    """The registry, re-read when one of its files changed."""
    try:
        sig = tuple((str(f), f.stat().st_mtime_ns) for f in registry_files(root))
    except OSError:
        sig = None
    if sig is None or _cache["sig"] != sig or _cache["reg"] is None:
        _cache["reg"] = load_registry(root)
        _cache["sig"] = sig
    return _cache["reg"]
