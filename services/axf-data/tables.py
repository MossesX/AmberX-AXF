"""Domain tables for the Postgres engine (pg.py): the documents the console keeps become rows.

A data-store@1 key is still the unit the API speaks (one record, one etag); what changes is the storage. Three shapes:

  DocTable     a document whose arrays are rows: the builds store (`builds` + `build_steps` + `build_notes`), UI Review
               items (`ui_review_items`), the console-control inventory (`control_targets` + `control_tabs`). The fields
               that are not rows (rev, rules, groups, counts…) sit in `store_heads`; each row lifts the columns worth
               querying and keeps the rest in `extra` (JSONB) so the document comes back exactly as it went in.
               A list with a `key` (the builds list: `id`) is keyed by that field: a build is one row for its whole life
               (`rid` = its id, `pos` keeps the array order), its steps and notes are child rows under its id, and the
               row can be locked and rewritten on its own (`patch`, data-patch@1) without touching the other builds.
  RecordTable  one row per key: settings documents (`settings`), planner items (`planner_items`), and the one table
               `build_items` (build-item@1): a Plan Studio plan and a build are the same row, moved along by `status`
               (plan → pending → queued → building → built → landed), each row in one build store `profile`.
  NotesTable   Brett's notes: Markdown text in a `notes` row instead of an opaque blob.
  mirror       a SQLite file the console uploads (blob-sqlite: the Shipped features ledger, the Chat viewer db) is
               exploded into `<prefix>_<table>` rows, one PG table per SQLite table, full refresh, counts checked.

Lifted columns are typed. A value that does not fit its column's type (a PR number stored as "" in one build and 705 in
another) stays in `extra`, and the column is NULL: nothing is coerced, nothing is lost.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import tempfile
from dataclasses import dataclass, field
from typing import Any

try:
    from psycopg import errors as pg_errors
    from psycopg.types.json import Jsonb
except ModuleNotFoundError:  # SQLite engine: the table specs load without the Postgres driver; only Postgres writes use these
    pg_errors = Jsonb = None

from store import canonical, sha

# ── column lifting ────────────────────────────────────────────────────────────────────────────────────────────────────

PG_TYPES = {'text': 'TEXT', 'int': 'BIGINT', 'bool': 'BOOLEAN', 'num': 'DOUBLE PRECISION'}


@dataclass(frozen=True)
class Col:
    name: str          # column
    key: str = ''      # JSON key (default: the column name)
    type: str = 'text'

    @property
    def json_key(self) -> str:
        return self.key or self.name

    def fits(self, v: Any) -> bool:
        if self.type == 'text':
            return isinstance(v, str)
        if self.type == 'bool':
            return isinstance(v, bool)
        if self.type == 'int':
            return isinstance(v, int) and not isinstance(v, bool) and -(2 ** 63) <= v < 2 ** 63
        if self.type == 'num':
            return isinstance(v, (int, float)) and not isinstance(v, bool)
        return False


def lift(doc: dict, cols: list[Col]) -> tuple[dict, dict]:
    """(column values, extra): a column is NULL and the value stays in extra when it does not fit."""
    vals, extra = {}, dict(doc)
    for c in cols:
        v = doc.get(c.json_key, _MISSING)
        if v is not _MISSING and c.fits(v):
            vals[c.name] = v
            extra.pop(c.json_key)
        else:
            vals[c.name] = None
    return vals, extra


def unlift(row: dict, cols: list[Col], extra: dict | None) -> dict:
    doc = dict(extra or {})
    for c in cols:
        if row.get(c.name) is not None:
            doc[c.json_key] = row[c.name]
    return doc


_MISSING = object()


def _ddl_cols(cols: list[Col]) -> str:
    return ''.join(f', "{c.name}" {PG_TYPES[c.type]}' for c in cols)


# ── the column sets ──────────────────────────────────────────────────────────────────────────────────────────────────

BUILD_COLS = [Col('id'), Col('title'), Col('status'), Col('category'), Col('kind'), Col('source'), Col('branch'), Col('pr'),
              Col('priority'), Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt'), Col('built_at', 'builtAt'),
              Col('deleted', type='bool'), Col('hidden', type='bool'), Col('rev', type='int'), Col('ord', 'order', 'int')]
STEP_COLS = [Col('id'), Col('uid'), Col('title'), Col('text'), Col('phase'), Col('model'), Col('agent'), Col('grp', 'group'),
             Col('done', type='bool'), Col('skip', type='bool'), Col('done_at', 'doneAt'), Col('estimate', type='int'),
             Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt'), Col('rev', type='int')]
UI_COLS = [Col('id'), Col('kind'), Col('name'), Col('app'), Col('screen'), Col('grp', 'group'), Col('sect', 'section'), Col('status'),
           Col('build'), Col('branch'), Col('viewport'), Col('source'), Col('submitted_by', 'submittedBy'),
           Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt')]
CTRL_COLS = [Col('address'), Col('id'), Col('label'), Col('icon'), Col('plugin'), Col('source'), Col('nav'), Col('view'),
             Col('parent'), Col('kind'), Col('sect', 'section'), Col('file'), Col('line', type='int'), Col('dynamic', type='bool')]
TAB_COLS = [Col('address'), Col('value'), Col('label')]
SETTINGS_COLS = [Col('schema', '$axf')]
PLAN_COLS = [Col('schema', '$axf'), Col('id'), Col('title'), Col('status'), Col('priority'), Col('category'), Col('profile'),
             Col('project'), Col('owner'), Col('target_date', 'targetDate'), Col('created_by', 'createdBy'),
             Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt'), Col('version', type='int')]


@dataclass(frozen=True)
class ListSpec:
    table: str
    cols: list[Col]
    section: str = ''                      # rows of several lists share one table (control_targets)
    child: tuple[str, str, list[Col]] | None = None   # (json key, table, cols): one child list, rows keyed by position
    key: str = ''                          # the item field that names a row (builds: `id`): rows keyed by it, patchable
    children: tuple = ()                   # (json key, table, cols)…: child lists of a keyed row (steps, notes)

    @property
    def kids(self) -> tuple:
        return tuple(self.children) + ((self.child,) if self.child else ())

    @property
    def parent_col(self) -> str:
        return 'parent_rid' if self.key else 'parent_pos'


TABLES_VERSION = 4   # meta.tables_version: 2 = keyed rows (rid) for lists with a key, children_lifted JSONB, build_notes;
                     # 3 = ItemsTable / MediaTable: plan, profiles, projects, plan media, Plan Studio (backfilled on connect)
                     # 4 = build_items: plans and builds in one table (build-item@1), build store profiles


def _rid(item: dict, spec: ListSpec, pos: int) -> str:
    v = item.get(spec.key)
    return v if isinstance(v, str) and v else f'#{pos}'


# ── DocTable ─────────────────────────────────────────────────────────────────────────────────────────────────────────

class DocTable:
    def __init__(self, name: str, ns: str, path: str, lists: dict[str, ListSpec], holds: str):
        self.name, self.ns, self.path, self.lists, self.holds = name, ns, path, lists, holds

    def match(self, ns: str, path: str, kind: str, content_type: str, body: bytes) -> bool:
        return kind == 'record' and ns == self.ns and path == self.path

    def _head(self, cur, ns: str, path: str, head, lifted: list) -> None:
        cur.execute('INSERT INTO store_heads (ns, path, head, lists) VALUES (%s, %s, %s, %s) ON CONFLICT (ns, path) DO UPDATE SET head=EXCLUDED.head, lists=EXCLUDED.lists',
                    (ns, path, Jsonb(head, dumps=canonical), Jsonb(lifted)))

    def write(self, cur, ns: str, path: str, body: bytes) -> None:
        doc = json.loads(body.decode('utf-8'))
        if not isinstance(doc, dict):
            self._head(cur, ns, path, doc, [])
            self._clear_rows(cur)
            return
        head, lifted = dict(doc), []
        for key, spec in self.lists.items():
            items = doc.get(key, _MISSING)
            if isinstance(items, list) and all(isinstance(i, dict) for i in items):
                lifted.append(key)
                head.pop(key)
                self._write_list(cur, spec, items)
            else:
                self._write_list(cur, spec, [])
        self._head(cur, ns, path, head, lifted)

    # ── rows ──
    def _write_kids(self, cur, spec: ListSpec, parent, item: dict, extra: dict) -> dict | None:
        """Child rows of one item (steps, notes…): replaced whole. Returns which child keys were lifted (None: no children)."""
        if not spec.kids:
            return None
        lifted: dict = {}
        for ckey, ctable, ccols in spec.kids:
            kids = item.get(ckey, _MISSING)
            cur.execute(f'DELETE FROM "{ctable}" WHERE section=%s AND {spec.parent_col}=%s', (spec.section, parent))
            if isinstance(kids, list) and all(isinstance(k, dict) for k in kids):
                lifted[ckey] = True
                extra.pop(ckey, None)
                names = ', '.join(f'"{c.name}"' for c in ccols)
                rows = []
                for cpos, kid in enumerate(kids):
                    cv, cx = lift(kid, ccols)
                    rows.append((spec.section, parent, cpos, *[cv[c.name] for c in ccols], Jsonb(cx, dumps=canonical)))
                if rows:
                    cur.executemany(f'INSERT INTO "{ctable}" (section, {spec.parent_col}, pos{", " + names if names else ""}, extra) VALUES (%s, %s, %s{", %s" * len(ccols)}, %s)', rows)
            elif kids is not _MISSING:
                lifted[ckey] = False
        return lifted or None

    def _upsert_row(self, cur, spec: ListSpec, pos: int, item: dict, h: str, rid: str = '') -> None:
        vals, extra = lift(item, spec.cols)
        parent = (rid or _rid(item, spec, pos)) if spec.key else pos
        lifted = self._write_kids(cur, spec, parent, item, extra)
        names = ', '.join(f'"{c.name}"' for c in spec.cols)
        sets = ', '.join(f'"{c.name}"=EXCLUDED."{c.name}"' for c in spec.cols)
        if spec.key:
            cur.execute(f'INSERT INTO "{spec.table}" (section, rid, pos{", " + names if names else ""}, extra, doc_hash, children_lifted) VALUES (%s, %s, %s{", %s" * len(spec.cols)}, %s, %s, %s) '
                        f'ON CONFLICT (section, rid) DO UPDATE SET pos=EXCLUDED.pos, {sets + ", " if sets else ""}extra=EXCLUDED.extra, doc_hash=EXCLUDED.doc_hash, children_lifted=EXCLUDED.children_lifted',
                        (spec.section, parent, pos, *[vals[c.name] for c in spec.cols], Jsonb(extra, dumps=canonical), h, Jsonb(lifted) if lifted is not None else None))
        else:
            cur.execute(f'INSERT INTO "{spec.table}" (section, pos{", " + names if names else ""}, extra, doc_hash, children_lifted) VALUES (%s, %s{", %s" * len(spec.cols)}, %s, %s, %s) '
                        f'ON CONFLICT (section, pos) DO UPDATE SET {sets + ", " if sets else ""}extra=EXCLUDED.extra, doc_hash=EXCLUDED.doc_hash, children_lifted=EXCLUDED.children_lifted',
                        (spec.section, pos, *[vals[c.name] for c in spec.cols], Jsonb(extra, dumps=canonical), h, Jsonb(lifted) if lifted is not None else None))

    def _write_list(self, cur, spec: ListSpec, items: list[dict]) -> None:
        if spec.key:
            cur.execute(f'SELECT rid, pos, doc_hash FROM "{spec.table}" WHERE section=%s', (spec.section,))
            have = {r['rid']: (r['pos'], r['doc_hash']) for r in cur.fetchall()}
            seen = set()
            for pos, item in enumerate(items):
                rid = _rid(item, spec, pos)
                if rid in seen:                     # a repeated key: the later copy is kept by position, like an unkeyed row
                    rid = f'#{pos}'
                seen.add(rid)
                h = sha(canonical(item).encode('utf-8'))[:32]
                if have.get(rid) == (pos, h):
                    continue
                if rid in have and have[rid][1] == h:
                    cur.execute(f'UPDATE "{spec.table}" SET pos=%s WHERE section=%s AND rid=%s', (pos, spec.section, rid))
                    continue
                self._upsert_row(cur, spec, pos, item, h, rid)
            gone = [rid for rid in have if rid not in seen]
            if gone:
                for _ckey, ctable, _ccols in spec.kids:
                    cur.execute(f'DELETE FROM "{ctable}" WHERE section=%s AND parent_rid = ANY(%s)', (spec.section, gone))
                cur.execute(f'DELETE FROM "{spec.table}" WHERE section=%s AND rid = ANY(%s)', (spec.section, gone))
            return
        cur.execute(f'SELECT pos, doc_hash FROM "{spec.table}" WHERE section=%s', (spec.section,))
        have = {r['pos']: r['doc_hash'] for r in cur.fetchall()}
        for pos, item in enumerate(items):
            h = sha(canonical(item).encode('utf-8'))[:32]
            if have.get(pos) == h:
                continue
            self._upsert_row(cur, spec, pos, item, h)
        for _ckey, ctable, _ccols in spec.kids:
            cur.execute(f'DELETE FROM "{ctable}" WHERE section=%s AND parent_pos >= %s', (spec.section, len(items)))
        cur.execute(f'DELETE FROM "{spec.table}" WHERE section=%s AND pos >= %s', (spec.section, len(items)))

    def read(self, cur, ns: str, path: str) -> bytes | None:
        cur.execute('SELECT head, lists FROM store_heads WHERE ns=%s AND path=%s', (ns, path))
        r = cur.fetchone()
        if not r:
            return None
        doc = r['head']
        if not isinstance(doc, dict):
            return canonical(doc).encode('utf-8')
        for key in r['lists']:
            doc[key] = self._read_list(cur, self.lists[key])
        return canonical(doc).encode('utf-8')

    def _read_list(self, cur, spec: ListSpec) -> list[dict]:
        kids: dict[str, dict] = {}
        for ckey, ctable, ccols in spec.kids:
            cur.execute(f'SELECT * FROM "{ctable}" WHERE section=%s ORDER BY {spec.parent_col}, pos', (spec.section,))
            for row in cur.fetchall():
                kids.setdefault(ckey, {}).setdefault(row[spec.parent_col], []).append(unlift(row, ccols, row['extra']))
        cur.execute(f'SELECT * FROM "{spec.table}" WHERE section=%s ORDER BY pos', (spec.section,))
        out = []
        for row in cur.fetchall():
            item = unlift(row, spec.cols, row['extra'])
            lifted = row.get('children_lifted') or {}
            parent = row['rid'] if spec.key else row['pos']
            for ckey, _ctable, _ccols in spec.kids:
                if lifted.get(ckey):
                    item[ckey] = kids.get(ckey, {}).get(parent, [])
            out.append(item)
        return out

    def _clear_rows(self, cur) -> None:
        for spec in self.lists.values():
            for _ckey, ctable, _ccols in spec.kids:
                cur.execute(f'DELETE FROM "{ctable}" WHERE section=%s', (spec.section,))
            cur.execute(f'DELETE FROM "{spec.table}" WHERE section=%s', (spec.section,))

    def delete(self, cur, ns: str, path: str) -> None:
        self._clear_rows(cur)
        cur.execute('DELETE FROM store_heads WHERE ns=%s AND path=%s', (ns, path))

    # ── patch (data-patch@1): some rows of a keyed list, the head, in one transaction, the other rows untouched ──
    def patchable(self) -> dict[str, ListSpec]:
        return {k: s for k, s in self.lists.items() if s.key}

    def lock_rows(self, cur, spec: ListSpec, rids: list[str]) -> dict[str, dict]:
        """`SELECT … FOR UPDATE` on the named rows: the row-level lock. Returns rid → { pos, rev } of the rows that exist."""
        if not rids:
            return {}
        has_rev = any(c.name == 'rev' for c in spec.cols)
        cur.execute(f'SELECT rid, pos{", rev" if has_rev else ""}, extra FROM "{spec.table}" WHERE section=%s AND rid = ANY(%s) FOR UPDATE', (spec.section, rids))
        out = {}
        for r in cur.fetchall():
            rev = r['rev'] if has_rev else None
            if rev is None and isinstance(r.get('extra'), dict):
                rev = r['extra'].get('rev')
            out[r['rid']] = {'pos': r['pos'], 'rev': rev}
        return out

    def patch(self, cur, ns: str, path: str, head: dict | None, lists: dict[str, list[dict]]) -> dict:
        """Apply checked changes (check_patch first, under lock_rows). Returns { applied, added, head }."""
        cur.execute('SELECT head, lists FROM store_heads WHERE ns=%s AND path=%s FOR UPDATE', (ns, path))
        r = cur.fetchone()
        if not r or not isinstance(r['head'], dict):
            raise ValueError('patch needs a document with lists')
        cur_head, lifted = dict(r['head']), list(r['lists'])
        applied = added = 0
        for lkey, changes in lists.items():
            spec = self.lists[lkey]
            if lkey not in lifted:
                lifted.append(lkey)
                cur_head.pop(lkey, None)
            cur.execute(f'SELECT COALESCE(MAX(pos), -1) AS m FROM "{spec.table}" WHERE section=%s', (spec.section,))
            nxt = cur.fetchone()['m'] + 1
            for ch in changes:
                item = ch['item']
                rid = ch['key']
                cur.execute(f'SELECT pos FROM "{spec.table}" WHERE section=%s AND rid=%s', (spec.section, rid))
                row = cur.fetchone()
                pos = row['pos'] if row else nxt
                if not row:
                    nxt += 1
                    added += 1
                self._upsert_row(cur, spec, pos, item, sha(canonical(item).encode('utf-8'))[:32])
                applied += 1
        if head:
            for k, v in head.items():
                if k in self.lists:
                    continue
                cur_head[k] = v
        self._head(cur, ns, path, cur_head, lifted)
        return {'applied': applied, 'added': added, 'head': cur_head}

    def ddl(self) -> str:
        out = []
        for spec in self.lists.values():
            if spec.key:
                out.append(f'CREATE TABLE IF NOT EXISTS "{spec.table}" (section TEXT NOT NULL, rid TEXT NOT NULL, pos INTEGER NOT NULL{_ddl_cols(spec.cols)}, '
                           f'extra JSONB NOT NULL DEFAULT \'{{}}\', doc_hash TEXT NOT NULL, children_lifted JSONB, PRIMARY KEY (section, rid));')
                out.append(f'CREATE INDEX IF NOT EXISTS "{spec.table}_pos" ON "{spec.table}" (section, pos);')
            else:
                out.append(f'CREATE TABLE IF NOT EXISTS "{spec.table}" (section TEXT NOT NULL, pos INTEGER NOT NULL{_ddl_cols(spec.cols)}, '
                           f'extra JSONB NOT NULL DEFAULT \'{{}}\', doc_hash TEXT NOT NULL, children_lifted JSONB, PRIMARY KEY (section, pos));')
            for _ckey, ctable, ccols in spec.kids:
                pcol = f'{spec.parent_col} {"TEXT" if spec.key else "INTEGER"} NOT NULL'
                out.append(f'CREATE TABLE IF NOT EXISTS "{ctable}" (section TEXT NOT NULL, {pcol}, pos INTEGER NOT NULL{_ddl_cols(ccols)}, '
                           f'extra JSONB NOT NULL DEFAULT \'{{}}\', PRIMARY KEY (section, {spec.parent_col}, pos));')
        return '\n'.join(out)


# ── data-patch@1: the shape both engines accept, checked once, applied to rows (pg.py) or to the document (store.py) ──

def check_patch(body: Any, table: DocTable | None) -> dict:
    """Validate a patch body: { head?: {…}, lists: { <list>: [ { key, ifRev?, item } ] }, journal?: { path, entry, idem? } }."""
    if not isinstance(body, dict):
        raise ValueError('a patch is an object')
    if table is None or not table.patchable():
        raise ValueError('this record has no keyed list to patch (the builds store has: builds)')
    head = body.get('head')
    if head is not None and not isinstance(head, dict):
        raise ValueError('head must be an object')
    lists = body.get('lists') or {}
    if not isinstance(lists, dict) or not lists and not head:
        raise ValueError('lists must map a list name to its changes (or pass head)')
    out_lists: dict[str, list[dict]] = {}
    for lkey, changes in lists.items():
        spec = table.patchable().get(lkey)
        if not spec:
            raise ValueError(f'{lkey} is not a keyed list of this record ({", ".join(table.patchable()) or "none"})')
        if not isinstance(changes, list):
            raise ValueError(f'{lkey}: changes must be a list')
        seen = set()
        out = []
        for ch in changes:
            if not isinstance(ch, dict) or not isinstance(ch.get('key'), str) or not ch['key'] or not isinstance(ch.get('item'), dict):
                raise ValueError(f'{lkey}: each change is {{ key, ifRev?, item }}')
            if ch['key'] in seen:
                raise ValueError(f'{lkey}: {ch["key"]} is changed twice')
            seen.add(ch['key'])
            if ch['item'].get(spec.key) != ch['key']:
                raise ValueError(f'{lkey}: item.{spec.key} must equal key ({ch["key"]})')
            if_rev = ch.get('ifRev', _MISSING)
            if if_rev is not _MISSING and if_rev is not None and not (isinstance(if_rev, int) and not isinstance(if_rev, bool)):
                raise ValueError(f'{lkey}: ifRev is a whole number, null (must not exist) or absent (no check)')
            out.append({'key': ch['key'], 'ifRev': if_rev, 'item': ch['item']})
        out_lists[lkey] = out
    journal = body.get('journal')
    if journal is not None:
        if not isinstance(journal, dict) or not isinstance(journal.get('path'), str) or not journal['path'] or 'entry' not in journal:
            raise ValueError('journal is { path, entry, idem? }')
    return {'head': head, 'lists': out_lists, 'journal': journal}


def item_rev(cur: dict | None) -> int | None:
    """A stored item's rev for the ifRev check: an item without a whole-number rev counts as rev 1 (builds@1 reads it so)."""
    if cur is None:
        return None
    v = cur.get('rev')
    return v if isinstance(v, int) and not isinstance(v, bool) and v > 0 else 1


