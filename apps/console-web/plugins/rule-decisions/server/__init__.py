"""Rule decisions (server part, rule-decisions@1). Mounted at /api/plugins/rule-decisions/ (console token on every
route, 404 while the plugin is off). The record of the Tighten Up Watchdog review: one entry per rule, all 84 plus the
new rules and items the review added, kept or not. Read-only.

    GET /decisions          every entry in review order (summaries) + counts. Filters: q, decidedBy (Brett | Amber),
                            decisionType, kept (true | false), area, applied
    GET /decisions/{key}    one entry in full. key = entry id (rule-7), rule number (7), build rule id
                            (merge-queue-only) or watchdog setting (staleMin); plus the entries whose conflicts name it
    GET /log                what happened to the record, newest first (limit, default 100)

Data (data-store@1, the plugin's lifecycle dataDir):
    plugins/rule-decisions/decisions.json   the rule-decisions@1 document
    plugins/rule-decisions/log.jsonl        rule-decisions-log@1 lines { at, op, by, detail, count }

The seed asset (seed/decisions.json, filled from Plan Studio plan tighten-up-watchdog) is copied into the data folder by
install.mjs, or on the first read when the data file is missing (logged as op `seed`). A data file that cannot be read
answers from the seed (`source: seed`), never an error.

Capability axf.rule-decisions@1 (plugin_services): list(**filters), get(key), log(limit), the same answers as the routes,
for plugins that show or check the decisions without naming this folder.
"""
from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException

import data_store
import plugin_services

router = APIRouter()
FOLDER = "rule-decisions"
SCHEMA = "rule-decisions@1"
LOG_SCHEMA = "rule-decisions-log@1"
SERVICE = "axf.rule-decisions@1"
SEED = Path(__file__).resolve().parent.parent / "seed" / "decisions.json"
DATA_FILE = "decisions.json"
LOG_FILE = "log.jsonl"
LOG_MAX = 500
DECISION_TYPES = ("keep", "keep-enforce", "keep-add", "change", "delete", "merge", "new")
DECIDERS = ("Brett", "Amber")
AREAS = ("watchdog", "lander", "build-rules", "watchdog-settings", "builds-store")
APPLIED = ("in-force", "switched-off", "merged", "reworded", "left-on", "partly", "support-build")
SUMMARY = ("id", "number", "kind", "area", "ruleId", "setting", "rule", "decision", "decisionType", "kept", "mergedInto",
           "takesIn", "decidedBy", "confirmedBy")
_seed_lock = threading.Lock()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _valid(doc: Any) -> bool:
    return isinstance(doc, dict) and doc.get("$axf") == SCHEMA and isinstance(doc.get("entries"), list)


def _seed_doc() -> dict[str, Any]:
    return json.loads(SEED.read_text("utf-8"))


def append_log(op: str, by: str, detail: str, count: int | None = None) -> dict[str, Any]:
    line = {"$axf": LOG_SCHEMA, "at": _now(), "op": op, "by": by, "detail": detail[:500]}
    if count is not None:
        line["count"] = count
    data_store.plugin(FOLDER).append_jsonl(LOG_FILE, line)
    return line


def load() -> tuple[dict[str, Any], str]:
    """The document and where it came from: `data` (the data folder) or `seed` (the asset, data missing or unreadable).
    A missing data file is filled from the seed once, through the data layer, and logged."""
    store = data_store.plugin(FOLDER)
    try:
        doc = store.read_json(DATA_FILE, None)
    except Exception:  # noqa: BLE001 — an unreachable store answers from the seed
        return _seed_doc(), "seed"
    if _valid(doc):
        return doc, "data"
    seed = _seed_doc()
    if doc is None:
        with _seed_lock:
            try:
                if not data_store.exists(store.path(DATA_FILE)):  # missing, not unreadable: never overwrite a record
                    store.write_json(DATA_FILE, seed, indent=1, ensure_ascii=False)
                    append_log("seed", "rule-decisions server", f"data file was missing: filled from seed/decisions.json ({seed.get('seededFrom', '')})", len(seed["entries"]))
                    return seed, "data"
            except Exception:  # noqa: BLE001 — read-only store: the seed still answers
                pass
    return seed, "seed"


def _bool(v: Any) -> bool | None:
    if isinstance(v, bool) or v is None:
        return v
    s = str(v).strip().lower()
    return True if s in ("true", "1", "yes", "on") else False if s in ("false", "0", "no", "off") else None


def _summary(e: dict[str, Any]) -> dict[str, Any]:
    out = {k: e.get(k) for k in SUMMARY}
    out["conflictsWith"] = [c.get("with") for c in e.get("conflicts") or []]
    out["applied"] = (e.get("applied") or {}).get("state")
    return out


def _text(e: dict[str, Any]) -> str:
    parts = [e.get("id"), e.get("ruleId"), e.get("setting"), e.get("rule"), e.get("decision"), e.get("behind"), e.get("whyKept")]
    parts += [f"{c.get('explained', '')} {c.get('settled', '')}" for c in e.get("conflicts") or []]
    return " ".join(str(p) for p in parts if p).lower()


