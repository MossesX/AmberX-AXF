"""Blob and history growth over N build changes, measured on Postgres (the numbers in DATA-STORE.md → History stays small).

One build change here is what the pipeline does: one data-patch of one build in a 15 MB builds store (1,170 builds) and
one upload of the shipped-features ledger (a real 105 MB SQLite file). Prints the blobs and history rows and bytes
before and after, and what grew.

    AXF_DATA_TEST_DSN=postgresql://… python3 services/axf-data/measure_growth.py <axf-data folder> <changes> <label>

<axf-data folder> is the code to measure: this folder, or another revision's copy
(`git archive <rev> services/axf-data framework/schemas/data-store.json | tar -x -C /tmp/old`). It works in its own
schema and drops it. Nov 29 2026, five changes: main 895816c69 grew 525 MB of blobs (5 unreferenced ledger copies) and
76.7 MB of history (5 full copies of the store); with the fix 0 bytes of blobs and 15.3 MB of history (the one copy the
hour keeps: the next changes inside the hour add none).
"""
import json, os, sqlite3, sys, tempfile, uuid
from pathlib import Path
code = Path(sys.argv[1]).resolve(); n = int(sys.argv[2])
sys.path.insert(0, str(code)); os.chdir(code)
os.environ['AXF_DATA_NO_APP'] = '1'; os.environ['AXF_DATA_BACKFILL'] = '0'
from pg import PgStore
from store import Caller
tmp = tempfile.mkdtemp()
st = PgStore(os.environ['AXF_DATA_TEST_DSN'], Path(tmp) / 'data', schema='m_' + uuid.uuid4().hex[:10])
who = Caller('svc:measure')
def sizes():
    b = st.fetchone('SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS bytes FROM blobs')
    h = st.fetchone('SELECT COUNT(*) AS n, COUNT(body) AS copies, COALESCE(SUM(octet_length(body)),0) AS bytes FROM history')
    return {'blobs': b['n'], 'blobBytes': int(b['bytes']), 'historyRows': h['n'], 'historyCopies': h['copies'], 'historyBytes': int(h['bytes'])}
# the builds store: 1,170 builds, about 16 MB (main's real size)
pad = 'x' * 13000
doc = {'rev': 1, 'builds': [{'id': f'b{i}', 'rev': 1, 'status': 'pending', 'title': f'Build {i}', 'detail': pad, 'steps': [{'id': 's1', 'text': 'one'}], 'notes': []} for i in range(1170)]}
body = json.dumps(doc).encode()
st.put('builds', 'store.json', body, 'application/json', who, create=True)
# the ledger: a real SQLite file of about 105 MB
f = Path(tmp) / 'ledger.sqlite'
db = sqlite3.connect(f); db.execute('CREATE TABLE features (id TEXT PRIMARY KEY, doc TEXT)'); db.execute('CREATE TABLE raw (id INTEGER PRIMARY KEY, b BLOB)')
for i in range(100): db.execute('INSERT INTO raw (b) VALUES (?)', (os.urandom(1 << 20),))
db.commit()
r = st.put('plugins', 'shipped-features/ledger.sqlite', f.read_bytes(), 'application/vnd.sqlite3', who, create=True)
start = sizes()
for k in range(1, n + 1):
    st.patch('builds', 'store.json', {'head': {'rev': k + 1}, 'lists': {'builds': [{'key': 'b7', 'ifRev': k, 'item': {'id': 'b7', 'rev': k + 1, 'status': 'building', 'title': 'Build 7', 'detail': pad, 'steps': [{'id': 's1', 'text': 'one', 'done': True}], 'notes': []}}]}}, who)
    db.execute('INSERT OR REPLACE INTO features VALUES (?, ?)', (f'f{k}', json.dumps({'n': k}))); db.commit()
    r = st.put('plugins', 'shipped-features/ledger.sqlite', f.read_bytes(), 'application/vnd.sqlite3', who, if_match=r['etag'])
end = sizes()
print(json.dumps({'code': sys.argv[3], 'changes': n, 'storeBytes': len(body), 'ledgerBytes': f.stat().st_size, 'start': start, 'end': end,
                  'grew': {k: end[k] - start[k] for k in start}}))
st.drop_everything()
