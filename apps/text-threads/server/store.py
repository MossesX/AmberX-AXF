"""Postgres store for Text Threads.

``open_store(config)`` returns a ready ``Store``: it opens a small connection
pool on ``config.database_url`` and applies ``schema.sql`` (idempotent).

The ``Store`` class itself holds only the plumbing. Its data methods come from
``server/store_parts/``: every class whose name ends in ``Mixin`` in any module
of that package is mixed in by discovery, so a new group of methods is added
by dropping a file there, without touching this one.

What a mixin can rely on:

    with self.conn() as c, c.cursor() as cur:   # one transaction, committed
        cur.execute(...)                        # on exit, rolled back on error

    with self.transaction():                    # groups many calls into one
        self.add_message(...)                   # transaction on this thread
        self.add_attachment(...)
"""

from __future__ import annotations

import importlib
import pkgutil
import queue
import threading
from contextlib import contextmanager
from pathlib import Path

import psycopg

SCHEMA_PATH = Path(__file__).with_name("schema.sql")

# Serialises schema.sql across processes starting at the same time.
_SCHEMA_LOCK_KEY = 0x74745F7363686D  # "tt_schm"


class StoreError(RuntimeError):
    pass


class ConnectionPool:
    """A small thread-safe pool of psycopg connections.

    Connections are opened lazily up to ``max_size``; a caller that finds the
    pool exhausted waits up to ``timeout`` seconds. A connection that comes
    back broken is discarded and replaced on the next checkout.
    """

    def __init__(self, conninfo, max_size=8, timeout=30.0):
        if not conninfo:
            raise StoreError("database_url is not set (TT_DATABASE_URL)")
        self.conninfo = conninfo
        self.max_size = max(1, int(max_size))
        self.timeout = timeout
        self._idle = queue.LifoQueue()
        self._lock = threading.Lock()
        self._open = 0
        self._closed = False

    def _connect(self):
        return psycopg.connect(self.conninfo)

    def getconn(self):
        if self._closed:
            raise StoreError("the connection pool is closed")
        while True:
            try:
                conn = self._idle.get_nowait()
            except queue.Empty:
                break
            if self._usable(conn):
                return conn
            self._discard(conn)
        with self._lock:
            can_open = self._open < self.max_size
            if can_open:
                self._open += 1
        if can_open:
            try:
                return self._connect()
            except BaseException:
                with self._lock:
                    self._open -= 1
                raise
        try:
            conn = self._idle.get(timeout=self.timeout)
        except queue.Empty:
            raise StoreError(
                f"no database connection free after {self.timeout:.0f}s"
            ) from None
        if self._usable(conn):
            return conn
        self._discard(conn)
        return self.getconn()

    def putconn(self, conn):
        if self._closed or not self._usable(conn):
            self._discard(conn)
            return
        self._idle.put(conn)

    @staticmethod
    def _usable(conn):
        if conn.closed or conn.broken:
            return False
        if conn.info.transaction_status != psycopg.pq.TransactionStatus.IDLE:
            try:
                conn.rollback()
            except psycopg.Error:
                return False
        return True

    def _discard(self, conn):
        try:
            conn.close()
        except Exception:
            pass
        with self._lock:
            self._open = max(0, self._open - 1)

    def close(self):
        self._closed = True
        while True:
            try:
                self._discard(self._idle.get_nowait())
            except queue.Empty:
                return


class StoreBase:
    """Connection handling shared by every mixin."""

    def __init__(self, config, pool):
        self.config = config
        self.pool = pool
        self._local = threading.local()

    @contextmanager
    def conn(self):
        """Yield a connection; commit on success, roll back on error.

        Inside ``transaction()`` the same connection is handed out again and
        the commit is left to the outer block.
        """
        active = getattr(self._local, "conn", None)
        if active is not None:
            yield active
            return
        c = self.pool.getconn()
        try:
            yield c
            c.commit()
        except BaseException:
            try:
                c.rollback()
            except psycopg.Error:
                pass
            raise
        finally:
            self.pool.putconn(c)

    @contextmanager
    def transaction(self):
        """Run every store call made on this thread in one transaction."""
        if getattr(self._local, "conn", None) is not None:
            yield self._local.conn
            return
        with self.conn() as c:
            self._local.conn = c
            try:
                yield c
            finally:
                self._local.conn = None

    def apply_schema(self):
        sql = SCHEMA_PATH.read_text(encoding="utf-8")
        with self.conn() as c, c.cursor() as cur:
            cur.execute("SELECT pg_advisory_xact_lock(%s)", (_SCHEMA_LOCK_KEY,))
            cur.execute(sql)

    def ping(self):
        with self.conn() as c, c.cursor() as cur:
            cur.execute("SELECT 1")
            return cur.fetchone()[0] == 1

    def close(self):
        self.pool.close()


def discover_mixins():
    """Every ``*Mixin`` class defined in a module of ``store_parts``."""
    from . import store_parts

    found = []
    for info in sorted(pkgutil.iter_modules(store_parts.__path__), key=lambda i: i.name):
        if info.name.startswith("_"):
            continue
        module = importlib.import_module(f"{store_parts.__name__}.{info.name}")
        for name, obj in sorted(vars(module).items()):
            if (
                isinstance(obj, type)
                and name.endswith("Mixin")
                and obj.__module__ == module.__name__
            ):
                found.append(obj)
    return found


def build_store_class():
    mixins = discover_mixins()
    seen = {}
    for mixin in mixins:
        for attr, value in vars(mixin).items():
            if attr.startswith("__") or not callable(value):
                continue
            if attr in seen:
                raise StoreError(
                    f"store method {attr}() is defined by both "
                    f"{seen[attr]} and {mixin.__module__}.{mixin.__name__}"
                )
            seen[attr] = f"{mixin.__module__}.{mixin.__name__}"
    return type("Store", (*mixins, StoreBase), {"__doc__": "Text Threads store."})


Store = build_store_class()


def open_store(config, *, pool_size=8, apply_schema=True):
    """Open the store for ``config`` (needs ``config.database_url``)."""
    pool = ConnectionPool(getattr(config, "database_url", None), max_size=pool_size)
    store = Store(config, pool)
    try:
        if apply_schema:
            store.apply_schema()
    except BaseException:
        pool.close()
        raise
    return store
