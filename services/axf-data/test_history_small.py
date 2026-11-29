"""axf-data: history stays small and no blob is left behind (Nov 29 2026).

What went wrong: the console uploads the shipped-features ledger (105 MB of SQLite) after every write, and each upload
left the copy it replaced in `blobs` for good (about 200 GB of unreferenced copies in 12 hours); every one-build patch
of the builds store put a full 16 MB copy of the document into `history`; and a write-once record over 1 MiB
(builds/journal-large/*) was held twice, once as the record and once as its history copy.

    python3 services/axf-data/test_history_small.py                     the SQLite engine
    AXF_DATA_TEST_DSN=postgresql://… python3 services/axf-data/test_history_small.py   and Postgres (as test_pg.py)
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
os.environ['AXF_DATA_NO_APP'] = '1'
os.environ['AXF_DATA_BACKFILL'] = '0'
DSN = os.environ.get('AXF_DATA_TEST_DSN', '')

import test_store as T  # noqa: E402
import journal  # noqa: E402

H, J, code = T.H, T.J, T.code
PAD = 'x' * (journal.LARGE + 4096)
SQLITE = {'content-type': 'application/vnd.sqlite3'}


class Clock:
    """The store's clock, moved by hand: `at` decides when a large record is due its next full copy."""

    def __init__(self, store):
        self.t = 1795000000
        store.now = self.now

    def now(self) -> str:
        from datetime import datetime, timezone
        self.t += 1
        return datetime.fromtimestamp(self.t, timezone.utc).isoformat().replace('+00:00', 'Z')


class SqliteEnv:
    def __enter__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.c = T.make_client(Path(self.tmp.name))
        return self.c

    def __exit__(self, *a):
        self.tmp.cleanup()


def envs():
    out = [('sqlite', SqliteEnv)]
    if DSN:
        import test_pg
        out.append(('postgres', test_pg.PgEnv))
    return out


def put(c, key, doc, etag=''):
    r = c.put(f'/v1/{key}', content=json.dumps(doc), headers=J(**({'if-match': etag} if etag else {'if-none-match': '*'})))
    assert r.status_code < 300, r.text[:300]
    return r.json()


def revs(c, key):
    return c.get(f'/v1/{key}:history', headers=H()).json()['revs']


def test_large_record_keeps_one_copy_per_hour():
    for name, Env in envs():
        with Env() as c:
            clock = Clock(c.app.state.store)
            key = 'console/big.json'
            r = put(c, key, {'n': 1, 'pad': PAD})
            assert revs(c, key) == [{**revs(c, key)[0], 'rev': 1}] and 'snapshot' not in revs(c, key)[0], f'{name}: the live rev is its own copy'
            assert c.get(f'/v1/{key}:history?rev=1', headers=H()).json()['data']['n'] == 1, f'{name}: rev 1 reads back from the record while it is live'
            for n in (2, 3, 4, 5):
                r = put(c, key, {'n': n, 'pad': PAD}, r['etag'])
            got = {h['rev']: h.get('snapshot', True) for h in revs(c, key)}
            assert got == {5: True, 4: False, 3: False, 2: True, 1: False}, f'{name}: one full copy for five writes inside the hour (rev 5 is live: the record is its copy), got {got}'
            # the live rev kept no second copy, but it is the record
            assert c.get(f'/v1/{key}:history?rev=5', headers=H()).json()['data']['n'] == 5, name
            thin = c.get(f'/v1/{key}:history?rev=4', headers=H()).json()
            assert 'data' not in thin and thin['snapshot'] is False, f'{name}: a rev without a copy says so'
            bad = c.post(f'/v1/{key}:restore', json={'rev': 4}, headers=H())
            assert code(bad) == 'invalid_body' and 'rev 2' in bad.json()['message'], f'{name}: restore names the revs that can be restored: {bad.text[:200]}'
            ok = c.post(f'/v1/{key}:restore', json={'rev': 2}, headers=H())
            assert ok.status_code < 300 and c.get(f'/v1/{key}', headers=H()).json()['n'] == 2, f'{name}: the kept copy restores'
            # an hour on, the next write keeps a copy again
            clock.t += int(journal.LARGE_EVERY_S) + 5
            cur = c.get(f'/v1/{key}?meta=1', headers=H()).json()
            r = put(c, key, {'n': 7, 'pad': PAD}, cur['etag'])
            put(c, key, {'n': 8, 'pad': PAD}, r['etag'])
            got = {h['rev']: h.get('snapshot', True) for h in revs(c, key)}
            assert got[7] is True and got[2] is True and got[6] is False and sum(1 for v in got.values() if v) == 3, f'{name}: copies at 2 and 7, and the live rev 8: {got}'


