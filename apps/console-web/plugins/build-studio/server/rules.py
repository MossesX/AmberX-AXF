"""Build Studio's rules table (build-rules in Build Studio, Brett, Dec 12 2026: "I want to build the rules in a table."):
the rules every build reads. Pure functions over the store document; no I/O except reading the framework rules file
(store.py reads and writes the document).

**One list (pipeline-v1, Dec 17 2026):** the Rules tab manages the framework rules themselves. The framework's own rules
(framework/schemas/framework-rules.json, framework-rules@1: the shipped defaults and the checks CI runs for each) are
brought into this table whenever the store loads (`sync_framework`), each once; Brett's own rules sit in the same list.
A framework rule row carries `source: "framework"`, its `checks` (always the file's) and `edited` (the fields changed in
the console): a field nobody edited follows the file, an edited one keeps the console's value. A framework rule that was
deleted here stays deleted (its id is remembered in `rulesSeeded`); undo brings it back. The pipeline reads this list
and nothing else (`rules_for`).

The rules live in the same store document as the plans (plugins/build-studio/store.json), one row each in the axf-data
table `build_studio_rules`; their own undo list `ruleUndo` and the ids already brought in `rulesSeeded` sit in store_heads:

    rules: [ { id, title, text, why, appliesTo: [scope…], on, source ("framework" | ""), checks: [ci-checks id…],
               edited: [field…], createdAt, createdBy, updatedAt, updatedBy } ]

The list order is the rule order (1 = first in every brief). Scopes come from contract.json → ruleScopes ("all" = every
build; "ui", "app", "plugin", "server", "data", …); the list is open: any short slug is a scope, the contract only names
the known ones.

**One read function:** `rules_for(doc, scopes)` is what a build reads (only rules that are on, in order, for the build's
scopes). The pipeline gets them through it (pipeline.py `for_pipeline`), the capability build-studio@1 `rules(scopes)`
and the route `GET rules/brief`; nothing else copies the rules.

**One rules store (Dec 25 2026):** the framework's rules store belongs to the Rules plugin (built side by side, plan
p-9a3c1c05), which opens its door as the capability `rules@1` (`rules(scopes=None) -> [ {id, title, text, why?,
appliesTo?, on?} … ]`, in order). `source(doc)` is the one place that picks the list: the door when it is up and
answers rules, else this table, read only (reading never changes it). The two are never merged, and while the door is
up this table refuses edits (`writable`), so a build never runs with two lists. A build that would get no rules at all
is refused (`rules_for_build`).
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

import plugin_services

from . import model as M

SCOPES = M.CONTRACT["ruleScopes"]
SCOPE_IDS = [s["id"] for s in SCOPES]
ALL = "all"
SCOPE_RE = re.compile(r"^[a-z][a-z0-9-]{0,30}$")
UNDO_MAX = 30
RULE_FIELDS = ("title", "text", "why", "appliesTo", "on")
FROM_FILE = ("title", "text", "why", "appliesTo", "on")   # what a framework rule takes from the file until edited here

FRAMEWORK = "framework"
FRAMEWORK_BY = "framework-rules.json"
FRAMEWORK_AT = "2026-12-17T00:00:00.000Z"   # a framework rule's dates until someone edits it (the day the lists became one)
# Build Studio's own seed before the lists became one; its row becomes the framework rule of the same meaning.
OLD_SEED = {"r-every-action-is-a-command": "every-action-is-a-command"}


def framework_file() -> Path:
    """framework/schemas/framework-rules.json in this checkout (AXF_FRAMEWORK_RULES names another file, for tests)."""
    if os.environ.get("AXF_FRAMEWORK_RULES"):
        return Path(os.environ["AXF_FRAMEWORK_RULES"])
    root = os.environ.get("AXF_ROOT")
    if root and (Path(root) / "framework/schemas/framework-rules.json").is_file():
        return Path(root) / "framework/schemas/framework-rules.json"
    return Path(__file__).resolve().parents[5] / "framework/schemas/framework-rules.json"


def framework_rules() -> list[dict]:
    """The framework's rules as the file holds them, in order ([] when the file can't be read: nothing is brought in)."""
    try:
        doc = json.loads(framework_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [r for r in doc.get("rules") or [] if isinstance(r, dict) and isinstance(r.get("id"), str) and r["id"]]


def scopes_of(v: Any) -> list[str]:
    """A clean scope list: known or well-formed slugs, no repeats; `all` alone when it is named."""
    raw = v if isinstance(v, list) else [v] if isinstance(v, str) and v else []
    out: list[str] = []
    for s in raw:
        s = str(s).strip().lower()
        if s and SCOPE_RE.match(s) and s not in out:
            out.append(s)
    return [ALL] if ALL in out or not out else out


def norm_rule(r: dict) -> dict:
    at = r.get("createdAt") or M.now()
    return {**r, "id": r["id"] if isinstance(r.get("id"), str) and r["id"] else M.new_id("r"), "title": M._text(r.get("title"), M.TITLE_MAX) or "Untitled rule",
            "text": M._text(r.get("text")), "why": M._text(r.get("why"), 4000), "appliesTo": scopes_of(r.get("appliesTo")), "on": r.get("on") is not False,
            "source": FRAMEWORK if r.get("source") == FRAMEWORK else "", "checks": [str(c) for c in r.get("checks") or [] if isinstance(c, str) and c],
            "edited": [f for f in RULE_FIELDS if f in (r.get("edited") or [])],
            "createdAt": at, "createdBy": M._text(r.get("createdBy"), 120), "updatedAt": r.get("updatedAt") or at, "updatedBy": M._text(r.get("updatedBy"), 120)}


def normalize(doc: dict, src: dict) -> dict:
    """The rules part of a store document (store.json may predate the rules: nothing there = no rules yet)."""
    seen: set[str] = set()
    rules = []
    for r in src.get("rules") or []:
        if isinstance(r, dict) and isinstance(r.get("id"), str) and r["id"] not in seen:
            seen.add(r["id"])
            rules.append(norm_rule(r))
    doc["rules"] = rules
    doc["ruleUndo"] = [u for u in src.get("ruleUndo") or [] if isinstance(u, dict) and isinstance(u.get("rule"), dict)][-UNDO_MAX:]
    doc["rulesSeeded"] = [str(x) for x in src.get("rulesSeeded") or [] if isinstance(x, str)]
    sync_framework(doc)
    return doc


def _from_file(fr: dict, r: dict | None = None) -> dict:
    """A framework rule row: the file's fields, except the ones edited here (`r` = the row as it stands)."""
    base = {"title": fr.get("title"), "text": fr.get("text"), "why": fr.get("why"), "appliesTo": fr.get("appliesTo"), "on": fr.get("on") is not False}
    if r is None:
        return norm_rule({"id": fr["id"], **base, "source": FRAMEWORK, "checks": fr.get("checks") or [], "edited": [],
                          "createdAt": FRAMEWORK_AT, "createdBy": FRAMEWORK_BY, "updatedAt": FRAMEWORK_AT, "updatedBy": FRAMEWORK_BY})
    keep = set(r.get("edited") or [])
    return norm_rule({**r, **{k: v for k, v in base.items() if k not in keep}, "source": FRAMEWORK, "checks": fr.get("checks") or []})


