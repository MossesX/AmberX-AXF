"""axf-data sweep: what the Postgres store holds for nothing, and its removal.

  python3 sweep.py                      report only: unreferenced blobs, and history copies that duplicate a live record
  python3 sweep.py --apply              delete the unreferenced blobs (the server does this at every start too)
  python3 sweep.py --apply --history    also drop the full copy a history row holds of a record over 1 MiB while that rev
                                        is still the live one (the record is the copy; the row keeps its line)
  python3 sweep.py --apply --vacuum     then VACUUM blobs and history, so Postgres reuses the space (no table lock)

Inside the container: `docker exec axf-data python3 sweep.py`. DSN from --dsn or AXF_DATA_DSN. See PgJournal.sweep (pg.py).
"""
from __future__ import annotations

import argparse
import json
import os
import sys


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description='axf-data: sweep unreferenced blobs and duplicate history copies (Postgres)')
    ap.add_argument('--dsn', default=os.environ.get('AXF_DATA_DSN', ''))
    ap.add_argument('--data', default=os.environ.get('AXF_DATA_DIR', '/data'))
    ap.add_argument('--schema', default=os.environ.get('AXF_DATA_PG_SCHEMA', 'public'))
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--history', action='store_true')
    ap.add_argument('--vacuum', action='store_true')
    ap.add_argument('--grace', type=int, default=600, help='leave blobs younger than this many seconds (a write in flight)')
    a = ap.parse_args(argv)
    if not a.dsn:
        print('sweep needs Postgres: pass --dsn or set AXF_DATA_DSN', file=sys.stderr)
        return 2
    from pg import PgStore
    pg = PgStore(a.dsn, a.data, schema=a.schema)
    out = pg.journal.sweep(apply=a.apply, history=True, grace_s=a.grace) if not a.apply else pg.journal.sweep(apply=True, history=a.history, grace_s=a.grace)
    if a.apply and a.vacuum:
        with pg.lock:
            conn = pg._ensure()  # noqa: SLF001
            conn.commit()
            auto, conn.autocommit = conn.autocommit, True
            try:
                for t in ('blobs', 'history'):
                    conn.execute(f'VACUUM "{t}"')
            finally:
                conn.autocommit = auto
        out['vacuumed'] = ['blobs', 'history']
    print(json.dumps(out, indent=1))
    return 0


if __name__ == '__main__':
    sys.exit(main())
