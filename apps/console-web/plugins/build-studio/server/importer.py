"""The one-time archive import (Brett, Dec 12 2026: "Bring everything to archive so Plan Studio starts empty").

Sources become archive rows (one per plan, one per old build), each with a fixed id (source set + the original id), so
running the import again adds nothing that is already there (idempotent):

  plan-tree@1 files   every item of kind `plan` → a `plan` row; its steps (and list items) in tree order become the
                      plan's steps, its notes / sections / lists fold into the plan's notes; a plan inside a plan is
                      its own row. Items under no plan → `step` rows (loose items). The raw items stay in item.source.
  builds store dump   the `builds` table of a pg_dump (COPY … FROM stdin) with its build_steps and build_notes → one
                      `build-record` row per build id (the newest copy when an id repeats). The whole record stays in
                      item.source.
"""
from __future__ import annotations

import gzip
import json
from pathlib import Path
from typing import Any, Iterable, Iterator

from . import model as M

STEP_KINDS = {"step", "item"}
CHUNK = 200


# ── plan-tree@1 ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _model(v: Any) -> str:
    m = str(v or "").strip().lower()
    return m if m in M.MODELS else ""


def plan_tree_rows(doc: dict, source_set: str, by: str = "import", reason: str = "") -> list[dict]:
    items = [i for i in (doc.get("items") or []) if isinstance(i, dict) and i.get("id")]
    by_id = {i["id"]: i for i in items}
    kids: dict[str | None, list[dict]] = {}
    for i in items:
        kids.setdefault(i.get("parent") if i.get("parent") in by_id else None, []).append(i)
    for v in kids.values():
        v.sort(key=lambda i: (i.get("order") if isinstance(i.get("order"), (int, float)) else 0))

    def path_of(i: dict) -> list[str]:
        out, p = [], by_id.get(i.get("parent"))
        while p:
            out.insert(0, str(p.get("title") or ""))
            p = by_id.get(p.get("parent"))
        return out

    def under(pid: str) -> Iterator[tuple[dict, int]]:
        """The plan's own items depth first, not crossing into a plan inside it."""
        def walk(x: str, depth: int):
            for c in kids.get(x, []):
                if c.get("kind") == "plan":
                    continue
                yield c, depth
                yield from walk(c["id"], depth + 1)
        yield from walk(pid, 0)

    rows = []
    for p in items:
        if p.get("kind") != "plan":
            continue
        steps, notes, raw = [], [], []
        for c, depth in under(p["id"]):
            raw.append(c)
            if c.get("kind") in STEP_KINDS:
                steps.append({"id": f"s-{c['id']}"[:60], "title": c.get("title") or "(untitled)", "text": c.get("body") or "", "done": bool(c.get("done")),
                              "model": _model(c.get("model")), "createdAt": c.get("createdAt") or "", "updatedAt": c.get("updatedAt") or ""})
            else:
                head = "#" * min(2 + depth, 6)
                notes.append(f"{head} {c.get('title') or c.get('kind')}\n\n{c.get('body') or ''}".rstrip())
        body = "\n\n".join([str(p.get("body") or "")] + notes).strip()
        item = M.norm_item({"id": f"p-{p['id']}"[:60], "title": p.get("title") or "(untitled plan)", "notes": body, "status": "planned",
                            "priority": p.get("priority") if p.get("priority") in M.PRIORITIES else "", "model": _model(p.get("model")),
                            "tags": p.get("tags") or [], "createdAt": p.get("createdAt") or "", "updatedAt": p.get("updatedAt") or "", "by": p.get("by") or "",
                            "steps": steps})
        item["source"] = {"set": source_set, "status": p.get("status") or "", "path": path_of(p), "plan": p, "items": raw}
        row = M.archive_row(item, kind="plan", source_set=source_set, by=by, reason=reason or "Archived by the Build Studio import (Dec 12 2026)",
                            row_id=M.archive_id(source_set, p["id"]))
        row["status"], row["sourceId"] = str(p.get("status") or ""), str(p["id"])
        rows.append(row)
    # loose items: a top-level root that isn't a plan and has no plan above it
    for r in kids.get(None, []):
        if r.get("kind") == "plan":
            continue
        sub = [r] + [c for c, _d in under(r["id"])]
        step = {"id": f"s-{r['id']}"[:60], "title": r.get("title") or "(untitled)", "text": "\n\n".join(f"{c.get('title')}\n{c.get('body') or ''}".strip() for c in sub),
                "done": bool(r.get("done")), "source": {"set": source_set, "items": sub}}
        row = M.archive_row(step, kind="step", source_set=source_set, by=by, reason="A loose item outside any plan (Build Studio import, Dec 12 2026)",
                            row_id=M.archive_id(source_set, r["id"]))
        row["status"], row["sourceId"] = str(r.get("status") or ""), str(r["id"])
        rows.append(row)
    return rows


