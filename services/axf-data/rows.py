"""Row queries (GET /v1/rows/<namespace>, PATCH /v1/rows/<namespace>/<id>): one page of a store's rows, not the store.

A caller that wants the queued builds, or one build, used to GET builds/store.json (every build, every step, every note)
and filter in its own memory. Here the filter, the order and the page run in the database, against the rows tables.py
keeps for a DocTable (the builds store, UI Review items, the control registry, agent slots) or a RecordTable (settings,
planner items, project manifests, the change log):

  id       exact match on the row's id (a keyed list: its key; a RecordTable: the `id` field or the key's path)
  where    field=value on a top-level field: a lifted column where there is one, `extra` otherwise, compared as text;
           `a.b.c` reaches into an object the row holds (`build.status=running` on a build_items row)
  fields   projection: only these fields come back (child lists such as `steps` are read only when asked for); a
           dotted field brings back that one value inside its object (`build.branch`), not the object
  order    field | -field (dotted too), then the stored order (list position, or the key's path)
  limit    default 50, at most 500; offset

On Postgres every one of those is SQL (WHERE / ORDER BY / LIMIT / OFFSET, a second query for the page's child rows).
The SQLite engine has no row tables (a document is one body), so there the same answer is computed from the document:
the twin of the SQL below, the way store.Store.patch is the twin of pg.PgStore.patch.

A row is the item exactly as it sits in the document. Two address fields are added where the item alone does not say
where it lives: `_list` on a table that holds several lists (control_targets, agent_slots) and `_path` on a RecordTable
row (the key's path). Both can be used in `where` and `order`.

The builds after the one table (build-item@1, tables.BUILD_ITEMS): a plan or a build is one `build_items` row, the
build record under its `build` field. `build_items` is every profile's rows (head, tree and active-profile rows
included); `build_store` is what every reader wants: the plan and build rows of the ACTIVE build store profile (the
twin of the SQL view of the same name). `builds` stays the table of the `builds/store.json` document, which after the
cut is a read-only projection: a patch to a store that says `movedTo` is refused.

PATCH merges a JSON object into one row (top-level fields replace; nothing is removed) and answers the updated row. The
write goes through the store's own write path (data-patch@1 for a keyed list, a put with the etag read otherwise), so
the record's rev, etag, history, change feed and the shadow mirror move exactly as they do for any other write.
`deep` merges objects field by field instead (`{"build": {"status": "running"}}` sets one field of the build and
leaves its steps alone); lists and scalars still replace. A build_items row keeps its summary fields (status, state,
title, priority, pos…) worked out from its plan and build on every patch, as its other writers do (compose_row).
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Callable

import tables as T
from migrations.m0004_build_items import ACTIVE_PATH, compose_row
from store import Caller, DataError, canonical

DEFAULT_LIMIT, MAX_LIMIT = 50, 500
MAX_TERMS = 50          # ids, where terms and fields per query
LIST, PATH = '_list', '_path'


# ── which table a rows namespace names ───────────────────────────────────────────────────────────────────────────────

class ActiveBuilds(T.RecordTable):
    """`build_store`: the plan and build rows of the active build store profile. Not a table of its own (it is absent
    from tables.TABLES): build_items narrowed the way the SQL view build_store narrows it."""
    KINDS = ('plan', 'build')

    def __init__(self):
        b = T.BUILD_ITEMS
        self.name, self.table, self.ns, self.cols, self.path_re = 'build_store', b.name, b.ns, b.cols, b.path_re
        self.holds = 'the rows of the active build store profile (build_items joined to its active-profile row)'


BUILD_STORE = ActiveBuilds()


def _is_build_items(t) -> bool:
    return t is T.BUILD_ITEMS or t is BUILD_STORE


def _sources() -> dict[str, Any]:
    """name → table: every DocTable / RecordTable by its table name, and by its data namespace when it is the only one
    there (`ui-review`, `settings`, `planner`, `changes`; `builds`, `console`, `plugins` and `ci-skip` hold several, so
    those go by table name), plus the view `build_store`."""
    row_tables = [t for t in T.TABLES if isinstance(t, (T.DocTable, T.RecordTable))]
    out: dict[str, Any] = {}
    by_ns: dict[str, list] = {}
    for t in row_tables:
        by_ns.setdefault(t.ns, []).append(t)
    for ns, ts in by_ns.items():
        if len(ts) == 1:
            out[ns] = ts[0]
    for t in row_tables:
        out[t.name] = t
    out[BUILD_STORE.name] = BUILD_STORE
    return out


SOURCES = _sources()


def source(name: str):
    t = SOURCES.get(name or '')
    if not t:
        raise DataError('not_found', f'no rows namespace "{name}": one of {", ".join(sorted(SOURCES))}')
    return t


def need_read(p, t) -> None:
    """The grant a row query needs: what reading the same rows through the key routes needs."""
    if isinstance(t, T.DocTable):
        p.need('get', t.ns, t.path)
    else:
        p.need('list', t.ns)


def need_write(p, t, path: str = '') -> None:
    p.need('put', t.ns, t.path if isinstance(t, T.DocTable) else path)


# ── the query ────────────────────────────────────────────────────────────────────────────────────────────────────────

@dataclass
class Query:
    ids: list[str] = field(default_factory=list)
    where: list[tuple[str, str]] = field(default_factory=list)
    fields: list[str] = field(default_factory=list)
    order: str = ''
    desc: bool = False
    limit: int = DEFAULT_LIMIT
    offset: int = 0


def _whole(v: Any, name: str, default: int) -> int:
    if v is None or v == '':
        return default
    try:
        n = int(v)
    except (TypeError, ValueError) as e:
        raise DataError('invalid_body', f'{name} must be a whole number, not {v!r}') from e
    if n < 0:
        raise DataError('invalid_body', f'{name} must not be negative')
    return n


def scalar_text(v: Any) -> str | None:
    """A scalar as `where` compares it (what Postgres gives for `column::text` / `extra->>field`); None: never equal."""
    if isinstance(v, str):
        return v
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return json.dumps(v)
    return None


def parse_query(ids=(), where=(), fields: Any = '', order: Any = '', limit: Any = None, offset: Any = None) -> Query:
    """From the query string (where: `field=value` strings, fields: a comma list) or the MCP tool (where: an object,
    fields: a list)."""
    q = Query(limit=min(_whole(limit, 'limit', DEFAULT_LIMIT), MAX_LIMIT), offset=_whole(offset, 'offset', 0))
    q.ids = [str(i) for i in ([ids] if isinstance(ids, str) else list(ids or [])) if str(i)]
    if isinstance(where, dict):
        for k, v in where.items():
            text = scalar_text(v)
            if text is None:
                raise DataError('invalid_body', f'where.{k} must be a string, a number or a boolean')
            q.where.append((str(k), text))
    else:
        for term in ([where] if isinstance(where, str) else list(where or [])):
            name, eq, value = str(term).partition('=')
            if not eq or not name:
                raise DataError('invalid_body', f'where is field=value, not {term!r}')
            q.where.append((name, value))
    parts = fields.split(',') if isinstance(fields, str) else [str(f) for f in (fields or [])]
    q.fields = list(dict.fromkeys(f.strip() for f in parts if f.strip()))
    order = str(order or '').strip()
    q.desc = order.startswith('-')
    q.order = order[1:] if q.desc else order
    if q.desc and not q.order:
        raise DataError('invalid_body', 'order is a field name, or -field for descending')
    if len(q.ids) > MAX_LIMIT or len(q.where) > MAX_TERMS or len(q.fields) > MAX_TERMS:
        raise DataError('invalid_body', f'at most {MAX_LIMIT} ids, {MAX_TERMS} where terms and {MAX_TERMS} fields')
    return q


def _dig(item: Any, name: str) -> Any:
    """A field of a row: the top-level field of that exact name, else the value at the dotted path; None when absent."""
    v = item.get(name) if isinstance(item, dict) else None
    if v is None and '.' in name:
        v = item
        for part in name.split('.'):
            v = v.get(part) if isinstance(v, dict) else None
            if v is None:
                break
    return v


def _plant(item: dict, name: str, v: Any) -> None:
    """Set the value at a dotted path, making the objects on the way (a projection's `build.branch`)."""
    parts = name.split('.')
    for part in parts[:-1]:
        nxt = item.get(part)
        if not isinstance(nxt, dict):
            nxt = item[part] = {}
        item = nxt
    item[parts[-1]] = v


def _project(item: dict, fields: list[str], keep: tuple = ()) -> dict:
    out = {k: v for k, v in item.items() if k in fields or k in keep}
    for name in fields:
        if '.' in name and name not in item:
            v = _dig(item, name)
            if v is not None:
                _plant(out, name, v)
    return out


@dataclass
class Found:
    """One matched row and where it lives (what PATCH needs to write it back)."""
    item: dict
    section: str = ''   # DocTable: the list's section
    pos: int = 0        # DocTable: its position in the list
    path: str = ''      # RecordTable: the key's path


# ── Postgres: the query as SQL ───────────────────────────────────────────────────────────────────────────────────────

class _Sql:
    """The table, columns and address columns a query runs against."""

    def __init__(self, t):
        self.t = t
        self.doc = isinstance(t, T.DocTable)
        if self.doc:
            specs = list(t.lists.values())
            self.table, self.cols = specs[0].table, specs[0].cols
            self.by_section = {s.section: s for s in specs}
            self.keyed = bool(specs[0].key)
            self.multi = len(specs) > 1
            self.base, self.base_params = 'section = ANY(%s)', [list(self.by_section)]
            self.tie = 'section, pos'
        else:
            self.table, self.cols = getattr(t, 'table', t.name), t.cols
            self.keyed, self.multi = False, False
            self.base, self.base_params = 'ns = %s', [t.ns]
            if t is BUILD_STORE:
                self.base += f' AND kind = ANY(%s) AND profile = (SELECT a.profile FROM "{self.table}" a WHERE a.ns = %s AND a.path = %s)'
                self.base_params += [list(t.KINDS), t.ns, ACTIVE_PATH]
            self.tie = 'path'
        self.by_key = {c.json_key: c for c in self.cols}

    def _address(self, name: str) -> str | None:
        if self.doc and name == LIST:
            return 'section'
        if not self.doc and name == PATH:
            return 'path'
        return None

    def text(self, name: str) -> tuple[str, list]:
        """A field as text. A lifted column is NULL when the value did not fit its type: the value is in `extra` then."""
        addr = self._address(name)
        if addr:
            return addr, []
        c = self.by_key.get(name)
        if c:
            return f'COALESCE("{c.name}"::text, extra->>%s)', [name]
        if '.' in name:
            return 'COALESCE(extra->>%s, extra#>>%s::text[])', [name, name.split('.')]
        return 'extra->>%s', [name]

    def sort(self, name: str) -> tuple[str, list]:
        addr = self._address(name)
        if addr:
            return f'{addr} COLLATE "C"', []
        c = self.by_key.get(name)
        if c:
            return f'"{c.name}"' + (' COLLATE "C"' if c.type == 'text' else ''), []
        if '.' in name:
            return "COALESCE(NULLIF(extra->%s, 'null'::jsonb), NULLIF(extra#>%s::text[], 'null'::jsonb))", [name, name.split('.')]
        return 'extra->%s', [name]

    def where(self, q: Query) -> tuple[str, list]:
        sql, params = [self.base], list(self.base_params)
        if q.ids:
            if self.keyed:
                sql.append('rid = ANY(%s)')
                params.append(q.ids)
            else:
                expr, ep = self.text('id')
                if self.doc:
                    sql.append(f'{expr} = ANY(%s)')
                    params += [*ep, q.ids]
                else:
                    sql.append(f'(path = ANY(%s) OR {expr} = ANY(%s))')
                    params += [q.ids, *ep, q.ids]
        for name, value in q.where:
            expr, ep = self.text(name)
            sql.append(f'{expr} = %s')
            params += [*ep, value]
        return ' AND '.join(sql), params

    def select(self, q: Query) -> tuple[str, list, list]:
        """(column list, its params, the lifted columns read): everything, or only what the projection names."""
        if not q.fields:
            return '*', [], self.cols
        cols = [c for c in self.cols if c.json_key in q.fields]
        address = 'section, pos, children_lifted' + (', rid' if self.keyed else '') if self.doc else 'path'
        lifted = ''.join(f', "{c.name}"' for c in cols)
        extra = "(SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM jsonb_each(extra) e WHERE e.key = ANY(%s)) AS extra"
        # a dotted field: that one value out of `extra`, never the object around it
        deep = [f for f in q.fields if '.' in f]
        dug = ''.join(f', extra#>%s::text[] AS "_dug{i}"' for i in range(len(deep)))
        return f'{address}{lifted}, {extra}{dug}', [q.fields, *[f.split('.') for f in deep]], cols


def _pg_select(pg, t, q: Query) -> tuple[list[Found], int]:
    s = _Sql(t)
    where, wparams = s.where(q)
    cols, cparams, lifted = s.select(q)
    order, oparams = '', []
    if q.order:
        expr, oparams = s.sort(q.order)
        order = f'{expr} {"DESC" if q.desc else "ASC"} NULLS LAST, '
    with pg.lock:  # one connection: the count, the page and its child rows read the same state
        total = pg.fetchone(f'SELECT count(*) AS n FROM "{s.table}" WHERE {where}', wparams)['n']
        rows = pg.fetchall(f'SELECT {cols} FROM "{s.table}" WHERE {where} ORDER BY {order}{s.tie} LIMIT %s OFFSET %s',
                           [*cparams, *wparams, *oparams, q.limit, q.offset]) if q.limit else []
        found = []
        for row in rows:
            item = T.unlift(row, lifted, row['extra'])
            for i, name in enumerate(f for f in q.fields if '.' in f):
                if name not in item and row.get(f'_dug{i}') is not None:
                    _plant(item, name, row[f'_dug{i}'])
            if s.doc:
                if s.multi:
                    item[LIST] = row['section']
                found.append(Found(item, section=row['section'], pos=row['pos']))
            else:
                item[PATH] = row['path']
                found.append(Found(item, path=row['path']))
        if s.doc:
            _pg_children(pg, s, q, rows, found)
    return found, total


def _pg_children(pg, s: _Sql, q: Query, rows: list[dict], found: list[Found]) -> None:
    """Child lists (a build's steps and notes) of the page's rows only: one query per child table."""
    for section, spec in s.by_section.items():
        for ckey, ctable, ccols in spec.kids:
            if q.fields and ckey not in q.fields:
                continue
            pcol = spec.parent_col
            want = {(row['rid'] if spec.key else row['pos']): f for row, f in zip(rows, found)
                    if row['section'] == section and (row.get('children_lifted') or {}).get(ckey)}
            if not want:
                continue
            for f in want.values():
                f.item[ckey] = []
            for kid in pg.fetchall(f'SELECT * FROM "{ctable}" WHERE section = %s AND {pcol} = ANY(%s) ORDER BY {pcol}, pos', (section, list(want))):
                want[kid[pcol]].item[ckey].append(T.unlift(kid, ccols, kid['extra']))


# ── SQLite: the same answer from the document ────────────────────────────────────────────────────────────────────────

def _doc_rows(st, t) -> list[Found]:
    """Every row a table would hold, read from the documents (the engine without row tables)."""
    out: list[Found] = []
    if isinstance(t, T.DocTable):
        try:
            _r, body = st.get(t.ns, t.path)
        except DataError as e:
            if e.code == 'not_found':
                return out
            raise
        doc = json.loads(body or b'null')
        multi = len(t.lists) > 1
        for lkey, spec in sorted(t.lists.items(), key=lambda kv: kv[1].section):
            items = doc.get(lkey) if isinstance(doc, dict) else None
            if not isinstance(items, list) or not all(isinstance(i, dict) for i in items):
                continue
            for pos, item in enumerate(items):
                out.append(Found({**item, LIST: spec.section} if multi else dict(item), section=spec.section, pos=pos))
        return out
    active = None
    if t is BUILD_STORE:
        try:
            active = (json.loads(st.get(t.ns, ACTIVE_PATH)[1] or b'null') or {}).get('profile')
        except DataError as e:
            if e.code != 'not_found':
                raise
        if not isinstance(active, str):
            return out
    after = ''
    while True:
        page = st.list(t.ns, '', after, 1000)
        for i in page['items']:
            if i['kind'] != 'record' or (t.path_re and not t.path_re.match(i['path'])):
                continue
            item = json.loads(st.get(t.ns, i['path'])[1] or b'null')
            if not isinstance(item, dict) or (t is BUILD_STORE and (item.get('kind') not in t.KINDS or item.get('profile') != active)):
                continue
            out.append(Found({**item, PATH: i['path']}, path=i['path']))
        after = page.get('next') or ''
        if not after:
            return out


def _sort_key(v: Any) -> tuple:
    if isinstance(v, str):
        return (1, v)
    if isinstance(v, bool):
        return (3, v)
    if isinstance(v, (int, float)):
        return (2, v)
    return (4, canonical(v))


def _value(f: Found, name: str, doc: bool) -> Any:
    if name == LIST and doc:
        return f.section
    if name == PATH and not doc:
        return f.path
    return _dig(f.item, name)


def _doc_select(st, t, q: Query) -> tuple[list[Found], int]:
    doc = isinstance(t, T.DocTable)
    keyed = isinstance(t, T.DocTable) and bool(next(iter(t.lists.values())).key)
    key_of = {s.section: s.key for s in t.lists.values()} if keyed else {}
    ids = set(q.ids)
    hits = []
    for f in _doc_rows(st, t):
        if ids:
            if keyed:
                ok = f.item.get(key_of[f.section]) in ids
            else:
                ok = scalar_text(f.item.get('id')) in ids or (bool(f.path) and f.path in ids)
            if not ok:
                continue
        if all(scalar_text(_value(f, name, doc)) == value for name, value in q.where):
            hits.append(f)
    if q.order:
        have = [f for f in hits if _value(f, q.order, doc) is not None]
        have.sort(key=lambda f: _sort_key(_value(f, q.order, doc)), reverse=q.desc)   # stable: ties keep the stored order
        hits = have + [f for f in hits if _value(f, q.order, doc) is None]
    page = hits[q.offset:q.offset + q.limit]
    if q.fields:
        page = [Found(_project(f.item, q.fields, (LIST, PATH)), f.section, f.pos, f.path) for f in page]
    return page, len(hits)


# ── the two operations ───────────────────────────────────────────────────────────────────────────────────────────────

def _select(st, t, q: Query) -> tuple[list[Found], int]:
    primary = getattr(st, 'primary', st)      # an EngineStore reads from the engine in charge right now
    if getattr(primary, 'engine', '') == 'postgres':
        return _pg_select(primary, t, q)
    return _doc_select(primary, t, q)


def query(st, t, q: Query) -> dict:
    found, total = _select(st, t, q)
    return {'rows': [f.item for f in found], 'total': total, 'limit': q.limit, 'offset': q.offset}


def _merge(cur: Any, new: Any, deep: bool) -> Any:
    """`new` over `cur`: top-level fields replace; with `deep`, objects merge field by field all the way down."""
    if not (isinstance(cur, dict) and isinstance(new, dict)):
        return new
    out = dict(cur)
    for k, v in new.items():
        out[k] = _merge(cur.get(k), v, True) if deep and isinstance(v, dict) and isinstance(cur.get(k), dict) else v
    return out


def _build_item(merged: dict, cur: dict) -> dict:
    """A patched build_items row with its summary fields worked out again from its parts (compose_row, the twin of
    framework/cli/build-items.mjs composeRow), so a patch of `build.status` moves the row's `status` with it. The head,
    tree and active-profile rows have no parts and are stored as merged."""
    if cur.get('kind') not in ActiveBuilds.KINDS:
        return merged
    plan, build, pos = merged.get('plan'), merged.get('build'), merged.get('pos', 0)
    if any(merged.get(k) != cur.get(k) for k in ('id', 'profile', '$axf')):
        raise DataError('invalid_body', 'id, profile and $axf name the row and cannot change')
    if plan is not None and not (isinstance(plan, dict) and isinstance(plan.get('item'), dict)):
        raise DataError('invalid_body', 'plan is { item, nodes }')
    if build is not None and not isinstance(build, dict):
        raise DataError('invalid_body', 'build is a builds@1 record')
    if plan is None and build is None:
        raise DataError('invalid_body', 'a plan or build row keeps its plan or its build')
    if isinstance(cur.get('build'), dict) and (build is None or build.get('id') != cur['build'].get('id')):
        raise DataError('invalid_body', 'build.id names the build and cannot change')
    if isinstance(pos, bool) or not isinstance(pos, int):
        raise DataError('invalid_body', 'pos is a whole number')
    return {**merged, **compose_row(cur['profile'], plan, build, pos)}


def _sealed(st, t) -> str:
    """Where a DocTable's document says its rows moved to ('' when it is still the store). After the one-table cut
    builds/store.json is a projection nobody reads back: a row patched there would be a lost write."""
    primary = getattr(st, 'primary', st)
    if getattr(primary, 'engine', '') == 'postgres':
        row = primary.fetchone('SELECT head FROM store_heads WHERE ns=%s AND path=%s', (t.ns, t.path))
        head = (row or {}).get('head')
    else:
        try:
            head = json.loads(primary.get(t.ns, t.path)[1] or b'null')
        except DataError:
            head = None
    moved = head.get('movedTo') if isinstance(head, dict) else None
    return moved if isinstance(moved, str) else ''


def patch(st, t, rid: str, body: Any, caller: Caller, where=(), allow: Callable[[str], None] | None = None, deep: bool = False) -> dict:
    """Merge `body` into the one row `rid` names and answer the row as stored. `where` narrows a table that holds
    several lists (`_list=queue`) or a row id several profiles share (`profile=default`); `allow(path)` is the caller's
    write check once the row's key is known; `deep` merges objects field by field instead of replacing them."""
    if not isinstance(body, dict) or not body:
        raise DataError('invalid_body', 'the body is a JSON object of the fields to set')
    one = parse_query(ids=[rid], where=where, limit=2)
    with st.lock:
        found, total = _select(st, t, one)
        if not total:
            raise DataError('not_found', f'no row {rid} in {t.name}')
        if total > 1:
            how = f'where={LIST}=<list>' if isinstance(t, T.DocTable) else "where=<field>=<value> (build_items: profile=<id>), or name the row by its key's path"
            raise DataError('conflict', f'{rid} names {total} rows of {t.name}: narrow it with {how}')
        f = found[0]
        merged = {k: v for k, v in _merge(f.item, body, deep).items() if k not in (LIST, PATH)}
        if isinstance(t, T.DocTable):
            lkey, spec = next((k, s) for k, s in t.lists.items() if s.section == f.section)
            if allow:
                allow(t.path)
            moved = _sealed(st, t)
            if moved:
                raise DataError('conflict', f'{t.ns}/{t.path} is a read-only projection: its rows moved to {moved}'
                                + (' (patch build_store or build_items)' if t is T.BUILDS else ''))
            if spec.key:
                if merged.get(spec.key) != rid:
                    raise DataError('invalid_body', f'{spec.key} names the row and cannot change')
                st.patch(t.ns, t.path, {'lists': {lkey: [{'key': rid, 'item': merged}]}}, caller)
            else:
                # a list without a key has no row-level write: the item is replaced in the document, which rewrites
                # only the rows whose hash changed (tables.DocTable._write_list)
                r, raw = st.get(t.ns, t.path)
                doc = json.loads(raw)
                doc[lkey][f.pos] = merged
                st.put(t.ns, t.path, canonical(doc).encode('utf-8'), 'application/json', caller, if_match=r['etag'])
        else:
            if allow:
                allow(f.path)
            if _is_build_items(t):
                merged = _build_item(merged, {k: v for k, v in f.item.items() if k != PATH})
            r, _raw = st.get(t.ns, f.path)
            st.put(t.ns, f.path, canonical(merged).encode('utf-8'), 'application/json', caller, if_match=r['etag'])
            one = parse_query(ids=[f.path], where=[f'{PATH}={f.path}'], limit=1)
        return _select(st, t, one)[0][0].item