def test_copies_and_lines_are_both_capped():
    for name, Env in envs():
        with Env() as c:
            clock = Clock(c.app.state.store)
            key = 'console/big.json'
            r = put(c, key, {'n': 0, 'pad': PAD})
            total = journal.KEEP + journal.KEEP_LARGE + 8
            for n in range(1, total):
                if n % 3 == 0:
                    clock.t += int(journal.LARGE_EVERY_S) + 5
                r = put(c, key, {'n': n, 'pad': PAD}, r['etag'])
            hs = revs(c, key)
            copies = [h for h in hs if h.get('snapshot', True) and h['rev'] != r['rev']]
            lines = [h for h in hs if not h.get('snapshot', True) or h['rev'] == r['rev']]
            assert len(copies) == journal.KEEP_LARGE, f'{name}: {len(copies)} full copies kept, want {journal.KEEP_LARGE}'
            assert len(lines) <= journal.KEEP, f'{name}: {len(lines)} lines kept, want at most {journal.KEEP}'


def test_small_records_keep_every_copy():
    for name, Env in envs():
        with Env() as c:
            Clock(c.app.state.store)
            r = put(c, 'console/small.json', {'n': 1})
            for n in (2, 3, 4):
                r = put(c, 'console/small.json', {'n': n}, r['etag'])
            assert all('snapshot' not in h for h in revs(c, 'console/small.json')), name
            for n in (1, 2, 3, 4):
                assert c.get(f'/v1/console/small.json:history?rev={n}', headers=H()).json()['data'] == {'n': n}, name
            assert c.post('/v1/console/small.json:restore', json={'rev': 1}, headers=H()).status_code < 300, name


def _ledger(path: Path, n: int) -> bytes:
    db = sqlite3.connect(path)
    db.execute('CREATE TABLE IF NOT EXISTS features (id TEXT PRIMARY KEY, doc TEXT)')
    db.execute('INSERT OR REPLACE INTO features VALUES (?, ?)', (f'f{n}', json.dumps({'n': n})))
    db.commit()
    db.close()
    return path.read_bytes()


def test_a_replaced_sqlite_upload_leaves_no_blob():
    if not DSN:
        return print('    (Postgres only: AXF_DATA_TEST_DSN unset)')
    import test_pg
    with test_pg.PgEnv() as c, tempfile.TemporaryDirectory() as d:
        st = c.app.state.store
        key = '/v1/plugins/shipped-features/ledger.sqlite'
        r = c.put(key, content=_ledger(Path(d) / 'l.sqlite', 0), headers=H(**SQLITE, **{'if-none-match': '*'})).json()
        for n in range(1, 6):
            body = _ledger(Path(d) / 'l.sqlite', n)
            r = c.put(key, content=body, headers=H(**SQLITE, **{'if-match': r['etag']})).json()
        assert st.fetchone('SELECT COUNT(*) AS n FROM blobs')['n'] == 1, 'six uploads, one blob: each replaced copy is freed with the write'
        assert c.get(key, headers=H()).content == body, 'the newest upload reads back'
        # the same bytes again: the blob in use is not taken away
        r = c.put(key, content=body, headers=H(**SQLITE, **{'if-match': r['etag']})).json()
        assert c.get(key, headers=H()).content == body
        # a forced overwrite (the console's path after a conflict) frees the old copy too
        c.put(key + '?force=1', content=_ledger(Path(d) / 'l.sqlite', 9), headers=H(**SQLITE))
        assert st.fetchone('SELECT COUNT(*) AS n FROM blobs')['n'] == 1
        cur = c.get(key + '?meta=1', headers=H()).json()
        assert c.delete(key, headers=H(**{'if-match': cur['etag']})).status_code < 300
        assert st.fetchone('SELECT COUNT(*) AS n FROM blobs')['n'] == 0, 'a deleted SQLite upload leaves nothing'