# ── the builds store (pg_dump COPY blocks) ────────────────────────────────────────────────────────────────────────────

def _unescape(v: str) -> Any:
    if v == "\\N":
        return None
    out, i = [], 0
    while i < len(v):
        c = v[i]
        if c == "\\" and i + 1 < len(v):
            n = v[i + 1]
            out.append({"t": "\t", "n": "\n", "r": "\r", "\\": "\\", "b": "\b", "f": "\f", "v": "\v"}.get(n, n))
            i += 2
            continue
        out.append(c)
        i += 1
    return "".join(out)


def copy_blocks(lines: Iterable[str], tables: set[str]) -> dict[str, list[dict]]:
    """{ table: [ row dict ] } for the COPY blocks of the named tables in a plain pg_dump."""
    out: dict[str, list[dict]] = {}
    cur, cols = None, []
    for line in lines:
        line = line.rstrip("\n")
        if cur is None:
            if line.startswith("COPY "):
                name = line.split()[1].split(".")[-1]
                if name in tables:
                    cur, cols = name, [c.strip().strip('"') for c in line[line.index("(") + 1:line.index(")")].split(",")]
                    out[cur] = []
            continue
        if line == "\\.":
            cur = None
            continue
        out[cur].append(dict(zip(cols, (_unescape(v) for v in line.split("\t")))))
    return out


BUILD_COLS = {"id": "id", "title": "title", "status": "status", "category": "category", "kind": "kind", "source": "source", "branch": "branch", "pr": "pr",
              "priority": "priority", "created_at": "createdAt", "updated_at": "updatedAt", "built_at": "builtAt", "deleted": "deleted", "hidden": "hidden", "rev": "rev", "ord": "order"}
STEP_COLS = {"id": "id", "uid": "uid", "title": "title", "text": "text", "phase": "phase", "model": "model", "agent": "agent", "grp": "group", "done": "done", "skip": "skip",
             "done_at": "doneAt", "estimate": "estimate", "created_at": "createdAt", "updated_at": "updatedAt", "rev": "rev"}


def _typed(col: str, v: Any) -> Any:
    if v is None:
        return None
    if col in ("deleted", "hidden", "done", "skip"):
        return v == "t"
    if col in ("rev", "ord", "pos", "estimate"):
        try:
            return int(v)
        except ValueError:
            return v
    return v


def _row_doc(row: dict, colmap: dict[str, str]) -> dict:
    extra = row.get("extra")
    doc = json.loads(extra) if isinstance(extra, str) and extra else {}
    for col, key in colmap.items():
        v = _typed(col, row.get(col))
        if v is not None:
            doc[key] = v
    return doc