def sync_framework(doc: dict, files: list[dict] | None = None) -> list[dict]:
    """Bring the framework rules into the list: a rule never brought in is added after the framework rule before it in
    the file (each once: a deleted one stays deleted), and a row already here takes the file's fields it hasn't edited
    (and always its checks). Returns the rows added."""
    fw = framework_rules() if files is None else files
    if not fw:
        return []
    ids = {r["id"] for r in fw}
    rules = doc["rules"]
    # Build Studio's old seed row becomes the framework rule (its on / off kept as an edit when it was turned off)
    for old, new in OLD_SEED.items():
        i = next((k for k, x in enumerate(rules) if x["id"] == old), None)
        if i is not None and new in ids and all(x["id"] != new for x in rules):
            r = rules[i]
            rules[i] = {**r, "id": new, "source": FRAMEWORK, "edited": [] if r.get("on") is not False else ["on"]}
            doc["rulesSeeded"] = [x for x in doc["rulesSeeded"] if x != old] + [old, new]
    added = []
    prev: str | None = None
    for fr in fw:
        k = next((n for n, x in enumerate(rules) if x["id"] == fr["id"]), None)
        if k is not None:
            if rules[k].get("source") == FRAMEWORK:
                rules[k] = _from_file(fr, rules[k])
        elif fr["id"] not in doc["rulesSeeded"]:
            at = next((n + 1 for n, x in enumerate(rules) if x["id"] == prev), 0) if prev else \
                next((n for n, x in enumerate(rules) if x.get("source") == FRAMEWORK), 0)
            r = _from_file(fr)
            rules.insert(at, r)
            added.append(r)
        if fr["id"] not in doc["rulesSeeded"]:
            doc["rulesSeeded"].append(fr["id"])
        if any(x["id"] == fr["id"] for x in rules):
            prev = fr["id"]
    return added