def test_an_ordinary_blob_keeps_its_history():
    if not DSN:
        return print('    (Postgres only: AXF_DATA_TEST_DSN unset)')
    import test_pg
    with test_pg.PgEnv() as c:
        st = c.app.state.store
        png = {'content-type': 'image/png'}
        r = c.put('/v1/plugins/ui-notes/a.png', content=b'one', headers=H(**png, **{'if-none-match': '*'})).json()
        c.put('/v1/plugins/ui-notes/a.png', content=b'two', headers=H(**png, **{'if-match': r['etag']}))
        assert st.fetchone('SELECT COUNT(*) AS n FROM blobs')['n'] == 2, 'a blob with history keeps the replaced copy until its history row is trimmed'
        assert c.post('/v1/plugins/ui-notes/a.png:restore', json={'rev': 1}, headers=H()).status_code < 300
        assert c.get('/v1/plugins/ui-notes/a.png', headers=H()).content == b'one'


def test_patching_the_builds_store_does_not_copy_it():
    if not DSN:
        return print('    (Postgres only: AXF_DATA_TEST_DSN unset)')
    import test_pg
    with test_pg.PgEnv() as c:
        st = c.app.state.store
        Clock(st)
        doc = {'rev': 1, 'builds': [{'id': f'b{i}', 'rev': 1, 'status': 'pending', 'title': PAD[:60000], 'steps': [], 'notes': []} for i in range(20)]}
        put(c, 'builds/store.json', doc)
        for n in range(2, 12):
            p = c.post('/v1/builds/store.json:patch', json={'head': {'rev': n}, 'lists': {'builds': [{'key': 'b3', 'ifRev': n - 1, 'item': {'id': 'b3', 'rev': n, 'status': 'building', 'title': 'x', 'steps': [], 'notes': []}}]}}, headers=H())
            assert p.status_code < 300, p.text[:300]
        size = st.fetchone("SELECT COALESCE(SUM(octet_length(body)), 0) AS n FROM history WHERE ns='builds' AND path='store.json'")['n']
        rows = st.fetchone("SELECT COUNT(*) AS n, COUNT(body) AS copies FROM history WHERE ns='builds' AND path='store.json'")
        assert rows['n'] == 11 and rows['copies'] == 1, f'eleven revs, one full copy: {dict(rows)}'
        assert size < 2 * len(json.dumps(doc)), f'history holds {size} bytes for ten one-build patches'
        assert c.get('/v1/builds/store.json', headers=H()).json()['builds'][3]['status'] == 'building'


