# New console database: every app and plugin walled off in its own Postgres schema

Build `pv1`, plan `p-203284ea`, branch `claude/pv1-p-203284ea`. Fable. Dec 24 2026.

Brett (voice, Dec 24 2026): each app walled off, and each plugin too; it must not get slower.

## What changed

Before, all apps and plugins of the new console shared three tables (`amberx_settings`, `amberx_rows`, `amberx_docs`)
told apart by an `owner` column, over one login. The separation was in our code only.

Now Postgres holds the wall:

- **A schema per owner.** `apps/notes` is `ax_apps$notes`, `plugins/notes` is `ax_plugins$notes`, the shell is
  `ax_plugins$amberx_shell`. The name is worked out from the checked owner, never from free text; an app and a plugin
  with the same id get different schemas. Each holds its own `amberx_settings`, `amberx_rows`, `amberx_docs`, plus
  `amberx_changes` (who changed an offered setting) and `amberx_migrations`. A schema is made the first time its
  owner saves, or by `db.install(owner)`.
- **A role per schema** (`axr_<database>_<n>`), with rights in that schema only and nothing in public. Each row also
  carries a `CHECK (owner = '<its owner>')`, so a row can never sit in the wrong schema.
- **The login can do nothing in a schema by itself.** It owns nothing, has nothing in public, cannot make a schema,
  table, role or temp table, and does not inherit any owner's rights. The database now belongs to `amberx_installer`.
- **The role is taken per call, by Postgres.** Every schema has one function of its own (`amberx_do`) that belongs to
  the schema's role and runs as it for that one call. Raw statements and migrations run in a transaction that takes
  the role (`BEGIN; SET LOCAL ROLE …`) and ends before the connection goes back to the pool. Nothing of a role can
  stay on a pooled connection, also after an error.
- **An owner cannot swap its role for another's.** In this database nobody but the installer has a language to write
  functions in, or `set_config`; the layer sends one SELECT / INSERT / UPDATE / DELETE at a time.
- **Schemas and roles are made by a small set of functions owned by the installer role** (`amberx_admin.install`,
  `uninstall`, `restore`, …). The login may only call them. `framework/core/amberx-db-schema.sql` sets it all up; the
  installer runs it as the Postgres admin on every install (one transaction, safe to run again).
- **Sharing is only through what the owner offers.** `db.offer(owner, { settings })` names which settings others may
  read, which they may change, and a check every value must pass. `db.shared(asker, owner)` is the only way across;
  every change is logged with who made it. Nothing is offered by default. Data shared on purpose (the notification
  settings of Phone Connect 2.0) gets an owner of its own, e.g. `shared/notifications`.
- **Real tables when needed.** `db.install(owner, { migrations })` makes declared tables, columns and indexes in the
  owner's schema under its role, numbered 1, 2, 3…; `db.run(owner, sql, params)` reads and writes them. Small apps
  and plugins need none of it.
- **`db.store(owner)` and the plugin contract are unchanged.** No app or plugin had to change.
- **Uninstall** removes the schema and the role after a backup kept 14 days (`db.restore(owner)` puts it back). An
  app's uninstall removes its plugins' too; a plugin's removes only its own. The confirm now says so.
- **The move.** The first set-up moves the three shared tables into the schemas in one transaction, compares counts
  and contents per owner, and keeps the old tables 14 days in `amberx_backup`. A move that does not match changes
  nothing. The way back is one call, `SELECT amberx_admin.unwall()`; the installer uses it for a checkout that
  predates the walls.
- **VPS tooling still works unchanged.** The landing tick, the sandbox gate and the sandbox reset read
  `amberx_rows` as the Postgres admin; those names are now admin-only views over every schema, and writes through
  them are routed to the right schema.

## Speed (same Postgres 16, same data, before and after taking turns, median of 5 rounds)

`apps/devconsole/server/db-walls.bench.ts`. Run on this VPS while other builds were running, so the ranges are wide.

22 owners (a console as it is), 100 rows each:

| what | before: shared tables | after: schema + role per owner | change |
|---|---|---|---|
| read one row | 519 µs (415–1011) | 482 µs (452–536) | -7% |
| save one row | 1059 µs (982–2139) | 1148 µs (1126–1260) | +8% |
| all settings of one owner | 436 µs (402–552) | 557 µs (465–657) | +28% |
| mixed, five at a time | 181 µs (132–504) | 186 µs (173–228) | +3% |
| start-up (migrate, desktop, 20 owners' settings and keys) | 34.6 ms (32.3–108.3) | 39.5 ms (36.8–41.9) | +14% |

With 522 schemas:

| what | before | after | change |
|---|---|---|---|
| read one row | 669 µs (599–814) | 624 µs (522–733) | -7% |
| save one row | 1471 µs (1264–1555) | 1506 µs (1173–1803) | +2% |
| all settings of one owner | 647 µs (585–731) | 673 µs (546–700) | +4% |
| mixed, five at a time | 243 µs (156–322) | 246 µs (176–747) | +1% |
| start-up | 41.8 ms (35.9–47.9) | 45.3 ms (40.8–103.8) | +8% |

Reads, saves and the mixed load are inside the noise at both sizes. Settings and start-up came out a little higher in
these runs with overlapping ranges; measured inside Postgres the schema's function costs about 10 µs more per call
than the bare statement (42 µs against 32 µs), which is 2% of a round trip.

Two designs were measured and thrown away on the way: taking the role with `BEGIN; SET LOCAL ROLE; …; COMMIT` from
the client was three round trips and doubled every read (+104 to +116%); one generic function that switched role
inside Postgres was one round trip but +20 to +60%. The per-schema function is what brought it back to noise.

Making a schema with its role takes about 0.2 s and removing one about 0.07 s (at 522 schemas). That happens once
per install or uninstall, not while the console runs.

## Tests

`apps/devconsole/server/db-walls.test.ts`, 85 checks against a real Postgres 16 (it starts a throwaway container, or
uses `AMBERX_WALLS_PG`):

- app A asked for app B's data with raw SQL is refused by Postgres (42501); the same plugin to plugin, plugin to its
  app, app to its plugin, the shell, writes, the installer's tables, the backups and public
- a statement sent without a role is refused; the login cannot make a schema, table, role or temp table, or take a
  role it was not given
- the role never stays on a pooled connection: one connection call after call, after a refusal, after a statement
  that fails half way, and 120 calls at once over three connections
- swapping role from inside a statement (`set_config`, `DO`, `CREATE FUNCTION`) is refused by Postgres
- a setting the owner did not offer cannot be read or changed; every value is checked; changes are logged
- install, uninstall of one plugin, uninstall of an app with its plugins, backup, restore (also real tables)
- the move (every row, same content and time), a move that fails (everything as it was), the way back and forward
- a second database in the same Postgres (the sandbox's) with its own schemas, roles and login
- an app and a plugin installed and uninstalled through the real shell, app registry and plugin loader; the confirm
  says what happens to the data
- another database in the same Postgres (standing in for the old console's) is byte for byte as it was

Also: `amberx-no-disk-writes.test.ts` (114), `amberx-e2e.test.ts` on the stand-in (59) and against a real Postgres
(57), every other `amberx-*.test.ts`, `host.test.ts` (238), the sandbox plugin (78), both installer dry runs. New CI
check `amberx-db-walls` runs the wall tests, the no-disk test, the end-to-end walk and the installer dry run.

## Files

- `framework/core/amberx-db.ts`: the layer and the set-up SQL; `amberx-db-schema.sql` is generated from it
- `framework/core/amberx-db-standin.ts`: the wall around the tests' stand-in Postgres
- `framework/core/amberx-plugin-loader.ts`, `amberx-apps.ts`: uninstall removes the schema; the confirm says so
- `apps/devconsole/server/main.ts`: hands the pool's `connect` in
- `deploy/install-devconsole.sh`: sets the walls up on every install, before the running container is touched; puts
  the shared tables back for a checkout that predates them
- `.github/workflows/sandbox-e2e.yml`: each database gets its own login role and the walls
- `deploy/dryrun/devconsole.sh`, `framework/cli/ci-checks.mjs`, the `amberx-*.test.ts` stand-ins

## Before this merges: the sandbox

Not done in this step; needs a decision because it touches a database other builds are being reviewed in.

The sandbox is built by the **live** checkout's installer, which does not know the walls until this is merged. To
review this branch at sandbox.amberxai.com the walls have to be set up on the sandbox's database once by hand:

```bash
docker exec -i axf-data-db psql -q -X --set ON_ERROR_STOP=1 -v login=amberx_sandbox -U axf -d amberx_sandbox \
  < framework/core/amberx-db-schema.sql        # from this branch
```

and taken down again before any branch without the walls goes into the sandbox:

```bash
printf 'SELECT amberx_admin.unwall();\n' | docker exec -i axf-data-db psql -q -X --set ON_ERROR_STOP=1 -U axf -d amberx_sandbox
```

After the merge the installer does both by itself, in both directions.

## Known gaps

- `db.run` and migrations take three round trips (a transaction on one connection). The stores do not use them.
- The manifest fields for offers and real tables are not read by the plugin loader yet; `db.offer` and
  `db.install(owner, { migrations })` are called by code. Build space and Phone Connect 2.0 wire their own.
- Owners longer than 60 characters cannot have a schema (a Postgres name is 63 bytes at most).
- Kotlin twin deferred (Android on hold).
- Phone Connect needed no change: no app, screen, command, approval or setting was added.