# ── finding a rule ────────────────────────────────────────────────────────────────────────────────────────────────────

def find(doc: dict, ref: Any) -> dict:
    """A rule by id, its number in the list (1 = first), or the words of its title."""
    r = M._text(ref, 400).strip()
    if not r:
        raise M.Refused("say which rule", "invalid")
    rules = doc["rules"]
    for x in rules:
        if x["id"] == r:
            return x
    if r.isdigit() and 1 <= int(r) <= len(rules):
        return rules[int(r) - 1]
    f = M._fold(r)
    exact = [x for x in rules if M._fold(x["title"]) == f]
    if exact:
        return exact[0]
    hits = [x for x in rules if f and all(w in M._fold(x["title"]) for w in f.split())]
    if hits:
        return sorted(hits, key=lambda x: len(x["title"]))[0]
    raise M.Refused(f"no rule {r!r}", "not_found")


def index_of(doc: dict, rule_id: str) -> int:
    return next(i for i, x in enumerate(doc["rules"]) if x["id"] == rule_id)


# ── changes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

def _check_scopes(v: Any) -> list[str]:
    raw = v if isinstance(v, list) else [v]
    bad = [str(s) for s in raw if not SCOPE_RE.match(str(s).strip().lower())]
    if bad:
        raise M.Refused(f"a scope is a short slug ({', '.join(SCOPE_IDS)} or a new one): not {', '.join(bad)}", "invalid")
    return scopes_of(raw)


def writable(doc: dict | None = None) -> None:
    """This table takes edits only while it is the rules store; once the Rules plugin's door is up it is read only."""
    if _door() is not None:
        raise M.Refused("the rules now live in the Rules plugin: change them there (this list is read only)", "conflict")


def add(doc: dict, title: Any, text: Any = "", *, why: Any = "", applies_to: Any = None, on: Any = True, index: Any = None, by: str = "",
        rule_id: str = "") -> dict:
    """A new rule (on unless `on` is false); `index` places it (default: the end, the last rule read)."""
    writable(doc)
    at = M.now()
    r = norm_rule({"id": rule_id or M.new_id("r"), "title": M._title(title), "text": M._text(text), "why": M._text(why, 4000),
                   "appliesTo": _check_scopes(applies_to) if applies_to not in (None, "", []) else [ALL], "on": on is not False,
                   "createdAt": at, "createdBy": by, "updatedAt": at, "updatedBy": by})
    if any(x["id"] == r["id"] for x in doc["rules"]):
        raise M.Refused(f"there is already a rule {r['id']!r}", "conflict")
    doc["rules"].insert(M._clamp(len(doc["rules"]) if index in (None, "", "end") else index, len(doc["rules"])), r)
    return r


