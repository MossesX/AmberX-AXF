# axf-data migrations

One file per move of data into a new shape. A migration copies, never moves: the source stays as it was, the copy is
counted per kind and compared field by field, and nothing reads the new shape until a mode change says so
(`node framework/cli/data-mode.mjs …`). Every migration can be run again (rows already equal are left alone) and has
`--dry-run` (what it would write) and `--verify` (compare only; exit 2 on any difference).

| File | What it moves |
| --- | --- |
| `m0004_build_items.py` | Every Plan Studio 2.0 plan (plan-tree@1) and every builds@1 record into the one table `build_items` (build-item@1): one row per plan or build, a `status` lifecycle plan → pending → queued → building → built → landed, and a build store `profile`. The number matches `TABLES_VERSION` 4 in `tables.py`. |

Run inside the service container (it has the DSN and the code):

    python migrations/m0004_build_items.py --dry-run --tree /path/to/tree.json
    python migrations/m0004_build_items.py --profile default --tree /path/to/tree.json
    python migrations/m0004_build_items.py --verify --tree /path/to/tree.json

Without `--tree` the plan tree is read from the store key `planner/v2/tree.json`. The same copy and the same check are
available from a checkout as `node framework/cli/data-mode.mjs table shadow` / `table verify` (framework/cli/build-items.mjs
is the JavaScript twin of the row functions here; `test_m0004_build_items.py` holds both to the same rows).