def test_sweep_takes_what_nothing_points_at():
    if not DSN:
        return print('    (Postgres only: AXF_DATA_TEST_DSN unset)')
    import test_pg
    with test_pg.PgEnv() as c:
        st = c.app.state.store
        r = c.put('/v1/plugins/ui-notes/keep.png', content=b'kept', headers=H(**{'content-type': 'image/png', 'if-none-match': '*'})).json()
        with st.tx() as cur:
            cur.execute("INSERT INTO blobs (sha, bytes, size, at) VALUES ('old-orphan', %s, 7, '2026-11-01T00:00:00.000Z'), ('new-orphan', %s, 9, %s)", (b'garbage', b'in-flight', st.now()))
        dry = st.journal.sweep()
        assert dry['blobs'] == {'count': 1, 'bytes': 7} and dry['applied'] is False, dry
        assert st.fetchone('SELECT COUNT(*) AS n FROM blobs')['n'] == 3, 'a dry run removes nothing'
        st.journal.sweep(apply=True)
        left = sorted(x['sha'] for x in st.fetchall('SELECT sha FROM blobs'))
        assert 'old-orphan' not in left and 'new-orphan' in left and len(left) == 2, f'the old orphan goes; a young one (a write in flight) and the blob in use stay: {left}'
        assert c.get('/v1/plugins/ui-notes/keep.png', headers=H()).content == b'kept' and r['rev'] == 1
        # a history row that holds a second copy of a live large record (written before this change)
        big = put(c, 'builds/journal-large/1-2026.json', {'rev': 1, 'pad': PAD})
        with st.tx() as cur:
            cur.execute("UPDATE history SET body = %s WHERE ns='builds' AND path='journal-large/1-2026.json'", (json.dumps({'rev': 1, 'pad': PAD}).encode(),))
        small = put(c, 'console/small.json', {'n': 1})
        seen = st.journal.sweep(history=True)
        assert seen['history']['count'] == 1 and seen['history']['bytes'] == big['size'], seen
        st.journal.sweep(apply=True, history=True)
        assert st.fetchone("SELECT COUNT(body) AS n FROM history WHERE ns='builds'")['n'] == 0
        assert st.fetchone("SELECT COUNT(body) AS n FROM history WHERE ns='console'")['n'] == 1 and small['rev'] == 1, 'a small record keeps its copy'
        assert c.get('/v1/builds/journal-large/1-2026.json:history?rev=1', headers=H()).json()['data']['rev'] == 1, 'the rev still reads: the record is its copy'
        assert st.journal.sweep(history=True)['history']['count'] == 0


def test_the_server_sweeps_when_it_starts():
    if not DSN:
        return print('    (Postgres only: AXF_DATA_TEST_DSN unset)')
    import engine
    import test_pg
    with tempfile.TemporaryDirectory() as d:
        st = test_pg.pg_store(Path(d))
        try:
            with st.tx() as cur:
                cur.execute("INSERT INTO blobs (sha, bytes, size, at) VALUES ('old-orphan', %s, 7, '2026-11-01T00:00:00.000Z')", (b'garbage',))
            os.environ.pop('AXF_DATA_SWEEP', None)
            again = engine.open_store(Path(d) / 'data', dsn=DSN, mode='postgres', schema=st.schema)
            assert again.fetchone('SELECT COUNT(*) AS n FROM blobs')['n'] == 0, 'a start leaves no blob nothing points at'
            with st.tx() as cur:
                cur.execute("INSERT INTO blobs (sha, bytes, size, at) VALUES ('old-orphan', %s, 7, '2026-11-01T00:00:00.000Z')", (b'garbage',))
            os.environ['AXF_DATA_SWEEP'] = '0'
            off = engine.open_store(Path(d) / 'data', dsn=DSN, mode='postgres', schema=st.schema)
            assert off.fetchone('SELECT COUNT(*) AS n FROM blobs')['n'] == 1, 'AXF_DATA_SWEEP=0: nothing is swept'
        finally:
            os.environ.pop('AXF_DATA_SWEEP', None)
            st.drop_everything()


if __name__ == '__main__':
    fails = 0
    for name, fn in [(n, f) for n, f in sorted(globals().items()) if n.startswith('test_') and callable(f)]:
        try:
            fn()
            print(f'ok   {name}')
        except Exception as e:  # noqa: BLE001
            fails += 1
            print(f'FAIL {name}: {type(e).__name__}: {e}')
            import traceback
            traceback.print_exc()
    print(f'axf-data history: {"all ok" if not fails else f"{fails} failed"}{"" if DSN else " (SQLite only: AXF_DATA_TEST_DSN unset)"}')
    sys.exit(1 if fails else 0)
