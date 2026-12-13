"""Build Studio's rules table (build-rules in Build Studio, Brett, Dec 12 2026: "I want to build the rules in a table."):
the few rules every build reads. Pure functions over the store document; no I/O (store.py reads and writes it).

The rules live in the same store document as the plans (plugins/build-studio/store.json), one row each in the axf-data
table `build_studio_rules`; their own undo list `ruleUndo` and the ids already seeded `rulesSeeded` sit in store_heads:

    rules: [ { id, title, text, why, appliesTo: [scope…], on, createdAt, createdBy, updatedAt, updatedBy } ]

The list order is the rule order (1 = first in every brief). Scopes come from contract.json → ruleScopes ("all" = every
build; "ui", "server", "data", …); the list is open: any short slug is a scope, the contract only names the known ones.

**One read function:** `rules_for(doc, scopes)` is what a build reads (only rules that are on, in order, for the build's
scopes). The pipeline gets them through it (pipeline.py `for_pipeline`), the capability build-studio@1 `rules(scopes)`
and the route `GET rules/brief`; nothing else copies the rules.
"""
from __future__ import annotations

import re
from typing import Any

from . import model as M

SCOPES = M.CONTRACT["ruleScopes"]
SCOPE_IDS = [s["id"] for s in SCOPES]
ALL = "all"
SCOPE_RE = re.compile(r"^[a-z][a-z0-9-]{0,30}$")
UNDO_MAX = 30
RULE_FIELDS = ("title", "text", "why", "appliesTo", "on")

# The one rule Build Studio seeds (Brett, Dec 12 2026); he adds the rest himself. A seeded id is remembered in
# `rulesSeeded`, so seeding again never brings back a rule he deleted.
SEED = [{
    "id": "r-every-action-is-a-command",
    "title": "Every action is a command",
    "text": ("Every action on every screen (buttons, right-click items, toolbar items, menu items, row actions) is registered "
             "as a console-control@1 command with an address, so it can be done by voice, REST and MCP, not only by tapping. "
             "A build that adds UI adds the commands with it."),
    "why": ("Brett, Dec 12 2026 (voice): every action reachable by voice, like Build Studio's right-click actions. "
            "CI: framework/cli/check-action-commands.mjs fails a menu or row action with no registered command."),
    "appliesTo": ["ui"],
}]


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
    return doc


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


def add(doc: dict, title: Any, text: Any = "", *, why: Any = "", applies_to: Any = None, on: Any = True, index: Any = None, by: str = "",
        rule_id: str = "") -> dict:
    """A new rule (on unless `on` is false); `index` places it (default: the end, the last rule read)."""
    at = M.now()
    r = norm_rule({"id": rule_id or M.new_id("r"), "title": M._title(title), "text": M._text(text), "why": M._text(why, 4000),
                   "appliesTo": _check_scopes(applies_to) if applies_to not in (None, "", []) else [ALL], "on": on is not False,
                   "createdAt": at, "createdBy": by, "updatedAt": at, "updatedBy": by})
    if any(x["id"] == r["id"] for x in doc["rules"]):
        raise M.Refused(f"there is already a rule {r['id']!r}", "conflict")
    doc["rules"].insert(M._clamp(len(doc["rules"]) if index in (None, "", "end") else index, len(doc["rules"])), r)
    return r


def edit(doc: dict, ref: Any, patch: dict, by: str = "") -> dict:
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
    r = find(doc, ref)
    i = index_of(doc, r["id"])
    doc["rules"].pop(i)
    j = i + int(delta) if delta not in (None, "") else M._clamp(index, len(doc["rules"]))
    doc["rules"].insert(max(0, min(j, len(doc["rules"]))), r)
    return r


def remove(doc: dict, ref: Any, by: str = "") -> dict:
    """Delete a rule; undo (rule-undo) brings it back where it was."""
    r = find(doc, ref)
    i = index_of(doc, r["id"])
    doc["rules"].pop(i)
    doc["ruleUndo"] = (doc["ruleUndo"] + [{"at": M.now(), "by": by, "index": i, "rule": r}])[-UNDO_MAX:]
    return r


