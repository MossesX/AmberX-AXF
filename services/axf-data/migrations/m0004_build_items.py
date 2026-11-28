#!/usr/bin/env python3
"""Plans and builds into the one table (build-item@1, table `build_items`): copy, count per kind, check field by field.

  python migrations/m0004_build_items.py            [--profile default] [--tree tree.json] [--dsn $AXF_DATA_DSN] [--schema public] [--data /data]
  python migrations/m0004_build_items.py --dry-run  what would be written (rows per kind and status), nothing changed
  python migrations/m0004_build_items.py --verify   compare only: counts per kind, every record field by field

Sources (read, never changed): the builds store `builds/store.json` (builds@1, one record per build with its steps,
notes, priority and origin: what was said) and the Plan Studio 2.0 tree (plan-tree@1: `--tree <file>`, else the key
`planner/v2/tree.json`). Target: one row per plan and per build under `builds/items/<profile>/`:

  p-<id>.json   a plan: the plan item and every item under it up to the next plan, status `plan`
  b-<id>.json   a build: the builds@1 record whole, status worked out from it (STATUS_OF)
  _head.json    what the builds store keeps besides its builds (rev, meta, rules, drafts…)
  _tree.json    what the tree keeps besides its plans (rev, trash), the order of its items, the items under no plan
  ../_store/active.json   build-store-profiles@1: the profile list and the ONE active profile (written when missing)

Checks, all of which must hold or the exit code is 2 and the report lists every difference:
  1. counts per kind: plans in the tree = rows with a plan, builds in the store = rows with a build;
  2. round trip: the builds store and the tree rebuilt from the rows equal the sources, record by record, every field
     (so origin.said, steps, priority and notes are kept; the report counts them on both sides as well);
  3. every row's status is one of the lifecycle statuses and is the one its record gives.

Idempotent: a row already equal is left alone, so the copy can be run again at any time before the cut.
framework/cli/build-items.mjs is the JavaScript twin of compose_row / split_tree / join_tree / seg_of.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from store import Caller, DataError, canonical  # noqa: E402

SCHEMA = 'build-item@1'
PROFILES_SCHEMA = 'build-store-profiles@1'
NS = 'builds'
PREFIX = 'items/'
ACTIVE_PATH = PREFIX + '_store/active.json'
POS_GAP = 1024
FLOW = ('plan', 'pending', 'queued', 'building', 'built', 'landed')
SIDE = ('failed', 'archived')
STATUS_OF = {
    'pending': 'pending', 'split': 'pending', 'blocked': 'pending', 'queued': 'queued',
    'running': 'building', 'waiting': 'building', 'fixing': 'building', 'landing': 'building', 'splitting': 'building',
    'pulling-main': 'building', 'assigning-models': 'building', 'ready': 'building', 'sending': 'building', 'building': 'building',
    'build-complete': 'building', 'merging-pr': 'building', 'pr-pulling-main': 'building', 'running-ci': 'building', 'merging-main': 'building',
    'built': 'built', 'landed': 'landed', 'complete': 'landed', 'failed': 'failed', 'escalated': 'failed', 'archived': 'archived',
}
PROFILE_ID = re.compile(r'^[a-z0-9][a-z0-9-]{0,39}$')
_PLAIN = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
BY = Caller('svc:cli/migration')


def _s(v: Any) -> str:
    return v if isinstance(v, str) else ''


def status_of(build: dict | None) -> str:
    """The row status of a builds@1 record (None = a plan). A status the table does not know reads `pending`."""
    if not isinstance(build, dict):
        return 'plan'
    st = build.get('status')
    return STATUS_OF.get(st, 'pending') if isinstance(st, str) else 'pending'


def seg_of(id_: str) -> str:
    s = _s(id_)
    if _PLAIN.match(s):
        return s
    plain = re.sub(r'^[^A-Za-z0-9]+', '', re.sub(r'[^A-Za-z0-9._-]+', '-', s))[:44] or 'x'
    return f'{plain}--{hashlib.sha256(s.encode("utf-8")).hexdigest()[:16]}'


def row_path(profile: str, origin: str, id_: str) -> str:
    return f"{PREFIX}{profile}/{'p' if origin == 'plan' else 'b'}-{seg_of(id_)}.json"


def compose_row(profile: str, plan: dict | None = None, build: dict | None = None, pos: int = 0) -> dict:
    src = build if build is not None else plan['item']
    first = plan['item'] if plan else build
    row = {'$axf': SCHEMA, 'id': _s(plan['item'].get('id')) if plan else _s(build.get('id')), 'profile': profile,
           'kind': 'build' if build is not None else 'plan', 'status': status_of(build) if build is not None else 'plan',
           'state': _s(src.get('status')), 'title': _s(src.get('title')),
           'priority': (_s(build.get('priority')) if build is not None else '') or (_s(plan['item'].get('priority')) if plan else ''),
           'createdAt': _s(first.get('createdAt')), 'updatedAt': _s(src.get('updatedAt'))}
    if build is not None:
        row.update({'buildId': _s(build.get('id')), 'planRef': _s(build.get('planRef')), 'deleted': build.get('deleted') is True, 'pos': pos, 'build': build})
    if plan:
        row['plan'] = {'item': plan['item'], 'nodes': plan.get('nodes') or []}
    return row


def split_tree(tree: dict) -> dict:
    head = {k: v for k, v in tree.items() if k != 'items'}
    items = [i for i in (tree.get('items') or []) if isinstance(i, dict)]
    by_id = {i.get('id'): i for i in items}
    plans = {i['id']: {'item': i, 'nodes': []} for i in items if i.get('kind') == 'plan'}
    loose = []

    def owner(it: dict) -> str:
        seen = set()
        p = by_id.get(it.get('parent'))
        while p is not None and p.get('id') not in seen:
            if p.get('kind') == 'plan':
                return p['id']
            seen.add(p.get('id'))
            p = by_id.get(p.get('parent'))
        return ''

    for it in items:
        if it.get('kind') == 'plan':
            continue
        o = owner(it)
        (plans[o]['nodes'] if o else loose).append(it)
    return {'head': head, 'order': [i.get('id') for i in items], 'loose': loose, 'plans': plans}


def join_tree(tree_row: dict | None, rows: list[dict]) -> dict:
    nodes: dict = {}
    for it in (tree_row or {}).get('loose') or []:
        nodes[it.get('id')] = it
    for r in rows:
        p = r.get('plan')
        if isinstance(p, dict) and isinstance(p.get('item'), dict):
            nodes[p['item'].get('id')] = p['item']
            for n in p.get('nodes') or []:
                nodes[n.get('id')] = n
    items = []
    for i in (tree_row or {}).get('order') or []:
        if i in nodes:
            items.append(nodes.pop(i))
    items.extend(nodes.values())
    head = (tree_row or {}).get('tree') or {'$axf': 'plan-tree@1', 'rev': 0, 'trash': []}
    return {**head, 'items': items}


def join_store(head: dict | None, rows: list[dict]) -> dict:
    with_build = [r for r in rows if isinstance(r.get('build'), dict)]
    with_build.sort(key=lambda r: (r.get('pos') or 0, _s(r.get('buildId'))))
    return {**(head or {}), 'builds': [r['build'] for r in with_build]}


def rows_for(profile: str, store: dict | None, tree: dict | None) -> dict[str, dict]:
    """path → row: every row the profile holds for these sources."""
    out: dict[str, dict] = {}
    if store is not None:
        builds = store.get('builds') if isinstance(store.get('builds'), list) else []
        out[f'{PREFIX}{profile}/_head.json'] = {'$axf': SCHEMA, 'id': '_head', 'profile': profile, 'kind': 'head', 'status': '',
                                                'head': {k: v for k, v in store.items() if k != 'builds'}}
        for i, b in enumerate(builds):
            out[row_path(profile, 'build', b.get('id'))] = compose_row(profile, build=b, pos=(i + 1) * POS_GAP)
    if tree is not None:
        t = split_tree(tree)
        out[f'{PREFIX}{profile}/_tree.json'] = {'$axf': SCHEMA, 'id': '_tree', 'profile': profile, 'kind': 'tree', 'status': '',
                                                'tree': t['head'], 'order': t['order'], 'loose': t['loose']}
        for pid, plan in t['plans'].items():
            out[row_path(profile, 'plan', pid)] = compose_row(profile, plan=plan)
    return out


# ── store access (PgStore and the SQLite Store share these calls) ─────────────────────────────────────────────────────

def read_json(st, ns: str, path: str) -> tuple[Any, str]:
    try:
        r, body = st.get(ns, path)
    except DataError as e:
        if e.code == 'not_found':
            return None, ''
        raise
    return (json.loads(body) if body else None), r['etag']


def read_rows(st, profile: str) -> dict[str, tuple[dict, str]]:
    out: dict[str, tuple[dict, str]] = {}
    after = ''
    while True:
        page = st.list(NS, f'{PREFIX}{profile}/', after, 1000)
        for f in page['items']:
            doc, etag = read_json(st, NS, f['path'])
            if isinstance(doc, dict):
                out[f['path']] = (doc, etag)
        if not page['next']:
            return out
        after = page['next']


def _same(a: Any, b: Any) -> bool:
    return canonical(a) == canonical(b)


def _fields(a: dict | None, b: dict | None) -> list[str]:
    keys = list(dict.fromkeys([*(a or {}).keys(), *(b or {}).keys()]))
    return [k for k in keys if not _same((a or {}).get(k), (b or {}).get(k))][:8]


def _kept(builds: list[dict]) -> dict:
    """What the round trip must keep, counted: builds with origin.said, steps, notes, priorities."""
    return {'said': sum(1 for b in builds if isinstance(b.get('origin'), dict) and _s(b['origin'].get('said'))),
            'steps': sum(len(b.get('steps') or []) for b in builds), 'notes': sum(len(b.get('notes') or []) for b in builds),
            'priority': sum(1 for b in builds if _s(b.get('priority')))}


def compare(profile: str, rows: dict[str, dict], store: dict | None, tree: dict | None) -> dict:
    """Counts per kind and the field-by-field round trip. → { ok, counts, kept, status, drift: [{ kind, id, fields }] }"""
    listed = list(rows.values())
    items = [r for r in listed if r.get('kind') in ('plan', 'build')]
    drift: list[dict] = []
    counts = {'source': {'plans': 0, 'builds': 0},
              'table': {'plans': sum(1 for r in items if 'plan' in r), 'builds': sum(1 for r in items if 'build' in r)}}
    status: dict[str, int] = {}
    for r in items:
        status[r.get('status')] = status.get(r.get('status'), 0) + 1
        want = status_of(r.get('build')) if 'build' in r else 'plan'
        if r.get('status') != want or want not in FLOW + SIDE or r.get('profile') != profile:
            drift.append({'kind': r.get('kind'), 'id': r.get('id'), 'fields': ['status' if r.get('status') != want else 'profile']})
    kept: dict = {}
    if store is not None:
        want_builds = store.get('builds') or []
        counts['source']['builds'] = len(want_builds)
        head = next((r.get('head') for r in listed if r.get('kind') == 'head'), None)
        got = join_store(head, listed)
        want_head = {k: v for k, v in store.items() if k != 'builds'}
        if not _same(head or {}, want_head):
            drift.append({'kind': 'head', 'id': '_head', 'fields': _fields(head, want_head)})
        have = {b.get('id'): b for b in got['builds']}
        for b in want_builds:
            g = have.pop(b.get('id'), None)
            if g is None:
                drift.append({'kind': 'build', 'id': b.get('id'), 'fields': ['(missing)']})
            elif not _same(g, b):
                drift.append({'kind': 'build', 'id': b.get('id'), 'fields': _fields(g, b)})
        drift.extend({'kind': 'build', 'id': i, 'fields': ['(extra)']} for i in have)
        if not drift and [b.get('id') for b in got['builds']] != [b.get('id') for b in want_builds]:
            drift.append({'kind': 'head', 'id': '_head', 'fields': ['(build order)']})
        kept = {'source': _kept(want_builds), 'table': _kept(got['builds'])}
        if counts['source']['builds'] != counts['table']['builds']:
            drift.append({'kind': 'count', 'id': 'builds', 'fields': [f"{counts['source']['builds']} in the store, {counts['table']['builds']} in the table"]})
    if tree is not None:
        want_items = [i for i in (tree.get('items') or []) if isinstance(i, dict)]
        counts['source']['plans'] = sum(1 for i in want_items if i.get('kind') == 'plan')
        got = join_tree(next((r for r in listed if r.get('kind') == 'tree'), None), listed)
        want_head = {k: v for k, v in tree.items() if k != 'items'}
        got_head = {k: v for k, v in got.items() if k != 'items'}
        if not _same(got_head, want_head):
            drift.append({'kind': 'tree', 'id': '_tree', 'fields': _fields(got_head, want_head)})
        have = {i.get('id'): i for i in got['items']}
        for it in want_items:
            g = have.pop(it.get('id'), None)
            kind = 'plan' if it.get('kind') == 'plan' else 'item'
            if g is None:
                drift.append({'kind': kind, 'id': it.get('id'), 'fields': ['(missing)']})
            elif not _same(g, it):
                drift.append({'kind': kind, 'id': it.get('id'), 'fields': _fields(g, it)})
        drift.extend({'kind': 'item', 'id': i, 'fields': ['(extra)']} for i in have)
        if not drift and [i.get('id') for i in got['items']] != [i.get('id') for i in want_items]:
            drift.append({'kind': 'tree', 'id': '_tree', 'fields': ['(item order)']})
        if counts['source']['plans'] != counts['table']['plans']:
            drift.append({'kind': 'count', 'id': 'plans', 'fields': [f"{counts['source']['plans']} in the tree, {counts['table']['plans']} in the table"]})
    return {'ok': not drift, 'profile': profile, 'counts': counts, 'kept': kept, 'status': dict(sorted(status.items())), 'drift': drift}


def ensure_active(st, profile: str, now: str) -> bool:
    """The profile list with `profile` on it; a store that has none gets one with `profile` active. → written?"""
    doc, etag = read_json(st, NS, ACTIVE_PATH)
    entry = {'id': profile, 'name': profile, 'description': '', 'createdAt': now, 'createdBy': BY.by}
    if not isinstance(doc, dict):
        doc = {'$axf': PROFILES_SCHEMA, 'id': '_active', 'kind': 'active-profile', 'profile': profile, 'profiles': [entry], 'updatedAt': now, 'by': BY.by}
        st.put(NS, ACTIVE_PATH, canonical(doc).encode('utf-8'), 'application/json', BY, create=True)
        return True
    if any(isinstance(p, dict) and p.get('id') == profile for p in doc.get('profiles') or []):
        return False
    doc = {**doc, 'profiles': [*(doc.get('profiles') or []), entry], 'updatedAt': now, 'by': BY.by}
    st.put(NS, ACTIVE_PATH, canonical(doc).encode('utf-8'), 'application/json', BY, if_match=etag)
    return True


def apply(st, profile: str, store: dict | None, tree: dict | None, dry: bool = False) -> dict:
    """Write the rows that are missing or differ. A build already sitting on its plan's row (sent after an earlier copy)
    stays there. Rows the sources do not have are left alone (the Node repair, `data-mode table shadow`, removes them)."""
    want = rows_for(profile, store, tree)
    have = read_rows(st, profile)
    on_plan = {doc['build'].get('id'): path for path, (doc, _) in have.items() if isinstance(doc.get('build'), dict) and 'plan' in doc}
    out = {'written': 0, 'kept': 0, 'rows': len(want)}
    final: dict[str, dict] = {}
    for path, row in want.items():
        if row['kind'] == 'build' and row['build'].get('id') in on_plan:
            p = on_plan[row['build'].get('id')]
            final[p] = compose_row(profile, plan=have[p][0]['plan'], build=row['build'], pos=row['pos'])
        elif row['kind'] == 'build':
            final[path] = row
    for path, row in want.items():
        if row['kind'] == 'build':
            continue
        sent = final.get(path) if row['kind'] == 'plan' else None
        final[path] = compose_row(profile, plan=row['plan'], build=sent['build'], pos=sent['pos']) if sent else row
    for path, row in final.items():
        cur = have.get(path)
        if cur and _same(cur[0], row):
            out['kept'] += 1
            continue
        out['written'] += 1
        if not dry:
            st.put(NS, path, canonical(row).encode('utf-8'), 'application/json', BY, **({'if_match': cur[1]} if cur else {'create': True}))
    if not dry:
        out['activeWritten'] = ensure_active(st, profile, st.now())
    return out


def open_store(a):
    data = Path(a.data)
    if a.dsn:
        from pg import PgStore
        return PgStore(a.dsn, data, schema=a.schema)
    from store import Store
    return Store(data)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description='Plans and builds into the one table (build-item@1)')
    ap.add_argument('--profile', default='default')
    ap.add_argument('--tree', default='', help='the plan-tree@1 file (default: the key planner/v2/tree.json)')
    ap.add_argument('--store', default='', help='a builds@1 file instead of the key builds/store.json (rehearsals)')
    ap.add_argument('--dsn', default=os.environ.get('AXF_DATA_DSN', ''))
    ap.add_argument('--schema', default=os.environ.get('AXF_DATA_SCHEMA', 'public'))
    ap.add_argument('--data', default=os.environ.get('AXF_DATA_DIR', '/data'))
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--verify', action='store_true')
    a = ap.parse_args(argv)
    if not PROFILE_ID.match(a.profile):
        print(f'"{a.profile}" is not a profile id (lower-case letters, digits, dashes)', file=sys.stderr)
        return 2
    os.environ.setdefault('AXF_DATA_BACKFILL', '0')
    st = open_store(a)
    store = json.loads(Path(a.store).read_text('utf-8')) if a.store else read_json(st, 'builds', 'store.json')[0]
    tree = json.loads(Path(a.tree).read_text('utf-8')) if a.tree else read_json(st, 'planner', 'v2/tree.json')[0]
    if store is None and tree is None:
        print('nothing to copy: no builds store and no plan tree', file=sys.stderr)
        return 2
    report: dict = {'$axf': 'build-items-migration@1', 'profile': a.profile, 'mode': 'verify' if a.verify else 'dry-run' if a.dry_run else 'apply'}
    if not a.verify:
        report['copy'] = apply(st, a.profile, store, tree, dry=a.dry_run)
    if a.dry_run:
        want = rows_for(a.profile, store, tree)
        report['check'] = compare(a.profile, want, store, tree)
    else:
        report['check'] = compare(a.profile, {p: d for p, (d, _) in read_rows(st, a.profile).items()}, store, tree)
    report['check']['driftTotal'] = len(report['check']['drift'])
    report['check']['drift'] = report['check']['drift'][:50]
    print(json.dumps(report, indent=1))
    return 0 if report['check']['ok'] else 2


if __name__ == '__main__':
    sys.exit(main())
