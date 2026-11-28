#!/usr/bin/env python3
"""m0004_build_items: the copy, the per-kind counts and the field-by-field round trip, on both engines.

    python3 services/axf-data/migrations/test_m0004_build_items.py
    AXF_DATA_TEST_DSN=postgresql://postgres:pw@127.0.0.1:5432/postgres python3 services/axf-data/migrations/test_m0004_build_items.py

The SQLite engine always runs. With AXF_DATA_TEST_DSN the same checks run on Postgres in a schema of their own (dropped
afterwards), plus what only Postgres has: the rows sit in `build_items` with typed columns, the views `build_store` (the
active profile's rows) and `build_store_profiles`, and keys written before the table existed move in on backfill.
AXF_M0004_STORE / AXF_M0004_TREE name real files to rehearse on (a copy of the builds store and of the plan tree).
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
os.environ['AXF_DATA_NO_APP'] = '1'
os.environ['AXF_DATA_BACKFILL'] = '0'
DSN = os.environ.get('AXF_DATA_TEST_DSN', '')

import m0004_build_items as M  # noqa: E402
from store import Caller, Store, canonical  # noqa: E402

BY = Caller('svc:cli')


def sample() -> tuple[dict, dict]:
    def build(i: str, status: str, **kw):
        return {'id': i, 'title': f'Build {i}', 'status': status, 'priority': 'P1', 'rev': 3, 'createdAt': '2026-11-01T00:00:00.000Z',
                'updatedAt': '2026-11-02T00:00:00.000Z', 'origin': {'said': f'please build {i}', 'by': 'Brett', 'at': '2026-11-01'},
                'steps': [{'id': 's1', 'title': 'one', 'done': True}, {'id': 's2', 'title': 'two', 'done': False, 'model': 'Fable'}],
                'notes': [{'at': '2026-11-01T00:00:00.000Z', 'text': f'note of {i} · ünïcode'}], **kw}
    long_id = 'a-build-with-a-very-long-id-' + 'x' * 50
    store = {'$axf': 'builds@1', 'rev': 41, 'storeVersion': 2, 'updatedAt': '2026-11-02T00:00:00.000Z', 'meta': {'pending': {'all': {'artifact': ''}}},
             'rules': {'all': {'maxStepMinutes': 30}}, 'drafts': {}, 'buildSeq': 7,
             'builds': [build('b1', 'pending'), build('b2', 'queued', pr=705), build('b3', 'landing', planRef='p-one', flow='pipeline-2'),
                        build('b4', 'built'), build('b5', 'complete', deleted=True), build('b6', 'archived', pr=''), build('b7', 'failed'),
                        build('b8', 'who-knows'), build(long_id, 'landed', priority='')]}
    item = lambda i, kind, parent=None, **kw: {'id': i, 'parent': parent, 'order': 0, 'kind': kind, 'title': f'{kind} {i}', 'body': '', 'status': 'parked' if kind == 'plan' else '',  # noqa: E731
                                               'done': False, 'priority': 'P2' if kind == 'plan' else '', 'tags': [], 'links': [], 'createdAt': '2026-11-03T00:00:00.000Z',
                                               'updatedAt': '2026-11-04T00:00:00.000Z', **kw}
    tree = {'$axf': 'plan-tree@1', 'rev': 9, 'trash': [{'id': 't1', 'at': '2026-11-05', 'items': [item('gone', 'plan')]}],
            'items': [item('sec', 'section'), item('p-one', 'plan', 'sec'), item('s-a', 'step', 'p-one'), item('n-a', 'note', 's-a'),
                      item('p-two', 'plan', 'p-one'), item('s-b', 'step', 'p-two'), item('loose-note', 'note', 'sec'), item('p-three', 'plan')]}
    return store, tree


def check(st, store: dict, tree: dict, label: str) -> dict:
    n_builds = len(store['builds'])
    n_plans = sum(1 for i in tree['items'] if i.get('kind') == 'plan')
    st.put('builds', 'store.json', canonical(store).encode(), 'application/json', BY, create=True)
    # nothing there yet: verify says so, per kind
    v = M.compare('old', {p: d for p, (d, _) in M.read_rows(st, 'old').items()}, store, tree)
    assert not v['ok'] and v['counts']['table'] == {'plans': 0, 'builds': 0}
    dry = M.apply(st, 'old', store, tree, dry=True)
    assert dry['written'] == n_builds + n_plans + 2 and not M.read_rows(st, 'old'), 'a dry run writes nothing'
    out = M.apply(st, 'old', store, tree)
    assert out['written'] == n_builds + n_plans + 2 and out['kept'] == 0 and out['activeWritten'] is True, out
    rows = {p: d for p, (d, _) in M.read_rows(st, 'old').items()}
    v = M.compare('old', rows, store, tree)
    assert v['ok'], v['drift']
    assert v['counts'] == {'source': {'plans': n_plans, 'builds': n_builds}, 'table': {'plans': n_plans, 'builds': n_builds}}, v['counts']
    assert v['kept']['source'] == v['kept']['table'] and v['kept']['table']['steps'] == sum(len(b.get('steps') or []) for b in store['builds']), v['kept']
    # the round trip, whole documents
    listed = list(rows.values())
    head = next(r['head'] for r in listed if r['kind'] == 'head')
    assert canonical(M.join_store(head, listed)) == canonical(store), 'the builds store comes back exactly'
    assert canonical(M.join_tree(next(r for r in listed if r['kind'] == 'tree'), listed)) == canonical(tree), 'the plan tree comes back exactly'
    # idempotent
    again = M.apply(st, 'old', store, tree)
    assert again['written'] == 0 and again['kept'] == n_builds + n_plans + 2 and again['activeWritten'] is False, again
    # a row that drifted is named with the field, and the next copy repairs it
    path = M.row_path('old', 'build', store['builds'][0]['id'])
    doc, etag = M.read_json(st, 'builds', path)
    doc['build']['title'] = 'something else'
    st.put('builds', path, canonical(doc).encode(), 'application/json', BY, if_match=etag)
    v = M.compare('old', {p: d for p, (d, _) in M.read_rows(st, 'old').items()}, store, tree)
    assert not v['ok'] and v['drift'] == [{'kind': 'build', 'id': store['builds'][0]['id'], 'fields': ['title']}], v['drift']
    assert M.apply(st, 'old', store, tree)['written'] == 1
    # a build sent from a plan after the copy sits on the plan's row: a later copy leaves it there
    active, _ = M.read_json(st, 'builds', M.ACTIVE_PATH)
    assert active['profile'] == 'old' and active['kind'] == 'active-profile' and [p['id'] for p in active['profiles']] == ['old']
    return {'label': label, 'plans': n_plans, 'builds': n_builds, 'status': v['status'], 'kept': v['kept']['table']}


def small_rows(st) -> None:
    store, tree = sample()
    r = check(st, store, tree, 'sample')
    rows = {p: d for p, (d, _) in M.read_rows(st, 'old').items()}
    by_id = {r_['id']: r_ for r_ in rows.values()}
    assert r['kept']['said'] == r['builds'] and r['kept']['notes'] == r['builds'] and r['kept']['priority'] == r['builds'] - 1, r['kept']
    assert [by_id[i]['status'] for i in ('b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8')] == ['pending', 'queued', 'building', 'built', 'landed', 'archived', 'failed', 'pending']
    assert by_id['b5']['deleted'] is True and by_id['b3']['planRef'] == 'p-one' and by_id['p-one']['status'] == 'plan' and by_id['p-one']['kind'] == 'plan'
    assert [n['id'] for n in by_id['p-one']['plan']['nodes']] == ['s-a', 'n-a'], 'a plan owns the items under it up to the next plan'
    assert [n['id'] for n in by_id['p-two']['plan']['nodes']] == ['s-b'] and [n['id'] for n in by_id['_tree']['loose']] == ['sec', 'loose-note']
    long_path = next(p for p in rows if 'a-build-with-a-very-long-id' in p)
    assert len(long_path.split('/')[-1]) <= 80 and '--' in long_path, long_path
    # sent after the copy: the build moves onto its plan's row; the copy keeps it there and still counts it once
    plan_path = M.row_path('old', 'plan', 'p-three')
    sent = {**store['builds'][0], 'id': 'sent', 'planRef': 'p-three'}
    doc, etag = M.read_json(st, 'builds', plan_path)
    st.put('builds', plan_path, canonical(M.compose_row('old', plan=doc['plan'], build=sent, pos=(len(store['builds']) + 1) * M.POS_GAP)).encode(), 'application/json', BY, if_match=etag)
    store2 = {**store, 'builds': [*store['builds'], sent]}
    out = M.apply(st, 'old', store2, tree)
    assert out['written'] == 0, out
    v = M.compare('old', {p: d for p, (d, _) in M.read_rows(st, 'old').items()}, store2, tree)
    assert v['ok'] and v['counts']['table'] == {'plans': r['plans'], 'builds': r['builds'] + 1}, v


def real_files(st) -> dict | None:
    sf, tf = os.environ.get('AXF_M0004_STORE', ''), os.environ.get('AXF_M0004_TREE', '')
    if not (sf and tf):
        return None
    return check(st, json.loads(Path(sf).read_text('utf-8')), json.loads(Path(tf).read_text('utf-8')), 'real files')


def pg_only(st) -> None:
    """The rows are rows: typed columns, the two views, and the backfill of keys written before the table existed."""
    import tables as T
    assert T.table_for('builds', 'items/old/b-b1.json', 'record', 'application/json', b'{}') is T.BUILD_ITEMS
    assert T.table_for('builds', 'store.json', 'record', 'application/json', b'{}') is T.BUILDS
    r = st.fetchone("SELECT table_name FROM keys WHERE ns='builds' AND path='items/old/b-b1.json'")
    assert r['table_name'] == 'build_items', r
    row = st.fetchone("SELECT * FROM build_items WHERE path='items/old/b-b2.json'")
    assert (row['profile'], row['kind'], row['status'], row['state'], row['build_id'], row['pos'], row['deleted']) == ('old', 'build', 'queued', 'queued', 'b2', 2048, False), row
    assert row['extra']['build']['pr'] == 705 and 'status' not in row['extra'], 'lifted columns leave extra; the record stays whole inside it'
    n = st.fetchone("SELECT COUNT(*) AS n FROM build_store")['n']
    assert n == st.fetchone("SELECT COUNT(*) AS n FROM build_items WHERE profile='old' AND kind IN ('plan','build')")['n'] and n > 0
    p = st.fetchall('SELECT * FROM build_store_profiles')
    assert len(p) == 1 and p[0]['profile'] == 'old' and p[0]['active'] is True and p[0]['plans'] == 3 and p[0]['builds'] == 10 and p[0]['queued'] == 1, p
    # another profile, not active: the view of the active profile does not show its rows
    st.put('builds', 'items/fresh/b-only.json', canonical(M.compose_row('fresh', build={'id': 'only', 'status': 'landed', 'title': 'x'}, pos=1024)).encode(), 'application/json', BY, create=True)
    assert st.fetchone("SELECT COUNT(*) AS n FROM build_store WHERE profile='fresh'")['n'] == 0
    doc, etag = M.read_json(st, 'builds', M.ACTIVE_PATH)
    st.put('builds', M.ACTIVE_PATH, canonical({**doc, 'profile': 'fresh'}).encode(), 'application/json', BY, if_match=etag)
    assert [r_['id'] for r_ in st.fetchall('SELECT id FROM build_store')] == ['only'], 'switching the active row switches what the view shows'
    # backfill: a key stored before the table existed (in `records`) moves into build_items, byte for byte
    body = canonical(M.compose_row('old', build={'id': 'late', 'status': 'pending', 'title': 'late'}, pos=99)).encode()
    st.put('builds', 'items/old/b-late.json', body, 'application/json', BY, create=True)
    with st.tx() as cur:
        cur.execute("DELETE FROM build_items WHERE path='items/old/b-late.json'")
        cur.execute("INSERT INTO records (ns, path, body) VALUES ('builds', 'items/old/b-late.json', %s)", (body,))
        cur.execute("UPDATE keys SET table_name='' WHERE ns='builds' AND path='items/old/b-late.json'")
    st._assembled.clear()  # noqa: SLF001
    moved = st.backfill()
    assert moved['moved'].get('build_items') == 1 and not moved['failed'], moved
    assert st.get('builds', 'items/old/b-late.json')[1] == body


def run(make, label: str, pg: bool = False) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        st = make(Path(tmp) / 'a')
        small_rows(st)
        if pg:
            pg_only(st)
        print(f'  {label}: sample ok')
        st2 = make(Path(tmp) / 'b')
        r = real_files(st2)
        if r:
            print(f"  {label}: real files ok: {r['plans']} plans, {r['builds']} builds, kept {r['kept']}, status {r['status']}")
        for s in (st, st2):
            if pg:
                s.drop_everything()


def main() -> int:
    run(lambda d: Store(d), 'sqlite')
    if DSN:
        from pg import PgStore
        run(lambda d: PgStore(DSN, d, schema='t_' + uuid.uuid4().hex[:12]), 'postgres', pg=True)
    else:
        print('  postgres: skipped (AXF_DATA_TEST_DSN is unset)')
    print('m0004_build_items: ok')
    return 0


if __name__ == '__main__':
    sys.exit(main())