def builds_from_dump(path: str | Path) -> list[dict]:
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8") as f:
        t = copy_blocks(f, {"builds", "build_steps", "build_notes"})
    steps: dict[tuple, list] = {}
    for s in t.get("build_steps", []):
        steps.setdefault((s["section"], s["parent_rid"]), []).append((int(s["pos"]), _row_doc(s, STEP_COLS)))
    notes: dict[tuple, list] = {}
    for n in t.get("build_notes", []):
        notes.setdefault((n["section"], n["parent_rid"]), []).append((int(n["pos"]), _row_doc(n, {"at": "at", "text": "text"})))
    best: dict[str, dict] = {}
    for b in t.get("builds", []):
        doc = _row_doc(b, BUILD_COLS)
        k = (b["section"], b["rid"])
        doc["steps"] = [d for _p, d in sorted(steps.get(k, []), key=lambda x: x[0])]
        doc["notes"] = [d for _p, d in sorted(notes.get(k, []), key=lambda x: x[0])]
        bid = str(doc.get("id") or b["rid"])
        doc["id"] = bid
        if bid not in best or str(doc.get("updatedAt") or "") > str(best[bid].get("updatedAt") or ""):
            best[bid] = doc
    return list(best.values())


def build_rows(builds: list[dict], source_set: str, by: str = "import") -> list[dict]:
    rows = []
    for b in builds:
        steps = [{"id": f"s-{s.get('id') or n}"[:60], "title": s.get("title") or (s.get("text") or "")[:120] or f"Step {n + 1}", "text": s.get("text") or "",
                  "done": bool(s.get("done")), "model": _model(s.get("model")), "createdAt": s.get("createdAt") or "", "updatedAt": s.get("updatedAt") or ""}
                 for n, s in enumerate(b.get("steps") or []) if isinstance(s, dict)]
        item = M.norm_item({"id": f"p-{b['id']}"[:60], "title": b.get("title") or b["id"], "notes": b.get("detail") or "", "status": "planned",
                            "priority": b.get("priority") if b.get("priority") in M.PRIORITIES else "", "createdAt": b.get("createdAt") or "",
                            "updatedAt": b.get("updatedAt") or "", "steps": steps})
        item["source"] = {"set": source_set, "build": b}
        row = M.archive_row(item, kind="build-record", source_set=source_set, by=by, reason="An old build record (builds store backup, Dec 11 2026)",
                            row_id=M.archive_id(source_set, b["id"]))
        row["status"], row["sourceId"] = str(b.get("status") or ""), str(b["id"])
        rows.append(row)
    return rows


# ── running it ────────────────────────────────────────────────────────────────────────────────────────────────────────

def rows_for(source: dict) -> list[dict]:
    """{ set, path, format: plan-tree | builds-dump } → its archive rows."""
    fmt, path, sset = source.get("format"), source.get("path"), source.get("set")
    if not path or not sset:
        raise M.Refused("each source names a set and a path", "invalid")
    if fmt == "plan-tree":
        return plan_tree_rows(json.loads(Path(path).read_text("utf-8")), sset)
    if fmt == "builds-dump":
        return build_rows(builds_from_dump(path), sset)
    raise M.Refused(f"format is plan-tree or builds-dump, not {fmt!r}", "invalid")


def run(store, sources: list[dict], dry_run: bool = False) -> dict:
    """Write every source's rows that aren't in the archive yet. Answers the counts per set (made, already there)."""
    have = {r["id"] for r in store.archive_index()}
    report = []
    for src in sources:
        rows = rows_for(src)
        new = [r for r in rows if r["id"] not in have]
        by_kind: dict[str, int] = {}
        for r in rows:
            by_kind[r["kind"]] = by_kind.get(r["kind"], 0) + 1
        if not dry_run:
            for i in range(0, len(new), CHUNK):
                store.move(None, put=new[i:i + CHUNK])
            have |= {r["id"] for r in new}
        report.append({"set": src["set"], "path": src["path"], "rows": len(rows), "kinds": by_kind, "added": 0 if dry_run else len(new), "already": len(rows) - len(new)})
    return {"ok": True, "dryRun": dry_run, "sources": report}