def rev_conflicts(changes: list[dict], have: dict[str, dict]) -> list[dict]:
    """Which changes fail their ifRev: have = key → { rev } of the rows that exist (lock_rows / the document)."""
    out = []
    for ch in changes:
        if_rev = ch.get('ifRev', _MISSING)
        if if_rev is _MISSING:
            continue
        cur = have.get(ch['key'])
        if if_rev is None:
            if cur is not None:
                out.append({'key': ch['key'], 'ifRev': None, 'rev': item_rev(cur)})
        elif cur is None or item_rev(cur) != if_rev:
            out.append({'key': ch['key'], 'ifRev': if_rev, 'rev': item_rev(cur)})
    return out


def apply_patch_doc(doc: dict, table: DocTable, head: dict | None, lists: dict[str, list[dict]]) -> dict:
    """The document-level twin of DocTable.patch (the SQLite engine, tests): same result, same order rules."""
    out = dict(doc)
    for lkey, changes in lists.items():
        spec = table.lists[lkey]
        items = list(out.get(lkey) or []) if isinstance(out.get(lkey), list) else []
        index = {it.get(spec.key): i for i, it in enumerate(items) if isinstance(it, dict) and isinstance(it.get(spec.key), str)}
        for ch in changes:
            i = index.get(ch['key'])
            if i is None:
                index[ch['key']] = len(items)
                items.append(ch['item'])
            else:
                items[i] = ch['item']
        out[lkey] = items
    for k, v in (head or {}).items():
        if k not in table.lists:
            out[k] = v
    return out