def list_decisions(q: str = "", decidedBy: str = "", decisionType: str = "", kept: Any = None, area: str = "", applied: str = "") -> dict[str, Any]:
    doc, source = load()
    entries = doc["entries"]
    want_kept = _bool(kept)
    words = [w for w in (q or "").lower().split() if w]
    rows = [e for e in entries
            if (not decidedBy or str(e.get("decidedBy", "")).lower() == decidedBy.lower())
            and (not decisionType or e.get("decisionType") == decisionType)
            and (want_kept is None or bool(e.get("kept")) == want_kept)
            and (not area or e.get("area") == area)
            and (not applied or (e.get("applied") or {}).get("state") == applied)
            and all(w in _text(e) for w in words)]

    def tally(key: Any) -> dict[str, int]:
        out: dict[str, int] = {}
        for e in entries:
            k = str(key(e))
            out[k] = out.get(k, 0) + 1
        return out

    counts = {"total": len(entries), "shown": len(rows), "kept": sum(1 for e in entries if e.get("kept")), "notKept": sum(1 for e in entries if not e.get("kept")),
              "rules": sum(1 for e in entries if e.get("number") is not None), "added": sum(1 for e in entries if e.get("number") is None),
              "byType": tally(lambda e: e.get("decisionType")), "byDecider": tally(lambda e: e.get("decidedBy")), "byApplied": tally(lambda e: (e.get("applied") or {}).get("state"))}
    return {"ok": True, "$axf": SCHEMA, "source": source, "rev": doc.get("rev"), "review": doc.get("review"), "seededAt": doc.get("seededAt"),
            "counts": counts, "entries": [_summary(e) for e in rows]}


def find(entries: list[dict[str, Any]], key: str) -> dict[str, Any] | None:
    k = (key or "").strip()
    if not k:
        return None
    if k.isdigit():
        k = f"rule-{int(k)}"
    low = k.lower()
    for field in ("id", "ruleId", "setting", "planItem"):
        for e in entries:
            v = e.get(field)
            if isinstance(v, str) and v.lower() == low:
                return e
    return None


def get_decision(key: str) -> dict[str, Any] | None:
    doc, source = load()
    e = find(doc["entries"], key)
    if e is None:
        return None
    named_by = [{"id": o["id"], "explained": c.get("explained"), "settled": c.get("settled")}
                for o in doc["entries"] for c in o.get("conflicts") or [] if c.get("with") == e["id"]]
    return {"ok": True, "source": source, "entry": e, "conflictedBy": named_by}


def read_log(limit: int = 100) -> dict[str, Any]:
    limit = max(1, min(int(limit or 100), LOG_MAX))
    try:
        raw = data_store.plugin(FOLDER).read_text(LOG_FILE, "")
    except Exception:  # noqa: BLE001
        raw = ""
    lines = []
    for ln in (raw or "").splitlines():
        try:
            v = json.loads(ln)
        except json.JSONDecodeError:
            continue
        if isinstance(v, dict):
            lines.append(v)
    return {"ok": True, "entries": list(reversed(lines))[:limit]}


@router.get("/decisions")
def decisions(q: str = "", decidedBy: str = "", decisionType: str = "", kept: str = "", area: str = "", applied: str = "") -> dict[str, Any]:
    if decidedBy and decidedBy.lower() not in (d.lower() for d in DECIDERS):
        raise HTTPException(400, f"decidedBy must be one of {', '.join(DECIDERS)}")
    if decisionType and decisionType not in DECISION_TYPES:
        raise HTTPException(400, f"decisionType must be one of {', '.join(DECISION_TYPES)}")
    if area and area not in AREAS:
        raise HTTPException(400, f"area must be one of {', '.join(AREAS)}")
    if applied and applied not in APPLIED:
        raise HTTPException(400, f"applied must be one of {', '.join(APPLIED)}")
    if kept and _bool(kept) is None:
        raise HTTPException(400, "kept must be true or false")
    return list_decisions(q=q, decidedBy=decidedBy, decisionType=decisionType, kept=kept or None, area=area, applied=applied)


@router.get("/decisions/{key}")
def decision(key: str) -> dict[str, Any]:
    r = get_decision(key)
    if r is None:
        raise HTTPException(404, f"no rule decision for {key[:80]!r} (use an entry id, a rule number, a build rule id or a watchdog setting)")
    return r


@router.get("/log")
def log(limit: int = 100) -> dict[str, Any]:
    if limit < 1 or limit > LOG_MAX:
        raise HTTPException(400, f"limit must be 1 to {LOG_MAX}")
    return read_log(limit)


class Service:
    """axf.rule-decisions@1: the routes' answers for other plugins' server parts."""

    def list(self, **filters: Any) -> dict[str, Any]:
        return list_decisions(**filters)

    def get(self, key: str) -> dict[str, Any] | None:
        return get_decision(key)

    def log(self, limit: int = 100) -> dict[str, Any]:
        return read_log(limit)


plugin_services.provide(SERVICE, Service(), FOLDER)
