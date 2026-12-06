"""Method groups of the Text Threads store.

``server/store.py`` assembles the ``Store`` class from every class named
``*Mixin`` in the modules of this package (modules starting with ``_`` are
skipped). To add store methods, add a module with such a class here.

Rules for a mixin:
  * never import ``server.store`` (it imports this package);
  * reach the database only through ``self.conn()``:
        with self.conn() as c, c.cursor() as cur: ...
    which commits on success and rolls back on error;
  * method names are unique across mixins (the store refuses to build
    otherwise).
"""