def edit(doc: dict, ref: Any, patch: dict, by: str = "") -> dict:
    writable(doc)
    r = find(doc, ref)
    if not isinstance(patch, dict) or not patch:
        raise M.Refused("nothing to change", "invalid")
    bad = [k for k in patch if k not in RULE_FIELDS]
    if bad:
        raise M.Refused(f"a rule edit changes {', '.join(RULE_FIELDS)} (not {', '.join(bad)})", "invalid")
    if "title" in patch:
        r["title"] = M._title(patch["title"])
    if "text" in patch:
        r["text"] = M._text(patch["text"])
    if "why" in patch:
        r["why"] = M._text(patch["why"], 4000)
    if "appliesTo" in patch:
        r["appliesTo"] = _check_scopes(patch["appliesTo"])
    if "on" in patch:
        r["on"] = bool(patch["on"])
    if r.get("source") == FRAMEWORK:   # an edited field keeps the console's value when the file changes
        r["edited"] = [f for f in RULE_FIELDS if f in r.get("edited", []) or f in patch]
    r["updatedAt"], r["updatedBy"] = M.now(), M._text(by, 120)
    return r


def set_on(doc: dict, ref: Any, on: Any = None, by: str = "") -> dict:
    """Turn a rule on or off (no `on` flips it). Only rules that are on reach a build."""
    r = find(doc, ref)
    return edit(doc, r["id"], {"on": (not r["on"]) if on is None else bool(on)}, by)


def toggle_scope(doc: dict, ref: Any, scope: str, on: Any = None, by: str = "") -> dict:
    """Add or remove one scope (no `on` flips it). Removing the last one leaves `all`; adding `all` replaces the rest."""
    r = find(doc, ref)
    s = _check_scopes([scope])[0]
    cur = [x for x in r["appliesTo"] if x != ALL]
    has = s in r["appliesTo"]
    want = (not has) if on is None else bool(on)
    if s == ALL:
        nxt = [ALL] if want else (cur or [ALL])
    else:
        nxt = (cur + [s]) if want and not has else [x for x in cur if x != s] if not want else cur
    return edit(doc, r["id"], {"appliesTo": nxt or [ALL]}, by)


def move(doc: dict, ref: Any, index: Any = None, delta: Any = None) -> dict:
    """Reorder: to `index`, or one place by `delta` (-1 earlier, 1 later)."""
    writable(doc)
    r = find(doc, ref)
    i = index_of(doc, r["id"])
    doc["rules"].pop(i)
    j = i + int(delta) if delta not in (None, "") else M._clamp(index, len(doc["rules"]))
    doc["rules"].insert(max(0, min(j, len(doc["rules"]))), r)
    return r


def remove(doc: dict, ref: Any, by: str = "") -> dict:
    """Delete a rule; undo (rule-undo) brings it back where it was."""
    writable(doc)
    r = find(doc, ref)
    i = index_of(doc, r["id"])
    doc["rules"].pop(i)
    doc["ruleUndo"] = (doc["ruleUndo"] + [{"at": M.now(), "by": by, "index": i, "rule": r}])[-UNDO_MAX:]
    return r


def undo(doc: dict, by: str = "") -> dict:
    writable(doc)
    if not doc["ruleUndo"]:
        raise M.Refused("no deleted rule to bring back", "not_found")
    u = doc["ruleUndo"].pop()
    r = norm_rule(u["rule"])
    if any(x["id"] == r["id"] for x in doc["rules"]):
        r["id"] = M.new_id("r")
    r["updatedAt"], r["updatedBy"] = M.now(), M._text(by, 120)
    doc["rules"].insert(M._clamp(u.get("index"), len(doc["rules"])), r)
    return r