def doc_revs(doc: dict, lkey: str, spec: ListSpec, keys: list[str]) -> dict[str, dict]:
    """key → { rev } for the named items of a document's list (the document twin of lock_rows)."""
    want = set(keys)
    out: dict[str, dict] = {}
    items = doc.get(lkey) if isinstance(doc, dict) else None
    for it in items if isinstance(items, list) else []:
        if isinstance(it, dict) and it.get(spec.key) in want and it[spec.key] not in out:
            out[it[spec.key]] = {'rev': it.get('rev')}
    return out


# ── RecordTable ──────────────────────────────────────────────────────────────────────────────────────────────────────

class RecordTable:
    def __init__(self, name: str, ns: str, cols: list[Col], holds: str, path_re: str = ''):
        self.name, self.ns, self.cols, self.holds = name, ns, cols, holds
        self.path_re = re.compile(path_re) if path_re else None

    def match(self, ns: str, path: str, kind: str, content_type: str, body: bytes) -> bool:
        if kind != 'record' or ns != self.ns or (self.path_re and not self.path_re.match(path)):
            return False
        return body.startswith(b'{')

    def write(self, cur, ns: str, path: str, body: bytes) -> None:
        doc = json.loads(body.decode('utf-8'))
        vals, extra = lift(doc, self.cols)
        names = ', '.join(f'"{c.name}"' for c in self.cols)
        sets = ', '.join(f'"{c.name}"=EXCLUDED."{c.name}"' for c in self.cols)
        cur.execute(f'INSERT INTO "{self.name}" (ns, path{", " + names if names else ""}, extra) VALUES (%s, %s{", %s" * len(self.cols)}, %s) '
                    f'ON CONFLICT (ns, path) DO UPDATE SET {sets + ", " if sets else ""}extra=EXCLUDED.extra',
                    (ns, path, *[vals[c.name] for c in self.cols], Jsonb(extra, dumps=canonical)))

    def read(self, cur, ns: str, path: str) -> bytes | None:
        cur.execute(f'SELECT * FROM "{self.name}" WHERE ns=%s AND path=%s', (ns, path))
        r = cur.fetchone()
        return canonical(unlift(r, self.cols, r['extra'])).encode('utf-8') if r else None

    def delete(self, cur, ns: str, path: str) -> None:
        cur.execute(f'DELETE FROM "{self.name}" WHERE ns=%s AND path=%s', (ns, path))

    def ddl(self) -> str:
        return (f'CREATE TABLE IF NOT EXISTS "{self.name}" (ns TEXT NOT NULL, path TEXT NOT NULL{_ddl_cols(self.cols)}, '
                f'extra JSONB NOT NULL DEFAULT \'{{}}\', PRIMARY KEY (ns, path));')


# ── NotesTable ───────────────────────────────────────────────────────────────────────────────────────────────────────

class NotesTable:
    name, ns, holds = 'notes', 'notes', "Brett's notes: one row per note, Markdown text (notes/<folder>/<name>.md)"

    def match(self, ns: str, path: str, kind: str, content_type: str, body: bytes) -> bool:
        if kind != 'blob' or ns != self.ns or b'\x00' in body:
            return False
        if not (content_type.startswith('text/') or content_type in ('application/octet-stream', '')):
            return False
        try:
            body.decode('utf-8')
        except UnicodeDecodeError:
            return False
        return True

    def write(self, cur, ns: str, path: str, body: bytes) -> None:
        folder, _, name = path.rpartition('/')
        cur.execute('INSERT INTO notes (path, folder, name, text, size) VALUES (%s, %s, %s, %s, %s) ON CONFLICT (path) DO UPDATE SET folder=EXCLUDED.folder, name=EXCLUDED.name, text=EXCLUDED.text, size=EXCLUDED.size',
                    (path, folder, name, body.decode('utf-8'), len(body)))

    def read(self, cur, ns: str, path: str) -> bytes | None:
        cur.execute('SELECT text FROM notes WHERE path=%s', (path,))
        r = cur.fetchone()
        return r['text'].encode('utf-8') if r else None

    def delete(self, cur, ns: str, path: str) -> None:
        cur.execute('DELETE FROM notes WHERE path=%s', (path,))

    def ddl(self) -> str:
        return 'CREATE TABLE IF NOT EXISTS notes (path TEXT PRIMARY KEY, folder TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, size BIGINT NOT NULL);'


# ── ItemsTable ───────────────────────────────────────────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class ItemList:
    """One list of a document that becomes rows: `key` names the row (rid, for queries and lookups), `scalar` lists
    (strings, numbers) keep each value in the `value` column. The list named `*` is the document itself read as a map
    (id → object, like the feature catalog): every top-level entry whose value is an object is a row, rid = its key."""
    key: str = ''
    scalar: bool = False


MAP, MAP_KEY = '*', '\x00rid'


def _scalar(v: Any) -> bool:
    return v is None or isinstance(v, (str, int, float, bool))


class ItemsTable:
    """Documents (any key whose path matches) whose lists are rows of one table: (ns, path, list, pos) → lifted columns,
    `rid` (the item's key), `value` (scalar lists), `extra` (the rest of the item). The fields that are not rows sit in
    `store_heads`. A list that does not have the expected shape stays in the head: the document always reads back as it
    went in. Rows are rewritten only where their hash changed (a 500-item plan with one edit writes one row)."""

    def __init__(self, name: str, ns: str, path_re: str, lists: dict[str, ItemList], cols: list[Col], holds: str):
        self.name, self.ns, self.lists, self.cols, self.holds = name, ns, lists, cols, holds
        self.rows = name                    # the table the list items go to (HeadItemsTable: a second table)
        self.path_re = re.compile(path_re)

    # the head (every field that is not a row): store_heads here, a row of its own table in HeadItemsTable
    def _put_head(self, cur, ns: str, path: str, head: Any, lifted: list) -> None:
        cur.execute('INSERT INTO store_heads (ns, path, head, lists) VALUES (%s, %s, %s, %s) ON CONFLICT (ns, path) DO UPDATE SET head=EXCLUDED.head, lists=EXCLUDED.lists',
                    (ns, path, Jsonb(head, dumps=canonical), Jsonb(lifted)))

    def _get_head(self, cur, ns: str, path: str) -> dict | None:
        cur.execute('SELECT head, lists FROM store_heads WHERE ns=%s AND path=%s', (ns, path))
        return cur.fetchone()

    def _del_head(self, cur, ns: str, path: str) -> None:
        cur.execute('DELETE FROM store_heads WHERE ns=%s AND path=%s', (ns, path))

    def match(self, ns: str, path: str, kind: str, content_type: str, body: bytes) -> bool:
        return kind == 'record' and ns == self.ns and bool(self.path_re.match(path)) and body.startswith(b'{')

    def _fits(self, spec: ItemList, items: Any) -> bool:
        if not isinstance(items, list):
            return False
        return all(_scalar(i) for i in items) if spec.scalar else all(isinstance(i, dict) for i in items)

    def _rid(self, spec: ItemList, item: Any) -> str | None:
        if isinstance(item, dict) and MAP_KEY in item:
            return item[MAP_KEY]
        v = item.get(spec.key) if spec.key and isinstance(item, dict) else (item if spec.scalar else None)
        if isinstance(v, bool) or v is None:
            return None
        return str(v) if isinstance(v, (str, int)) else None

    def write(self, cur, ns: str, path: str, body: bytes) -> None:
        doc = json.loads(body.decode('utf-8'))
        head, lifted = (dict(doc), []) if isinstance(doc, dict) else (doc, [])
        for lkey, spec in self.lists.items():
            if lkey == MAP:
                entries = sorted(k for k, v in doc.items() if isinstance(v, dict)) if isinstance(doc, dict) else []
                for k in entries:
                    head.pop(k)
                lifted.append(MAP)
                self._write_rows(cur, ns, path, MAP, spec, [{**doc[k], MAP_KEY: k} for k in entries])
                continue
            items = doc.get(lkey, _MISSING) if isinstance(doc, dict) else _MISSING
            if items is not _MISSING and self._fits(spec, items):
                lifted.append(lkey)
                head.pop(lkey)
                self._write_rows(cur, ns, path, lkey, spec, items)
            else:
                cur.execute(f'DELETE FROM "{self.rows}" WHERE ns=%s AND path=%s AND list=%s', (ns, path, lkey))
        self._put_head(cur, ns, path, head, lifted)

    def _write_rows(self, cur, ns: str, path: str, lkey: str, spec: ItemList, items: list) -> None:
        cur.execute(f'SELECT pos, doc_hash FROM "{self.rows}" WHERE ns=%s AND path=%s AND list=%s', (ns, path, lkey))
        have = {r['pos']: r['doc_hash'] for r in cur.fetchall()}
        names = ''.join(f', "{c.name}"' for c in self.cols)
        sets = ''.join(f', "{c.name}"=EXCLUDED."{c.name}"' for c in self.cols)
        rows = []
        for pos, item in enumerate(items):
            rid = self._rid(spec, item)
            if isinstance(item, dict) and MAP_KEY in item:
                item = {k: v for k, v in item.items() if k != MAP_KEY}
            h = sha(canonical([rid, item] if lkey == MAP else item).encode('utf-8'))[:32]
            if have.get(pos) == h:
                continue
            if spec.scalar:
                vals, extra, value = {c.name: None for c in self.cols}, {}, Jsonb(item, dumps=canonical)
            else:
                vals, extra = lift(item, self.cols)
                value = None
            rows.append((ns, path, lkey, pos, rid, value, *[vals[c.name] for c in self.cols], Jsonb(extra, dumps=canonical), h))
        if rows:
            cur.executemany(f'INSERT INTO "{self.rows}" (ns, path, list, pos, rid, value{names}, extra, doc_hash) VALUES (%s, %s, %s, %s, %s, %s{", %s" * len(self.cols)}, %s, %s) '
                            f'ON CONFLICT (ns, path, list, pos) DO UPDATE SET rid=EXCLUDED.rid, value=EXCLUDED.value{sets}, extra=EXCLUDED.extra, doc_hash=EXCLUDED.doc_hash', rows)
        cur.execute(f'DELETE FROM "{self.rows}" WHERE ns=%s AND path=%s AND list=%s AND pos >= %s', (ns, path, lkey, len(items)))

    def read(self, cur, ns: str, path: str) -> bytes | None:
        r = self._get_head(cur, ns, path)
        if not r:
            return None
        doc = r['head']
        if not isinstance(doc, dict):
            return canonical(doc).encode('utf-8')
        for lkey in r['lists']:
            spec = self.lists.get(lkey, ItemList())
            cur.execute(f'SELECT * FROM "{self.rows}" WHERE ns=%s AND path=%s AND list=%s ORDER BY pos', (ns, path, lkey))
            if lkey == MAP:
                for row in cur.fetchall():
                    doc[row['rid']] = unlift(row, self.cols, row['extra'])
                continue
            doc[lkey] = [row['value'] if spec.scalar else unlift(row, self.cols, row['extra']) for row in cur.fetchall()]
        return canonical(doc).encode('utf-8')

    def delete(self, cur, ns: str, path: str) -> None:
        cur.execute(f'DELETE FROM "{self.rows}" WHERE ns=%s AND path=%s', (ns, path))
        self._del_head(cur, ns, path)

    def counts(self, doc: Any) -> dict[str, int]:
        """list → the rows a document gives this table (the backfill / verify check)."""
        out = {}
        for lkey, spec in self.lists.items():
            if lkey == MAP:
                out[MAP] = sum(1 for v in doc.values() if isinstance(v, dict)) if isinstance(doc, dict) else 0
                continue
            items = doc.get(lkey) if isinstance(doc, dict) else None
            if self._fits(spec, items):
                out[lkey] = len(items)
        return out

    def ddl(self) -> str:
        return (f'CREATE TABLE IF NOT EXISTS "{self.rows}" (ns TEXT NOT NULL, path TEXT NOT NULL, list TEXT NOT NULL, pos INTEGER NOT NULL, rid TEXT, value JSONB{_ddl_cols(self.cols)}, '
                f'extra JSONB NOT NULL DEFAULT \'{{}}\', doc_hash TEXT NOT NULL, PRIMARY KEY (ns, path, list, pos));\n'
                f'CREATE INDEX IF NOT EXISTS "{self.rows}_rid" ON "{self.rows}" (rid);')