def undo(doc: dict, by: str = "") -> dict:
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
    """Add the seed rules that were never seeded (idempotent: a second run adds nothing, and a seeded rule Brett deleted
    stays deleted)."""
    added = []
    for s in SEED:
        if s["id"] in doc["rulesSeeded"]:
            continue
        if not any(x["id"] == s["id"] for x in doc["rules"]):
            added.append(add(doc, s["title"], s["text"], why=s["why"], applies_to=s["appliesTo"], by=by, rule_id=s["id"]))
        doc["rulesSeeded"].append(s["id"])
    return added


# ── a Tester run's changes (PIPELINE.md 2c) ─────────────────────────────────────────────────────────────────────────────

TESTER_OPS = ("add", "edit", "remove")


def tester_change(doc: dict, body: dict, by: str = "tester") -> dict:
    """A Tester run adds, edits or removes a rule: {build, op: add | edit | remove, why, test, rule? (edit / remove: id,
    number or title words), title?, text?, appliesTo?, on?, index?, patch? (edit)}. Only while that build's Tester run is
    going, and always saying why and which test caused it: the rule keeps `cause` {by: tester, op, build, test, why, at}
    and its `why` gains the line, a removed rule keeps it in the undo list (rule-undo brings it back)."""
    if not isinstance(body, dict):
        raise M.Refused("a Tester rule change is an object", "invalid")
    op = body.get("op")
    if op not in TESTER_OPS:
        raise M.Refused(f"a Tester rule change is one of: {', '.join(TESTER_OPS)}", "invalid")
    it = M.tester_run_going(doc, body.get("build"))
    c = M.tester_cause(body)
    cause = {"by": "tester", "op": op, "build": it["id"], "test": c["test"], "why": c["why"], "at": M.now()}
    line = f"Tester ({it['id']}, {op}): {c['why']} Test: {c['test']}."
    if op == "add":
        r = add(doc, body.get("title"), body.get("text") or "", why=line, applies_to=body.get("appliesTo"), on=body.get("on", True),
                index=body.get("index"), by=by)
    elif op == "edit":
        patch = dict(body.get("patch") or {k: body[k] for k in ("title", "text", "appliesTo", "on") if k in body})
        if not patch:
            raise M.Refused("nothing to change", "invalid")
        cur = find(doc, body.get("rule"))
        patch["why"] = "\n".join(x for x in (str(patch.get("why") or cur["why"]).strip(), line) if x)
        r = edit(doc, cur["id"], patch, by)
    else:
        r = remove(doc, body.get("rule"), by)
        doc["ruleUndo"][-1]["cause"] = cause
    r["cause"] = cause
    M.tester_note(it, "rules", {"op": op, "rule": r["id"], "title": r["title"], "test": c["test"], "why": c["why"]})
    it["history"] = (it["history"] + [{"at": cause["at"], "by": by, "from": "tester", "to": "tester",
                                       "why": f"Tester {op} rule {r['title']!r}: {c['test']}"}])[-M.HISTORY_MAX:]
    M._touch(it)
    return r


# ── the one read: what a build gets ───────────────────────────────────────────────────────────────────────────────────

def rules_for(doc: dict, scopes: Any = None) -> list[dict]:
    """The rules a build reads: only rules that are on, in order, that apply to every build (`all`) or to one of the
    build's scopes. A build with no scopes named can't be told apart, so it gets every rule that is on."""
    want = [s for s in scopes_of(scopes) if s != ALL] if scopes not in (None, "", []) else None
    out = []
    for n, r in enumerate(doc["rules"], 1):
        if not r["on"]:
            continue
        if want is not None and ALL not in r["appliesTo"] and not set(r["appliesTo"]) & set(want):
            continue
        out.append({"id": r["id"], "n": n, "title": r["title"], "text": r["text"], "why": r["why"], "appliesTo": list(r["appliesTo"])})
    return out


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