def seed(doc: dict, by: str = "build-studio seed") -> list[dict]:
    """Bring in the framework rules never brought in (framework/schemas/framework-rules.json). The store already does
    this on every load, so this answers what is new since; idempotent, and a deleted framework rule stays deleted."""
    return sync_framework(doc)


# ── the one read: what a build gets ───────────────────────────────────────────────────────────────────────────────────

DOOR = "rules@1"                        # the Rules plugin's door (the framework's one rules store)
TABLE_ID, DOOR_ID = "build-studio-table", "rules-plugin"


def _door() -> Any | None:
    """The Rules plugin's door when it is installed and on, else None."""
    d = plugin_services.get(DOOR)
    return d if d is not None and callable(getattr(d, "rules", None)) else None


def _door_rows() -> list[dict] | None:
    """The door's rules as rows of this table's shape, in its order; None when the door is down, fails or has none
    (then the table is read instead: never both)."""
    d = _door()
    if d is None:
        return None
    try:
        got = d.rules(None)
    except Exception:  # noqa: BLE001 — a broken door falls back to the table, it never leaves a build with no rules
        return None
    rows = [norm_rule({**r, "source": r.get("source") or ""}) for r in got or [] if isinstance(r, dict) and isinstance(r.get("id"), str) and r["id"]]
    return rows or None


def source(doc: dict) -> dict:
    """The one place that picks the rules list: `{id, label, readOnly, rules}`; the Rules plugin's door when it answers,
    else this table (read as it is, never changed by reading)."""
    rows = _door_rows()
    if rows is not None:
        return {"id": DOOR_ID, "label": "Rules plugin", "readOnly": True, "rules": rows}
    return {"id": TABLE_ID, "label": "Build Studio rules table", "readOnly": False, "rules": list(doc.get("rules") or [])}


def source_info(doc: dict) -> dict:
    """Which list builds read right now, for the page and the tools (no rows)."""
    s = source(doc)
    return {"id": s["id"], "label": s["label"], "readOnly": s["readOnly"], "count": len(s["rules"])}


def rules_for(doc: dict, scopes: Any = None) -> list[dict]:
    """The rules a build reads: only rules that are on, in order, that apply to every build (`all`) or to one of the
    build's scopes. A build with no scopes named can't be told apart, so it gets every rule that is on. The list comes
    from `source` (the Rules plugin's door, else this table)."""
    want = [s for s in scopes_of(scopes) if s != ALL] if scopes not in (None, "", []) else None
    out = []
    for n, r in enumerate(source(doc)["rules"], 1):
        if not r["on"]:
            continue
        if want is not None and ALL not in r["appliesTo"] and not set(r["appliesTo"]) & set(want):
            continue
        out.append({"id": r["id"], "n": n, "title": r["title"], "text": r["text"], "why": r["why"], "appliesTo": list(r["appliesTo"])})
    return out


def rules_for_build(doc: dict, scopes: Any = None) -> list[dict]:
    """`rules_for` for a build about to run: refused when the rules list has no rule that is on at all, so a build never
    runs with no rules."""
    if not any(r["on"] for r in source(doc)["rules"]):
        raise M.Refused("no rules are on: a build never runs without rules (turn one on in Rules)", "invalid")
    return rules_for(doc, scopes)


def brief(rules: list[dict]) -> str:
    """The rules as the text at the top of a step's brief."""
    if not rules:
        return ""
    lines = ["Rules every build follows (Build Studio → Rules; only rules that are on):"]
    lines += [f"{i}. {r['title']}: {r['text']}".rstrip(": ") for i, r in enumerate(rules, 1)]
    return "\n".join(lines)


def view(doc: dict, r: dict) -> dict:
    """A rule as the page and the tools show it: its number in the list and its scope labels."""
    labels = {s["id"]: s["label"] for s in SCOPES}
    return {**r, "order": index_of(doc, r["id"]) + 1, "scopeLabels": [labels.get(s, s) for s in r["appliesTo"]]}