class HeadItemsTable(ItemsTable):
    """An ItemsTable whose document head is a row of its own table (lifted columns + extra) instead of a store_heads
    entry: one row per document in `name` (sessions), one row per list item in `rows` (session_messages)."""

    def __init__(self, name: str, ns: str, path_re: str, head_cols: list[Col], rows: str, lists: dict[str, ItemList], cols: list[Col], holds: str):
        super().__init__(name, ns, path_re, lists, cols, holds)
        self.rows, self.head_cols = rows, head_cols

    def _put_head(self, cur, ns: str, path: str, head: Any, lifted: list) -> None:
        vals, extra = lift(head, self.head_cols) if isinstance(head, dict) else ({c.name: None for c in self.head_cols}, {'\x00head': head})
        names = ''.join(f', "{c.name}"' for c in self.head_cols)
        sets = ''.join(f', "{c.name}"=EXCLUDED."{c.name}"' for c in self.head_cols)
        cur.execute(f'INSERT INTO "{self.name}" (ns, path{names}, extra, lists) VALUES (%s, %s{", %s" * len(self.head_cols)}, %s, %s) '
                    f'ON CONFLICT (ns, path) DO UPDATE SET extra=EXCLUDED.extra, lists=EXCLUDED.lists{sets}',
                    (ns, path, *[vals[c.name] for c in self.head_cols], Jsonb(extra, dumps=canonical), Jsonb(lifted)))

    def _get_head(self, cur, ns: str, path: str) -> dict | None:
        cur.execute(f'SELECT * FROM "{self.name}" WHERE ns=%s AND path=%s', (ns, path))
        r = cur.fetchone()
        if not r:
            return None
        if '\x00head' in (r['extra'] or {}):
            return {'head': r['extra']['\x00head'], 'lists': []}
        return {'head': unlift(r, self.head_cols, r['extra']), 'lists': r['lists']}

    def _del_head(self, cur, ns: str, path: str) -> None:
        cur.execute(f'DELETE FROM "{self.name}" WHERE ns=%s AND path=%s', (ns, path))

    def ddl(self) -> str:
        return (super().ddl() + '\n' + f'CREATE TABLE IF NOT EXISTS "{self.name}" (ns TEXT NOT NULL, path TEXT NOT NULL{_ddl_cols(self.head_cols)}, '
                f'extra JSONB NOT NULL DEFAULT \'{{}}\', lists JSONB NOT NULL DEFAULT \'[]\', PRIMARY KEY (ns, path));')


# ── MediaTable ───────────────────────────────────────────────────────────────────────────────────────────────────────

class MediaTable:
    """Binary media: the bytes in `blobs` (content-addressed, like every blob), one metadata row per file here."""
    keeps_blob = True

    def __init__(self, name: str, ns: str, path_re: str, holds: str):
        self.name, self.ns, self.holds = name, ns, holds
        self.path_re = re.compile(path_re)

    def match(self, ns: str, path: str, kind: str, content_type: str, body: bytes) -> bool:
        return kind == 'blob' and ns == self.ns and bool(self.path_re.match(path))

    def write_meta(self, cur, ns: str, path: str, digest: str, size: int, content_type: str, at: str) -> None:
        name = path.rpartition('/')[2]
        ext = name.rpartition('.')[2].lower() if '.' in name else ''
        cur.execute(f'INSERT INTO "{self.name}" (ns, path, name, ext, sha, size, content_type, at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s) '
                    'ON CONFLICT (ns, path) DO UPDATE SET name=EXCLUDED.name, ext=EXCLUDED.ext, sha=EXCLUDED.sha, size=EXCLUDED.size, content_type=EXCLUDED.content_type, at=EXCLUDED.at',
                    (ns, path, name, ext, digest, size, content_type, at))

    def read(self, cur, ns: str, path: str) -> bytes | None:
        cur.execute(f'SELECT b.bytes FROM "{self.name}" m JOIN blobs b ON b.sha = m.sha WHERE m.ns=%s AND m.path=%s', (ns, path))
        r = cur.fetchone()
        return bytes(r['bytes']) if r else None

    def delete(self, cur, ns: str, path: str) -> None:
        cur.execute(f'DELETE FROM "{self.name}" WHERE ns=%s AND path=%s', (ns, path))

    def ddl(self) -> str:
        return (f'CREATE TABLE IF NOT EXISTS "{self.name}" (ns TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, ext TEXT NOT NULL, sha TEXT NOT NULL, '
                f'size BIGINT NOT NULL, content_type TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (ns, path));')


# ── the registry ─────────────────────────────────────────────────────────────────────────────────────────────────────

NOTE_COLS = [Col('at'), Col('text')]
# plan@1 features (framework/plan/plan.json and each profile's copy): one row per feature
PLAN_ITEM_COLS = [Col('id'), Col('title'), Col('area'), Col('kind'), Col('status'), Col('priority'), Col('wave'), Col('grp', 'group'),
                  Col('epic'), Col('parent'), Col('model'), Col('source')]
PROFILE_COLS = [Col('id'), Col('name'), Col('description'), Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt')]
PLAN_PROJECT_COLS = [Col('id'), Col('name'), Col('description'), Col('profile'), Col('status'), Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt')]
PROJECT_COLS = [Col('schema', '$manifest'), Col('name'), Col('display_name', 'displayName'), Col('kind'), Col('status'), Col('version'),
                Col('description'), Col('created')]
HISTORY_COLS = [Col('v', type='int'), Col('at'), Col('by'), Col('kind'), Col('note')]
PLANNER_NODE_COLS = [Col('id'), Col('title'), Col('kind'), Col('parent'), Col('status'), Col('name'), Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt')]
_PLAN_DOC = r'^framework/plan/(profiles/[^/]+/framework/plan/)?'
PLAN_ITEMS = ItemsTable('plan_items', 'console', _PLAN_DOC + r'plan\.json$', {'features': ItemList('id'), 'statuses': ItemList(scalar=True)}, PLAN_ITEM_COLS,
                        'the plan (plan@1, framework/plan/plan.json and each profile copy): one row per feature, the statuses list as value rows')
PLAN_PROFILES = ItemsTable('plan_profiles', 'console', r'^framework/plan/profiles\.json$', {'profiles': ItemList('id')}, PROFILE_COLS,
                           'build profiles (build-profiles@1, framework/plan/profiles.json): one row per profile')
PLAN_PROJECTS = ItemsTable('plan_projects', 'console', r'^framework/plan/projects\.json$', {'projects': ItemList('id')}, PLAN_PROJECT_COLS,
                           'the plan project list (projects@1, framework/plan/projects.json): one row per project')
PROJECTS = RecordTable('projects', 'console', PROJECT_COLS, 'project manifests (project-manifest@1): one row per project (this repo and every /projects/<name>)',
                       r'^(project\.manifest\.json|projects/[^/]+/project\.manifest\.json)$')
PLAN_MEDIA = MediaTable('plan_media', 'console', r'^framework/plan/media/.+$', 'plan media (framework/plan/media): one row per file, the bytes in blobs')
PLANNER_HISTORY = ItemsTable('planner_history', 'planner', r'^(projects/[^/]+/)?history/[^/]+\.json$', {'versions': ItemList('v')}, HISTORY_COLS,
                             'Plan Studio history (plan-history@1): one row per saved version of a plan, the plan snapshot in extra')
PLANNER_CATEGORIES = ItemsTable('planner_categories', 'planner', r'^(projects/[^/]+/)?categories\.json$', {'paths': ItemList(scalar=True)}, [],
                                'Plan Studio categories (plan-categories@1): one row per category path')
PLANNER_LISTS = ItemsTable('planner_lists', 'planner', r'^(projects/[^/]+/)?(deleted|catalog-seen|blueprints)\.json$',
                           {'ids': ItemList(scalar=True), 'keys': ItemList(scalar=True), 'items': ItemList('id')}, [Col('id'), Col('name'), Col('description')],
                           'Plan Studio lists: deleted plan ids, catalog items seen, blueprints (one row per entry)')
PLANNER_TREE = ItemsTable('planner_tree', 'planner', r'^v2/tree\.json$', {'items': ItemList('id'), 'trash': ItemList('id')}, PLANNER_NODE_COLS,
                          'Plan Studio 2 tree (plan-tree@1): one row per node, trashed nodes in list trash')
BUILDS = DocTable('builds', 'builds', 'store.json',
                  {'builds': ListSpec('builds', BUILD_COLS, 'builds', key='id', children=(('steps', 'build_steps', STEP_COLS), ('notes', 'build_notes', NOTE_COLS)))},
                  'the builds store (builds@1): one row per build keyed by its id, steps in build_steps, notes in build_notes, the rest of the document in store_heads')
UI_REVIEW = DocTable('ui_review_items', 'ui-review', 'items.json', {'items': ListSpec('ui_review_items', UI_COLS, 'items')},
                     'UI Review items (ui-review-item@1): one row per item; groups and pack decisions in store_heads')
CONTROL = DocTable('control_targets', 'console', 'control/inventory.json',
                   {k: ListSpec('control_targets', CTRL_COLS, k, ('tabs', 'control_tabs', TAB_COLS) if k == 'tabGroups' else None)
                    for k in ('views', 'nav', 'tabGroups', 'settingsTabs', 'settings', 'functions', 'buttons', 'plugins')},
                   'the API / control registry (console-control-inventory@1): one row per target, generated from each plugin, never hand-edited')
SETTINGS = RecordTable('settings', 'settings', SETTINGS_COLS, 'settings documents (hub-settings@1 and friends): one row per document')
PLANNER = RecordTable('planner_items', 'planner', PLAN_COLS, 'planner items (plan@1): one row per plan', r'^(plans|projects/[^/]+/plans)/[^/]+\.json$')
NOTES = NotesTable()
# build-item@1 (the one table): every Plan Studio plan and every build is ONE row here, moved along by its status, never
# copied between stores. Keys `builds/items/<profile>/p-<id>.json` (a plan; once sent it carries its build too),
# `…/b-<id>.json` (a build), `…/_head.json` and `…/_tree.json` (what the builds store and the plan tree keep besides
# their rows), and `builds/items/_store/active.json` (build-store-profiles@1: the profile list and the ONE active
# profile; kind `active-profile`, its `profile` column names the active one). The writers are framework/cli/build-items.mjs
# and migrations/m0004_build_items.py; `status` is derived from the record on every write (BUILD_ITEM_STATUSES).
BUILD_ITEM_STATUSES = ('plan', 'pending', 'queued', 'building', 'built', 'landed', 'failed', 'archived')
BUILD_ITEM_COLS = [Col('schema', '$axf'), Col('id'), Col('profile'), Col('kind'), Col('status'), Col('state'), Col('title'), Col('priority'),
                   Col('build_id', 'buildId'), Col('plan_ref', 'planRef'), Col('deleted', type='bool'), Col('pos', type='int'),
                   Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt')]
BUILD_ITEMS = RecordTable('build_items', 'builds', BUILD_ITEM_COLS,
                          'the one table (build-item@1): one row per plan or build, moved along by status (plan → pending → queued → building → built → landed), '
                          'each in one build store profile; the plan part and the build record in extra; the active profile is the row items/_store/active.json',
                          r'^items/[^/]+/[^/]+\.json$')
# build-id@1 (framework/spec/BUILD-ID.md, Nov 30 2026): the provenance of every build ID. One row per id, written once by
# the one maker on the VPS (framework/cli/build-id.mjs createBuildId) when a plan is created in Plan Studio; `legacy`
# rows are the builds that existed before the rule. The intake gate refuses a build whose id has no row here.
BUILD_ID_COLS = [Col('schema', '$axf'), Col('id'), Col('title'), Col('origin'), Col('via'), Col('by'), Col('at'), Col('host'), Col('plan')]
BUILD_IDS = RecordTable('build_ids', 'builds', BUILD_ID_COLS,
                        'build IDs (build-id-record@1, builds/ids/<id>.json): one row per build ID with where it came from (plan-studio or legacy), who asked and when',
                        r'^ids/[^/]+\.json$')
# agent-slots@1 (s4.1): the VPS-wide session and heavy-step slots; one row per entry, the list it is in is its section
SLOT_COLS = [Col('id'), Col('name'), Col('kind'), Col('priority'), Col('build'), Col('state'), Col('host'), Col('pid', type='int'),
             Col('session'), Col('cwd'), Col('by'), Col('seq', type='int'), Col('enqueued_at', 'enqueuedAt'), Col('started_at', 'startedAt')]
AGENT_SLOTS = DocTable('agent_slots', 'console', 'agent-slots/state.json',
                       {k: ListSpec('agent_slots', SLOT_COLS, k, key='id') for k in ('running', 'queue', 'heavy', 'done')},
                       'agent slots (agent-slots@1): one row per running, waiting, heavy or recently done entry (section = its list); seq, guard trips, swap and hosts in store_heads')

# s4.3: the feature catalog (status.json, id → { status, wave, module, notes }), the libraries index, the project rules
CATALOG_FEATURES = ItemsTable('catalog_features', 'console', r'^framework/(plan/profiles/[^/]+/framework/)?catalog/status\.json$',
                              {MAP: ItemList()}, [Col('status'), Col('wave', type='int'), Col('module'), Col('notes'), Col('note')],
                              'the feature catalog (framework/catalog/status.json and each profile copy): one row per feature, rid = its id; the tracker is a view over it')
CATALOG_LIBRARIES = ItemsTable('catalog_libraries', 'console', r'^framework/(plan/profiles/[^/]+/framework/)?catalog/libraries\.json$', {'items': ItemList('id')},
                               [Col('schema', '$axf'), Col('id'), Col('module'), Col('name'), Col('description'), Col('manifest_key', 'manifestKey')],
                               'the libraries index (libraries@1, framework/catalog/libraries.json): one row per library')
PROJECT_RULES = ItemsTable('project_rules', 'console', r'^framework/(plan/profiles/[^/]+/framework/)?schemas/project-rules\.json$', {'rules': ItemList('id'), 'knownKeys': ItemList(scalar=True)},
                           [Col('id'), Col('title'), Col('description'), Col('severity'), Col('locked', type='bool')],
                           'project manifest rules (project-rules@1): one row per rule, the known manifest keys as value rows; ops and vocabulary in store_heads')

# s4.6: the session archive (session-archive@1: one row per session, one per prompt) and the codebase change log
SESSION_COLS = [Col('schema', '$axf'), Col('id'), Col('source'), Col('session_id', 'sessionId'), Col('project'), Col('title'), Col('started_at', 'startedAt'),
                Col('ended_at', 'endedAt'), Col('minutes', type='num'), Col('user'), Col('cost_source', 'costSource'), Col('ingested_at', 'ingestedAt')]
MESSAGE_COLS = [Col('i', type='int'), Col('at'), Col('kind'), Col('text'), Col('model'), Col('cost_usd', 'costUsd', 'num'), Col('cost_estimated', 'costEstimated', 'bool'),
                Col('seconds', type='num'), Col('commands', type='int'), Col('output')]
CHANGE_COLS = [Col('schema', '$axf'), Col('id'), Col('kind'), Col('title'), Col('asked'), Col('model'), Col('state'), Col('status'), Col('surface'),
               Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt'), Col('started_at', 'startedAt'), Col('finished_at', 'finishedAt'), Col('progress', type='num')]
SESSIONS = HeadItemsTable('sessions', 'sessions', r'^archive/.+\.json$', SESSION_COLS, 'session_messages', {'prompts': ItemList('i')}, MESSAGE_COLS,
                          'the session archive (session-archive@1, sessions/archive/<yyyy>/<mm>/<id>.json): one row per session; its prompts in session_messages')
CODEBASE_CHANGES = RecordTable('codebase_changes', 'changes', CHANGE_COLS, 'the codebase change log (change-log@1, changes/<yyyy>/<mm>/<id>.json): one row per change',
                               r'^\d{4}/\d{2}/[^/]+\.json$')

# The pipeline autofixer (plugin data dir pipeline-autofixer, namespace plugins/pipeline-autofixer, no-json-data@1):  # axf-plugin:pipeline-autofixer
# the headless session that fixes the pipeline keeps everything it shows as rows. Keys under plugins/pipeline-autofixer/:
#   runs.json                       autofix_runs        one row per run (list `runs`, keyed by id); the rest in store_heads
#   task.json                       autofix_task        the task memory: one row per entry, section = doing | done | next | notes;
#                                                       updatedAt, rereadDueAt (and any of the four kept as plain text) in store_heads
#   activities/<runId>/<id>.json    autofix_activities  one row per action, check or test; `details` (commands, output, PRs, CI) in extra
#   terminal/<runId>/<seq>.json     autofix_terminal    one row per chunk of the session's input or output
#   missing/<id>.json               autofix_missing     one row per thing the session could not get itself
_AUTOFIX = 'pipeline-autofixer/'                                                                                    # axf-plugin:pipeline-autofixer
AUTOFIX_RUN_COLS = [Col('id'), Col('title'), Col('state'), Col('model'), Col('session'), Col('doing'), Col('next'), Col('started_at', 'startedAt'),
                    Col('ended_at', 'endedAt'), Col('updated_at', 'updatedAt'), Col('progress', type='num'), Col('cost_usd', 'costUsd', 'num')]
AUTOFIX_TASK_COLS = [Col('id'), Col('text'), Col('state'), Col('at'), Col('done_at', 'doneAt')]
AUTOFIX_ACTIVITY_COLS = [Col('id'), Col('run_id', 'runId'), Col('kind'), Col('title'), Col('state'), Col('started_at', 'startedAt'), Col('ended_at', 'endedAt'),
                         Col('duration_ms', 'durationMs', 'int'), Col('cost_usd', 'costUsd', 'num')]
AUTOFIX_TERMINAL_COLS = [Col('run_id', 'runId'), Col('seq', type='int'), Col('stream'), Col('text'), Col('at')]
AUTOFIX_MISSING_COLS = [Col('what'), Col('kind'), Col('why'), Col('at'), Col('notified', type='bool')]
AUTOFIX_RUNS = DocTable('autofix_runs', 'plugins', _AUTOFIX + 'runs.json', {'runs': ListSpec('autofix_runs', AUTOFIX_RUN_COLS, 'runs', key='id')},
                        'pipeline autofixer runs (autofix-runs@1): one row per run of the headless session, keyed by its id')
AUTOFIX_TASK = DocTable('autofix_task', 'plugins', _AUTOFIX + 'task.json',
                        {k: ListSpec('autofix_task', AUTOFIX_TASK_COLS, k, key='id') for k in ('doing', 'done', 'next', 'notes')},
                        'pipeline autofixer task memory (autofix-task@1): one row per entry (section = doing, done, next or notes); updatedAt and rereadDueAt in store_heads')
AUTOFIX_ACTIVITIES = RecordTable('autofix_activities', 'plugins', AUTOFIX_ACTIVITY_COLS,
                                 'pipeline autofixer activities (autofix-activity@1): one row per action, check or test (state running, pass, fail or skipped); details in extra',
                                 r'^pipeline-autofixer/activities/.+\.json$')
AUTOFIX_TERMINAL = RecordTable('autofix_terminal', 'plugins', AUTOFIX_TERMINAL_COLS,
                               'pipeline autofixer terminal (autofix-terminal@1): one row per chunk of the session input (in) or output (out), ordered by run and seq',
                               r'^pipeline-autofixer/terminal/.+\.json$')
AUTOFIX_MISSING = RecordTable('autofix_missing', 'plugins', AUTOFIX_MISSING_COLS,
                              'pipeline autofixer missing things (autofix-missing@1): one row per token, key or tool the session could not get itself, and whether Brett was told',
                              r'^pipeline-autofixer/missing/.+\.json$')
AUTOFIX_TABLES = [AUTOFIX_RUNS, AUTOFIX_TASK, AUTOFIX_ACTIVITIES, AUTOFIX_TERMINAL, AUTOFIX_MISSING]

# The fixer watch page (plugin data dir fixer-watch, namespace plugins/fixer-watch, no-json-data@1): the live stream of an  # axf-plugin:fixer-watch
# autonomous fixer run (fixer-run@1, framework/spec/FIXER-RUN.md) is kept one row per event, never as a JSON file.
#   events/<run>/<seq>.json         fixer_run_events    one row per event, keyed by run id + seq (unique); the five envelope
#                                                       fields and the node fields are columns, the rest of the event
#                                                       (detail, cost, timer, health, kill, snapshot state) is in extra
# `seq` is the only ordering key: a resume reads WHERE run_id = … AND seq > cursor ORDER BY seq. Write the path's <seq>
# zero-padded (8 digits) so a key listing sorts the same way.
FIXER_RUN_EVENT_COLS = [Col('v', type='int'), Col('run_id', 'run'), Col('seq', type='int'), Col('at'), Col('kind'), Col('id'), Col('parent'), Col('node'),
                        Col('status'), Col('title'), Col('stream'), Col('text')]
FIXER_RUN_EVENTS = RecordTable('fixer_run_events', 'plugins', FIXER_RUN_EVENT_COLS,
                               'fixer run events (fixer-run@1, plugins/fixer-watch/events/<run>/<seq>.json): one row per event of an autonomous fixer run, '
                               'keyed by run id + seq; the fields of each kind that are not columns in extra',
                               r'^fixer-watch/events/[^/]+/[^/]+\.json$')

# The overlay menu (overlay-menu@1, framework/spec/OVERLAY-MENU.md; namespace `phone`, the Phone Connect plugin's data,  # axf-plugin:phone-connect
# no-json-data@1): the drop-down menu of the phone overlay keeps its settings and the state each phone reports as rows.
#   overlay-menu/settings.json           phone_overlay_settings   one row: when it was last changed and by whom; the item order +
#                                                                 shown list, callRecord, bgVideo and bgAudio in extra
#   overlay-menu/state/<deviceId>.json   phone_overlay_state      one row per phone: the last overlay-menu@1 state it reported (when,
#                                                                 menu open, when the console took it); the items in extra
PHONE_OVERLAY_SETTINGS_COLS = [Col('schema', '$axf'), Col('updated_at', 'updatedAt'), Col('updated_by', 'updatedBy')]
PHONE_OVERLAY_STATE_COLS = [Col('schema', '$axf'), Col('device_id', 'deviceId'), Col('at'), Col('open', type='bool'), Col('received_at', 'receivedAt')]
PHONE_OVERLAY_SETTINGS = RecordTable('phone_overlay_settings', 'phone', PHONE_OVERLAY_SETTINGS_COLS,
                                     'overlay menu settings (overlay-menu@1, phone/overlay-menu/settings.json): one row, the item order and shown flags, '
                                     'call record mode, background video camera and quality, record my mic too (in extra)',
                                     r'^overlay-menu/settings\.json$')
PHONE_OVERLAY_STATE = RecordTable('phone_overlay_state', 'phone', PHONE_OVERLAY_STATE_COLS,
                                  'overlay menu state (overlay-menu@1, phone/overlay-menu/state/<deviceId>.json): one row per phone, the last state it '
                                  'reported (mic mute, call record, background video, background audio; the items in extra)',
                                  r'^overlay-menu/state/[^/]+\.json$')
PHONE_OVERLAY_TABLES = [PHONE_OVERLAY_SETTINGS, PHONE_OVERLAY_STATE]

# ci-skip@1 / main-hold@1 (namespace `ci-skip`): every decision to land a build without CI, and the hold on main that
# follows a skip (nothing new builds or lands until main is green again)
CI_SKIP_COLS = [Col('schema', '$axf'), Col('id'), Col('build'), Col('pr', type='int'), Col('rule'), Col('verdict'), Col('decided_by', 'decidedBy'),
                Col('at'), Col('head_sha', 'headSha'), Col('main_sha', 'mainSha')]
MAIN_HOLD_COLS = [Col('at'), Col('state'), Col('event'), Col('sha'), Col('conclusion'), Col('build'), Col('by')]
CI_SKIPS = RecordTable('ci_skips', 'ci-skip', CI_SKIP_COLS, 'CI skip decisions (ci-skip@1, ci-skip/skips/<id>.json): one row per decision to land a build without CI; reasons in extra',
                       r'^skips/[^/]+\.json$')
MAIN_HOLD = DocTable('main_hold', 'ci-skip', 'main-hold.json', {'history': ListSpec('main_hold', MAIN_HOLD_COLS, 'history')},
                     'the hold on main after a CI skip (main-hold@1, ci-skip/main-hold.json): the one state document (state, since, skip, fix, patchedSha, repull) '
                     'in store_heads; one row per entry of its history list')

# account-switch@1 (namespace `accounts`): every time a job moved to another Claude account on a limit, or had to wait
# for one (framework/spec/ACCOUNT-SWITCH.md). The waiting list is the rows whose outcome is `waiting`.
ACCOUNT_SWITCH_COLS = [Col('schema', '$axf'), Col('id'), Col('job_kind', 'jobKind'), Col('job'), Col('build'), Col('step'), Col('from_account', 'from'), Col('to_account', 'to'),
                       Col('to_kind', 'toKind'), Col('model'), Col('why'), Col('at'), Col('reset_at', 'resetAt'), Col('outcome'), Col('wait_reason', 'waitReason'),
                       Col('retry_at', 'retryAt'), Col('resumed_at', 'resumedAt'), Col('resumed_on', 'resumedOn'), Col('decided_by', 'by')]
ACCOUNT_SWITCHES = RecordTable('account_switches', 'accounts', ACCOUNT_SWITCH_COLS,
                               'Claude account switches (account-switch@1, accounts/switches/<id>.json): one row per job that moved to another account on a credit or usage '
                               'limit, or that waits for one; the matched message and the overflow flag in extra',
                               r'^switches/[^/]+\.json$')

# lander-stall@1 (namespace `lander`): a lander line repeated N passes in a row with no change of head, PR or status
# is a stall. The watchdog writes one row per stall (deploy/watchdog), acts on it and alerts the phone; the row stays
# when the stall clears (state `cleared`, who cleared it and when). Rows only: no JSON data file is the source.
LANDER_STALL_STATES = ('stalled', 'cleared')
LANDER_STALL_COLS = [Col('schema', '$axf'), Col('id'), Col('build'), Col('line'), Col('passes', type='int'), Col('since'), Col('last_seen_at', 'lastSeenAt'),
                     Col('state'), Col('action'), Col('alerted_at', 'alertedAt'), Col('cleared_by', 'clearedBy'), Col('cleared_at', 'clearedAt')]
LANDER_STALLS = RecordTable('lander_stalls', 'lander', LANDER_STALL_COLS,
                            'lander stalls (lander-stall@1, lander/stalls/<id>.json): one row per stall, a lander line repeated pass after pass with no change '
                            '(build, line, passes, since, last seen, state stalled or cleared, the action taken, when the phone was alerted, who cleared it and when)',
                            r'^stalls/[^/]+\.json$')

# build-reach@1 (namespace `console`, keys watchdog/build-reach/<finding id>.json): a build the pipeline summary shows that
# pipeline_build can't open or archive can't find, or a summary activeCount that differs from the Active tab. The
# watchdog writes one row per finding (deploy/watchdog/watches/build-reach.mjs) and alerts the phone once when it opens;
# the row stays when the finding clears (state `cleared`), so a finding that comes back opens and alerts again.
BUILD_REACH_COLS = [Col('schema', '$axf'), Col('id'), Col('kind'), Col('build'), Col('title'), Col('status'), Col('why'), Col('state'),
                    Col('first_seen_at', 'firstSeenAt'), Col('last_seen_at', 'lastSeenAt'), Col('passes', type='int'), Col('alerted_at', 'alertedAt'),
                    Col('cleared_by', 'clearedBy'), Col('cleared_at', 'clearedAt')]
BUILD_REACH = RecordTable('watchdog_build_reach', 'console', BUILD_REACH_COLS,
                          'build reach findings (build-reach@1, console/watchdog/build-reach/<id>.json): one row per finding of the watchdog\'s build reach watch '
                          '(kind detail, archive or active-count; the build, why, state open or cleared, first and last seen, when the phone was alerted)',
                          r'^watchdog/build-reach/[^/]+\.json$')

# X Gallery (xgallery.amberxai.com; namespace `xgallery`, no-json-data@1): the photo and video gallery keeps everything
# it shows as rows from its first write. One key is one row; keys under xgallery/:
#   media/<id>.json                             xg_media        one photo or video; `blob` and `thumb` are the data-store
#                                                               keys of its bytes and its thumbnail (blobs under xgallery/files/)
#   albums/<id>.json                            xg_albums       one album; `cover` is a media id; private albums stay out of the feed
#   album-items/<albumId>/<mediaId>.json        xg_album_items  one photo or video in an album, ordered by position
#   posts/<id>.json                             xg_posts        one post of the main feed
#   post-media/<postId>/<mediaId>.json          xg_post_media   one photo or video on a post, ordered by position
#   comments/<id>.json                          xg_comments     one visitor comment on a photo, video or post
#   likes/<targetType>/<targetId>/<visitorId>.json  xg_likes    one like: a visitor likes a target once (unique index)
#   shares/<id>.json                            xg_shares       one private link to an album; `passwordHash` only when the
#                                                               link has a password (never the password), revoked links stay as rows
# The media bytes are blobs in the same namespace; nothing here is a JSON file.
_XG = 'xgallery'
XG_MEDIA_COLS = [Col('id'), Col('kind'), Col('blob'), Col('thumb'), Col('width', type='int'), Col('height', type='int'), Col('duration', type='num'),
                 Col('caption'), Col('created_at', 'createdAt')]
XG_ALBUM_COLS = [Col('id'), Col('title'), Col('cover'), Col('private', type='bool'), Col('created_at', 'createdAt')]
XG_ALBUM_ITEM_COLS = [Col('album_id', 'albumId'), Col('media_id', 'mediaId'), Col('position', type='int')]
XG_POST_COLS = [Col('id'), Col('text'), Col('created_at', 'createdAt')]
XG_POST_MEDIA_COLS = [Col('post_id', 'postId'), Col('media_id', 'mediaId'), Col('position', type='int')]
XG_COMMENT_COLS = [Col('id'), Col('target_type', 'targetType'), Col('target_id', 'targetId'), Col('name'), Col('text'), Col('visitor_id', 'visitorId'),
                   Col('hidden', type='bool'), Col('created_at', 'createdAt')]
XG_LIKE_COLS = [Col('target_type', 'targetType'), Col('target_id', 'targetId'), Col('visitor_id', 'visitorId')]
XG_SHARE_COLS = [Col('id'), Col('album_id', 'albumId'), Col('token'), Col('password_hash', 'passwordHash'), Col('revoked', type='bool'), Col('created_at', 'createdAt')]
XG_MEDIA = RecordTable('xg_media', _XG, XG_MEDIA_COLS,
                       'X Gallery media (xgallery/media/<id>.json): one row per photo or video (kind photo or video), with the keys of its blob and its thumbnail',
                       r'^media/[^/]+\.json$')
XG_ALBUMS = RecordTable('xg_albums', _XG, XG_ALBUM_COLS,
                        'X Gallery albums (xgallery/albums/<id>.json): one row per album; private albums never show in the public feed',
                        r'^albums/[^/]+\.json$')
XG_ALBUM_ITEMS = RecordTable('xg_album_items', _XG, XG_ALBUM_ITEM_COLS,
                             'X Gallery album items (xgallery/album-items/<albumId>/<mediaId>.json): one row per photo or video in an album, ordered by position',
                             r'^album-items/[^/]+/[^/]+\.json$')
XG_POSTS = RecordTable('xg_posts', _XG, XG_POST_COLS, 'X Gallery posts (xgallery/posts/<id>.json): one row per post of the main feed',
                       r'^posts/[^/]+\.json$')
XG_POST_MEDIA = RecordTable('xg_post_media', _XG, XG_POST_MEDIA_COLS,
                            'X Gallery post media (xgallery/post-media/<postId>/<mediaId>.json): one row per photo or video on a post, ordered by position',
                            r'^post-media/[^/]+/[^/]+\.json$')
XG_COMMENTS = RecordTable('xg_comments', _XG, XG_COMMENT_COLS,
                          'X Gallery comments (xgallery/comments/<id>.json): one row per visitor comment on a photo, video or post (target_type media or post); hidden ones stay as rows',
                          r'^comments/[^/]+\.json$')
XG_LIKES = RecordTable('xg_likes', _XG, XG_LIKE_COLS,
                       'X Gallery likes (xgallery/likes/<targetType>/<targetId>/<visitorId>.json): one row per like, one per visitor and target',
                       r'^likes/[^/]+/[^/]+/[^/]+\.json$')
XG_SHARES = RecordTable('xg_shares', _XG, XG_SHARE_COLS,
                        'X Gallery share links (xgallery/shares/<id>.json): one row per private link to an album, with its token, an optional password hash and whether it is revoked',
                        r'^shares/[^/]+\.json$')
XG_TABLES = [XG_MEDIA, XG_ALBUMS, XG_ALBUM_ITEMS, XG_POSTS, XG_POST_MEDIA, XG_COMMENTS, XG_LIKES, XG_SHARES]

# The tables behind the Tighten Up Watchdog rule decisions (build watchdog-rule-support-builds). One item is one row;
# every namespace starts in `local` mode (the store default) and moves local → shadow → cutover through data-mode.
#   features/<id>.json                               features           features@1: one row per feature (the catalog, the feature
#                                                                       tracker and the Shipped features manifests become these rows)
#   settings-store/<plugin>/<id>.json                settings_store     settings-store@1: one row per setting or switch a plugin
#                                                                       registers; `default`, `value` and `rules` (rule ids) in extra
#   plugins/gate/build-rules/store.json              build_rules        build-rules-store@1: one row per rule (list `rules`, keyed by  # axf-plugin:gate
#                                                                       id, in tab order); rev, at, updatedBy, seededFrom in store_heads
#   plugins/rule-decisions/decisions/<id>.json       rule_decisions     one row per rule the review decided on: kept or not, the      # axf-plugin:rule-decisions
#                                                                       decision, its type, who decided; conflicts and reasons in extra
#   plugins/rule-decisions/log/<id>.json             rule_decision_log  one row per entry of the rule decision log                    # axf-plugin:rule-decisions
FEATURE_COLS = [Col('schema', '$axf'), Col('id'), Col('title'), Col('status'), Col('kind'), Col('area'), Col('category'), Col('module'), Col('plugin'), Col('app'),
                Col('wave', type='int'), Col('build'), Col('branch'), Col('pr', type='int'), Col('source'), Col('shipped_at', 'shippedAt'),
                Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt'), Col('updated_by', 'updatedBy')]
FEATURES = RecordTable('features', 'features', FEATURE_COLS,
                       'features (features@1, features/<id>.json): one row per feature with its status, where it lives (area, module, plugin, app) and the build, '
                       'branch and PR that shipped it; everything else a feature carries in extra')
SETTINGS_STORE_COLS = [Col('schema', '$axf'), Col('id'), Col('plugin'), Col('label'), Col('value_type', 'type'), Col('owner_only', 'ownerOnly', 'bool'),
                       Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt'), Col('updated_by', 'updatedBy')]
SETTINGS_STORE = RecordTable('settings_store', 'settings-store', SETTINGS_STORE_COLS,
                             'the one settings store (settings-store@1, settings-store/<plugin>/<id>.json): one row per setting or switch a plugin registers '
                             '(id, plugin, type, owner-only); its default, its value and the rule ids it is tied to in extra')
_GATE = 'gate/'                                                                                                      # axf-plugin:gate
BUILD_RULE_COLS = [Col('schema', '$axf'), Col('id'), Col('title'), Col('text'), Col('doer'), Col('kind'), Col('phase'), Col('enabled', type='bool'), Col('check_cmd', 'check'),
                   Col('autofix'), Col('brief_block', 'briefBlock'), Col('applies'), Col('rev', type='int'), Col('created_at', 'createdAt'), Col('updated_at', 'updatedAt'),
                   Col('updated_by', 'updatedBy'), Col('note')]
BUILD_RULES = DocTable('build_rules', 'plugins', _GATE + 'build-rules/store.json', {'rules': ListSpec('build_rules', BUILD_RULE_COLS, 'rules', key='id')},
                       'the build rules the VPS owns (build-rules-store@1, plugins/gate/build-rules/store.json): one row per rule keyed by its id, in tab order '  # axf-plugin:gate
                       '(doer, kind, phase, enabled, check, autofix, brief block); when and sources in extra, the store rev and seededFrom in store_heads')
RULE_DECISION_COLS = [Col('schema', '$axf'), Col('id'), Col('number', type='int'), Col('title'), Col('kept', type='bool'), Col('decision'),
                      Col('decision_type', 'decisionType'), Col('decided_by', 'decidedBy'), Col('decided_at', 'decidedAt'), Col('why_kept', 'whyKept'),
                      Col('updated_at', 'updatedAt')]
RULE_DECISION_LOG_COLS = [Col('schema', '$axf'), Col('id'), Col('rule'), Col('at'), Col('by'), Col('action'), Col('decision'), Col('decision_type', 'decisionType'),
                          Col('note')]
RULE_DECISIONS = RecordTable('rule_decisions', 'plugins', RULE_DECISION_COLS,
                             'rule decisions (plugins/rule-decisions/decisions/<id>.json): one row per rule or item the Tighten Up Watchdog review decided on '  # axf-plugin:rule-decisions
                             '(kept or not, the decision, its type, who decided and when, why one was kept); what is behind it and the conflicting rules in extra',
                             r'^rule-decisions/decisions/[^/]+\.json$')                                                 # axf-plugin:rule-decisions
RULE_DECISION_LOG = RecordTable('rule_decision_log', 'plugins', RULE_DECISION_LOG_COLS,
                                'the rule decision log (plugins/rule-decisions/log/<id>.json): one row per entry (the rule, when, who, the action, the decision '  # axf-plugin:rule-decisions
                                'and its type, a note); before and after in extra',
                                r'^rule-decisions/log/[^/]+\.json$')                                                    # axf-plugin:rule-decisions
RULE_SUPPORT_TABLES = [FEATURES, SETTINGS_STORE, BUILD_RULES, RULE_DECISIONS, RULE_DECISION_LOG]

TABLES: list = [BUILD_ITEMS, BUILD_IDS, BUILDS, UI_REVIEW, CONTROL, SETTINGS, PLANNER, NOTES, AGENT_SLOTS, CATALOG_FEATURES, CATALOG_LIBRARIES, PROJECT_RULES, SESSIONS, CODEBASE_CHANGES,
                 CI_SKIPS, MAIN_HOLD, ACCOUNT_SWITCHES, LANDER_STALLS, BUILD_REACH, *RULE_SUPPORT_TABLES,
                 PLAN_ITEMS, PLAN_PROFILES, PLAN_PROJECTS, PROJECTS, PLAN_MEDIA, PLANNER_HISTORY, PLANNER_CATEGORIES, PLANNER_LISTS, PLANNER_TREE,
                 *AUTOFIX_TABLES, FIXER_RUN_EVENTS, *PHONE_OVERLAY_TABLES, *XG_TABLES]
_BY_NAME = {t.name: t for t in TABLES}
# Tables a key already stored elsewhere (records, blobs) moves into on connect (PgStore._backfill): the ones added after
# the first copy. A table joins this list the release it is added; the backfill is idempotent and checks every key.
BACKFILL = {'build_items', 'build_ids', 'ci_skips', 'main_hold', 'account_switches', 'lander_stalls', 'watchdog_build_reach', 'agent_slots', 'sessions', 'codebase_changes', 'catalog_features', 'catalog_libraries', 'project_rules', 'plan_items', 'plan_profiles', 'plan_projects', 'projects', 'plan_media', 'planner_history', 'planner_categories', 'planner_lists', 'planner_tree',
            *(t.name for t in AUTOFIX_TABLES), 'fixer_run_events', *(t.name for t in PHONE_OVERLAY_TABLES), *(t.name for t in XG_TABLES),
            *(t.name for t in RULE_SUPPORT_TABLES)}

HOLDS = {
    'keys': 'every key: kind, rev, etag, when, who, size, content type, tombstone, which table holds its body',
    'records': 'records no domain table claims (JSONB)',
    'blobs': 'blob bytes, content-addressed',
    'journal': 'every journal line (entry JSONB + the stored line); append-only by trigger',
    'history': 'earlier revs of records and blobs (restore)',
    'changes': 'the change feed (watch, since)',
    'idem': 'idempotent appends',
    'meta': 'engine state (feed floor)',
    'store_heads': 'the fields of a decomposed document that are not rows',
    'build_steps': 'steps of each build (one row per step, under the build id)',
    'build_notes': 'notes of each build (one row per note: at, text, under the build id)',
    'control_tabs': 'tabs of each tab group in the control registry',
    'mirror_runs': 'each SQLite mirror run: source, tables, row counts, result',
    'session_messages': 'prompts of each archived session (one row per prompt, under the session key)',
    'tracker': 'view: the feature tracker (tracker@1 status board) over catalog_features; tracker.json is generated from it, not stored',
    'planner_shipped': 'view: the Plan Studio shipped log (journal planner/shipped-log), one row per line',
    'build_store': 'view: the rows of the active build store profile (build_items joined to its active-profile row): what every builds and plans read shows',
    'build_store_profiles': 'view: each build store profile with its plans, builds and rows per status, and which one is active',
}

# Run before SCHEMA_SQL on a database made by an earlier version (pg.py PgStore._connect): the builds rows move from
# position-keyed (section, pos) to id-keyed (section, rid) with steps and notes under the id, and every list table gets
# `children_lifted` (JSONB, one flag per child list) in place of the single `child_lifted` flag. Idempotent.
MIGRATE_V2_SQL = """
DO $$
BEGIN
  IF to_regclass('builds') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'builds' AND column_name = 'rid') THEN
    ALTER TABLE builds RENAME TO builds_v1;
    ALTER TABLE build_steps RENAME TO build_steps_v1;
  END IF;
END $$;
"""
MIGRATE_V2_LISTS = ['ui_review_items', 'control_targets']


def migrate_v2(conn) -> dict:
    """Finish the move after SCHEMA_SQL made the new tables: rows of builds_v1 (+ build_steps_v1) are rewritten keyed by id."""
    out = {'builds': 0, 'lists': []}
    cur = conn.cursor()
    for t in MIGRATE_V2_LISTS:
        cur.execute("SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = %s AND column_name = 'child_lifted'", (t,))
        if cur.fetchone():
            cur.execute(f'ALTER TABLE "{t}" ADD COLUMN IF NOT EXISTS children_lifted JSONB')
            ckey = next((s.child[0] for s in CONTROL.lists.values() if s.table == t and s.child), 'items')
            cur.execute(f'UPDATE "{t}" SET children_lifted = jsonb_build_object(%s::text, child_lifted) WHERE children_lifted IS NULL AND child_lifted IS NOT NULL', (ckey,))
            cur.execute(f'ALTER TABLE "{t}" DROP COLUMN child_lifted')
            out['lists'].append(t)
    cur.execute("SELECT to_regclass('builds_v1') AS t")
    if cur.fetchone()['t'] is None:
        return out
    spec = BUILDS.lists['builds']
    old_step_cols = STEP_COLS
    cur.execute('SELECT * FROM build_steps_v1 ORDER BY parent_pos, pos')
    steps: dict[int, list[dict]] = {}
    for row in cur.fetchall():
        steps.setdefault(row['parent_pos'], []).append(unlift(row, old_step_cols, row['extra']))
    cur.execute('SELECT * FROM builds_v1 ORDER BY pos')
    items = []
    for row in cur.fetchall():
        item = unlift(row, BUILD_COLS, row['extra'])
        if row.get('child_lifted'):
            item['steps'] = steps.get(row['pos'], [])
        items.append(item)
    BUILDS._write_list(cur, spec, items)  # noqa: SLF001 (same module family)
    cur.execute('DROP TABLE build_steps_v1')
    cur.execute('DROP TABLE builds_v1')
    out['builds'] = len(items)
    return out


SCHEMA_SQL = '\n'.join(t.ddl() for t in TABLES) + """
CREATE TABLE IF NOT EXISTS store_heads (ns TEXT NOT NULL, path TEXT NOT NULL, head JSONB NOT NULL, lists JSONB NOT NULL, PRIMARY KEY (ns, path));
CREATE TABLE IF NOT EXISTS mirror_runs (id BIGSERIAL PRIMARY KEY, prefix TEXT NOT NULL, source TEXT NOT NULL, at TEXT NOT NULL, tables JSONB NOT NULL, ok BOOLEAN NOT NULL, error TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS builds_status ON builds (status);
CREATE INDEX IF NOT EXISTS build_steps_parent ON build_steps (section, parent_rid);
CREATE INDEX IF NOT EXISTS build_notes_parent ON build_notes (section, parent_rid);
CREATE INDEX IF NOT EXISTS ui_review_items_id ON ui_review_items (id);
CREATE INDEX IF NOT EXISTS ui_review_items_status ON ui_review_items (status);
CREATE INDEX IF NOT EXISTS control_targets_address ON control_targets (address);
CREATE INDEX IF NOT EXISTS planner_items_status ON planner_items (status);
CREATE OR REPLACE VIEW build_journal AS
  SELECT ns, path, seq, at, actor, entry->>'action' AS action, entry->>'note' AS note, entry->>'by' AS who, (entry->>'rev') AS store_rev, entry->'builds' AS builds, entry
  FROM journal WHERE ns = 'builds' AND path LIKE 'journal/%';
CREATE INDEX IF NOT EXISTS plan_items_status ON plan_items (status);
CREATE INDEX IF NOT EXISTS sessions_started ON sessions (started_at);
CREATE INDEX IF NOT EXISTS codebase_changes_created ON codebase_changes (created_at);
CREATE INDEX IF NOT EXISTS autofix_runs_state ON autofix_runs (state);
CREATE INDEX IF NOT EXISTS autofix_activities_run ON autofix_activities (run_id, started_at);
CREATE INDEX IF NOT EXISTS autofix_activities_state ON autofix_activities (state);
CREATE INDEX IF NOT EXISTS autofix_terminal_run ON autofix_terminal (run_id, seq);
CREATE INDEX IF NOT EXISTS autofix_missing_notified ON autofix_missing (notified);
CREATE UNIQUE INDEX IF NOT EXISTS fixer_run_events_run_seq ON fixer_run_events (run_id, seq);
CREATE INDEX IF NOT EXISTS fixer_run_events_kind ON fixer_run_events (run_id, kind, seq);
CREATE UNIQUE INDEX IF NOT EXISTS xg_media_id ON xg_media (id);
CREATE INDEX IF NOT EXISTS xg_media_kind_created ON xg_media (kind, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS xg_albums_id ON xg_albums (id);
CREATE INDEX IF NOT EXISTS xg_albums_private_created ON xg_albums (private, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS xg_album_items_album_media ON xg_album_items (album_id, media_id);
CREATE INDEX IF NOT EXISTS xg_album_items_album_position ON xg_album_items (album_id, position);
CREATE INDEX IF NOT EXISTS xg_album_items_media ON xg_album_items (media_id);
CREATE UNIQUE INDEX IF NOT EXISTS xg_posts_id ON xg_posts (id);
CREATE INDEX IF NOT EXISTS xg_posts_created ON xg_posts (created_at);
CREATE UNIQUE INDEX IF NOT EXISTS xg_post_media_post_media ON xg_post_media (post_id, media_id);
CREATE INDEX IF NOT EXISTS xg_post_media_post_position ON xg_post_media (post_id, position);
CREATE INDEX IF NOT EXISTS xg_post_media_media ON xg_post_media (media_id);
CREATE UNIQUE INDEX IF NOT EXISTS xg_comments_id ON xg_comments (id);
CREATE INDEX IF NOT EXISTS xg_comments_target ON xg_comments (target_type, target_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS xg_likes_target_visitor ON xg_likes (target_type, target_id, visitor_id);
CREATE UNIQUE INDEX IF NOT EXISTS xg_shares_id ON xg_shares (id);
CREATE UNIQUE INDEX IF NOT EXISTS xg_shares_token ON xg_shares (token);
CREATE INDEX IF NOT EXISTS xg_shares_album ON xg_shares (album_id);
CREATE OR REPLACE VIEW tracker AS
  SELECT path, rid AS id, status, wave, module, COALESCE(notes, note) AS notes, extra
  FROM catalog_features WHERE ns = 'console' AND list = '*';
CREATE OR REPLACE VIEW planner_shipped AS
  SELECT seq, at, actor, entry->>'build' AS build, entry->>'plan' AS plan, entry->>'id' AS id, (entry->>'ok')::boolean AS ok,
         entry->>'source' AS source, entry->>'why' AS why, entry
  FROM journal WHERE ns = 'planner' AND path = 'shipped-log';
CREATE INDEX IF NOT EXISTS build_items_profile_status ON build_items (profile, status);
CREATE INDEX IF NOT EXISTS build_items_build ON build_items (profile, build_id);
CREATE OR REPLACE VIEW build_store AS
  SELECT i.* FROM build_items i
  JOIN build_items a ON a.ns = 'builds' AND a.path = 'items/_store/active.json' AND a.profile = i.profile
  WHERE i.ns = 'builds' AND i.kind IN ('plan', 'build');
CREATE OR REPLACE VIEW build_store_profiles AS
  SELECT i.profile,
         EXISTS (SELECT 1 FROM build_items a WHERE a.ns = 'builds' AND a.path = 'items/_store/active.json' AND a.profile = i.profile) AS active,
         COUNT(*) AS rows, COUNT(*) FILTER (WHERE i.extra ? 'plan') AS plans, COUNT(*) FILTER (WHERE i.extra ? 'build') AS builds,
         COUNT(*) FILTER (WHERE i.status = 'plan') AS plan, COUNT(*) FILTER (WHERE i.status = 'pending') AS pending,
         COUNT(*) FILTER (WHERE i.status = 'queued') AS queued, COUNT(*) FILTER (WHERE i.status = 'building') AS building,
         COUNT(*) FILTER (WHERE i.status = 'built') AS built, COUNT(*) FILTER (WHERE i.status = 'landed') AS landed,
         COUNT(*) FILTER (WHERE i.status = 'failed') AS failed, COUNT(*) FILTER (WHERE i.status = 'archived') AS archived
  FROM build_items i WHERE i.ns = 'builds' AND i.kind IN ('plan', 'build') GROUP BY i.profile;
CREATE OR REPLACE VIEW note_history AS
  SELECT ns, path, seq, at, actor, entry FROM journal WHERE ns = 'notes' AND path LIKE '_history/%';
"""


def table_for(ns: str, path: str, kind: str, content_type: str, body: bytes):
    for t in TABLES:
        if t.match(ns, path, kind, content_type or '', body):
            return t
    return None


def by_name(name: str):
    return _BY_NAME.get(name)


def describe(name: str, mirrors: dict[str, str]) -> str:
    if name in _BY_NAME:
        return _BY_NAME[name].holds
    if name in HOLDS:
        return HOLDS[name]
    for key, prefix in mirrors.items():
        if name.startswith(prefix + '_'):
            return f'table {name[len(prefix) + 1:]} of {key}, mirrored row for row'
    return ''


# ── SQLite mirror ────────────────────────────────────────────────────────────────────────────────────────────────────

DEFAULT_MIRROR = 'plugins/shipped-features/ledger.sqlite=ledger,plugins/chat-viewer/chats.db=chats'
_IDENT = re.compile(r'[^a-z0-9_]')


def mirror_map(env: dict | None = None) -> dict[str, str]:
    """`AXF_DATA_MIRROR`: `<key>=<prefix>,…` — which uploaded SQLite files become rows and under which table prefix."""
    env = env or os.environ
    out = {}
    for part in (env.get('AXF_DATA_MIRROR') or DEFAULT_MIRROR).split(','):
        if '=' in part:
            k, _, p = part.strip().partition('=')
            if k and _IDENT.sub('', p.lower()) == p and p:
                out[k] = p
    return out


def _pg_type(decl: str, col: str) -> str:
    d = (decl or '').upper()
    if col == 'doc':
        return 'JSONB'
    if 'INT' in d:
        return 'BIGINT'
    if any(x in d for x in ('REAL', 'FLOA', 'DOUB')):
        return 'DOUBLE PRECISION'
    if 'BLOB' in d:
        return 'BYTEA'
    return 'TEXT'


def _convert(v: Any, pg: str) -> Any:
    if v is None:
        return None
    if pg == 'JSONB':
        return Jsonb(json.loads(v) if isinstance(v, str) else v)
    if pg == 'TEXT':
        return v if isinstance(v, str) else (v.decode('utf-8', 'replace') if isinstance(v, (bytes, memoryview)) else str(v))
    if pg == 'BIGINT':
        return int(v) if not isinstance(v, (bytes, memoryview)) else int(bytes(v))
    if pg == 'DOUBLE PRECISION':
        return float(v)
    if pg == 'BYTEA':
        return bytes(v) if isinstance(v, (bytes, memoryview)) else str(v).encode('utf-8')
    return v


def _sqlite_tables(db: sqlite3.Connection) -> list[tuple[str, list[dict]]]:
    rows = db.execute("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").fetchall()
    virtual = [n for n, s in rows if (s or '').upper().startswith('CREATE VIRTUAL TABLE')]
    out = []
    for name, _sql in rows:
        if name in virtual or any(name.startswith(v + '_') for v in virtual):
            continue  # full-text indexes and their shadow tables are rebuilt by the plugin, not data
        cols = [{'name': c[1], 'type': c[2], 'pk': c[5]} for c in db.execute(f'PRAGMA table_info("{name}")')]
        out.append((name, cols))
    return out


# Every DDL / TRUNCATE a mirror run takes waits at most this long for a table lock (see _copy_table).
MIRROR_LOCK_TIMEOUT = '5s'


def mirror_sqlite_bytes(cur, prefix: str, body: bytes, source: str, at: str) -> dict:
    with tempfile.NamedTemporaryFile(suffix='.sqlite', delete=False) as f:
        f.write(body)
        tmp = f.name
    try:
        return mirror_sqlite_file(cur, prefix, tmp, source, at)
    finally:
        os.unlink(tmp)


def mirror_sqlite_file(cur, prefix: str, path: str, source: str, at: str) -> dict:
    """Every table of the SQLite file → `<prefix>_<table>` (full refresh under a savepoint, row counts checked)."""
    run = {'$axf': 'data-mirror-run@1', 'prefix': prefix, 'source': source, 'at': at, 'tables': {}, 'ok': True, 'error': ''}
    db = sqlite3.connect(f'file:{path}?mode=ro&immutable=1', uri=True)
    try:
        for name, cols in _sqlite_tables(db):
            target = f'{prefix}_{_IDENT.sub("_", name.lower())}'
            want = db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
            types = {c['name']: _pg_type(c['type'], c['name']) for c in cols}
            try:
                with cur.connection.transaction():
                    _copy_table(cur, db, name, cols, target, types)
            except pg_errors.LockNotAvailable:
                # a backup (pg_dump) holds the table: not a typing problem, so no text-column retry. That retry's DROP
                # waited on the same lock with no timeout, inside the store's write lock, and stalled every API call
                # for 13 minutes (Nov 20 2026: builds-store patches timed out client-side). The run fails; the next retries.
                raise
            except Exception as e:  # noqa: BLE001 — dynamic typing: retry the table with text columns
                with cur.connection.transaction():
                    cur.execute(f"SET LOCAL lock_timeout = '{MIRROR_LOCK_TIMEOUT}'")
                    cur.execute(f'DROP TABLE IF EXISTS "{target}"')
                    _copy_table(cur, db, name, cols, target, {c['name']: ('BYTEA' if types[c['name']] == 'BYTEA' else 'TEXT') for c in cols})
                run['tables'][name] = {'rows': want, 'note': f'text columns ({type(e).__name__})'}
            cur.execute(f'SELECT COUNT(*) AS n FROM "{target}"')
            got = cur.fetchone()['n']
            run['tables'].setdefault(name, {})['rows'] = got
            if got != want:
                raise RuntimeError(f'{name}: {want} rows in the file, {got} copied')
    except Exception as e:  # noqa: BLE001
        run.update(ok=False, error=f'{type(e).__name__}: {e}'[:300])
    finally:
        db.close()
    cur.execute('INSERT INTO mirror_runs (prefix, source, at, tables, ok, error) VALUES (%s, %s, %s, %s, %s, %s)', (prefix, source, at, Jsonb(run['tables']), run['ok'], run['error']))
    if not run['ok']:
        raise RuntimeError(run['error'])
    return run


def _copy_table(cur, db: sqlite3.Connection, name: str, cols: list[dict], target: str, types: dict[str, str]) -> None:
    # TRUNCATE / ALTER need an exclusive lock; a pg_dump (backup) holds a share lock for many minutes. The mirror runs
    # inside the store's write lock, so waiting would stall every API call (Nov 19 2026: a backup + a ledger mirror held
    # axf-data for 10 min). Give up after a few seconds instead: the run fails, is logged, and the next upload retries.
    cur.execute(f"SET LOCAL lock_timeout = '{MIRROR_LOCK_TIMEOUT}'")
    pk = [c['name'] for c in sorted((c for c in cols if c['pk']), key=lambda c: c['pk'])]
    ddl = ', '.join(f'"{c["name"]}" {types[c["name"]]}' for c in cols)
    cur.execute(f'CREATE TABLE IF NOT EXISTS "{target}" ({ddl}{", PRIMARY KEY (" + ", ".join(chr(34) + p + chr(34) for p in pk) + ")" if pk else ""})')
    for c in cols:
        cur.execute(f'ALTER TABLE "{target}" ADD COLUMN IF NOT EXISTS "{c["name"]}" {types[c["name"]]}')
    cur.execute(f'TRUNCATE "{target}"')
    names = ', '.join(f'"{c["name"]}"' for c in cols)
    order = [c['name'] for c in cols]
    with cur.copy(f'COPY "{target}" ({names}) FROM STDIN') as cp:
        for row in db.execute(f'SELECT {", ".join(chr(34) + n + chr(34) for n in order)} FROM "{name}"'):
            cp.write_row(tuple(_convert(v, types[n]) for v, n in zip(row, order)))


def mirror_runs(st) -> list[dict]:
    """The newest run per prefix (data-tables@1 → mirrors)."""
    rows = st.fetchall('SELECT DISTINCT ON (prefix) prefix, source, at, tables, ok, error FROM mirror_runs ORDER BY prefix, id DESC')
    return [{'prefix': r['prefix'], 'source': r['source'], 'at': r['at'], 'tables': r['tables'], 'ok': r['ok'], 'error': r['error']} for r in rows]
