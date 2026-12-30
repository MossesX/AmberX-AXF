# axHub reaches every store directly: one store at a time, checked

Build p-4e1ab339, step s-db748160, Dec 30 2026. Rules version: d28-b55a7c63 (the framework's shipped defaults).

Brett, Dec 29 2026: axHub is the central server; it does not go through anything to get anywhere; the console
container is only UI. The stores are the ones `docs/axhub-center/audit-stores.md` found axHub reaching only through
the console (or not at all).

## The direct link

Every store of the new console is in one Postgres database (`amberx`; the sandbox `amberx_sandbox`) in
`axf-data-db`. The back end (`axf-backend`, the console's image with `AXF_ROLE=backend`) opens every store and serves
axHub's door at `/mcp`. axHub's direct link to every store below is therefore **one connection**,
`deploy/axhub/axf-backend.downstream.json`: axHub's container on network `axf-data`, straight to
`http://axf-backend:7310/mcp` (sandbox `http://axf-backend-sandbox:7310/mcp`) with axHub's token. The console
(`devconsole`) is not on that path; with `AXF_BACKEND_URL` set it passes its own calls to the same back end, so the
console uses the same store.

## The check

`node deploy/backend/check-stores.mjs --store <name>` (one store per run; `--all` one after another, stopping at the
first failure; `--list` the stores and what each check needs; `--dry-run`). Each check runs from inside axHub's own
container (`docker exec`), to the back end's `/mcp`, never the console's:

1. read the store and count its rows
2. write one marked test row (`axf-store-check-<UTC stamp>`)
3. read it back through the back end
4. read it through the console's own door while it exists (the console sees the same row)
5. remove only that marked row
6. read again: the row is gone and the count is as before

If a step after the write fails, the script removes the marked row before it stops and says so (or says to remove
it by hand, naming the mark). It refuses to run, calling nothing, when: no backup by `backup-db.sh` of the target's
database in the last 24 hours (with its `.counts`); the back end's address is a console's (`devconsole`,
`devconsole-sandbox`, `axf-console`); the token is not in the environment (`$AMBERX_MCP_TOKEN`). The sandbox is the
default; live only with `--live`. Secrets come from the environment only. A store whose check the door cannot do is
named with what is missing before any gate, and nothing is written.

## The table

| Store (audit id) | Direct link axHub has now | The check | Result on the sandbox |
|---|---|---|---|
| File store, records `<every owner>/amberx_files` + `amberx_file_grants`; bytes `devconsole-files:/data` | records: axf-backend `/mcp` (`amberx_files_*`); bytes: **none** | `--store files` | **fail, cannot be checked** (exit 1, nothing written): no write of a file through `/mcp` (bytes go through the `/api/files/` relay, which `/mcp` does not carry); the bytes service has no door for axHub |
| Accounts `ax_plugins$amberx_shell/amberx_rows/accounts` (+ `people`) | axf-backend `/mcp` (`amberx_accounts_list`, `users_*`) | `--store accounts` | **fail, cannot be checked** (exit 1, nothing written): no add (an account is made by a sign-in on axHub), and close only marks a row closed |
| Rules store `ax_framework$rules/amberx_rows/rules` (+ history, results, proposals, plans; settings `rev`, `historySeq`) | axf-backend `/mcp` (`amberx_rules_*`) | `--store rules-store`: add an `off` rule with the mark, get it (back end, then console), remove it, count again | **not run** (exit 4, then exit 3): no token for the sandbox's door, no sandbox axHub on this host, no `axf-backend-sandbox` container (see below) |
| App registry `ax_plugins$amberx_shell/amberx_docs/apps.json` | axf-backend `/mcp` (`amberx_apps`, read) | `--store app-registry` | **fail, cannot be checked** (exit 1, nothing written): the only write is installing or uninstalling a real app; no marked test entry |
| Settings: every owner's `amberx_settings`; desktop documents (`desktop.json`, `dock.json`, `desk-look.json`, …) | axf-backend `/mcp` (`<plugin>_settings*`, `amberx_settings_*`) | `--store settings` | **fail, cannot be checked** (exit 1, nothing written): only declared keys exist, a write changes a real setting; no test key |
| Skins: skin library `ax_plugins$amberx_shell/amberx_rows/{skin-copies,skin-offers}`, `skin-library.json`, `skin-shared.json` | axf-backend `/mcp` (`amberx_skins_*`) | `--store skins`: copy the first preset under the mark, see it in the library (back end, console), delete the copy (`confirm: true`), count again, skin in use unchanged | **not run** (exit 4, then exit 3): as for the rules store |
| Screen edits and landing `ax_apps$devconsole/amberx_rows/changes`, `assets.json`, `ax_plugins$amberx_shell/amberx_rows/landings` | axf-backend `/mcp` (`amberx_edit_*`) | `--store screen-edits` | **fail, cannot be checked** (exit 1, nothing written): an edit changes a real screen and is logged for good, a landing opens a pull request; no test row, no remove of one change |
| Page error log `ax_plugins$amberx_shell/amberx_rows/page-errors` | axf-backend `/mcp` (`amberx_page_errors`, `amberx_page_error`) | `--store page-errors` | **fail, cannot be checked** (exit 1, nothing written): write and read are offered, but the log has no remove, so a test row could not be taken out |
| Plans as axHub sees them: `ax_plugins$build_studio/amberx_rows/items` (+ archive, state, test-log, settings) | axf-backend `/mcp` (`build-studio_*`, `in_charge`) | `--store plans`: `in_charge` first (refused while the old Build Studio is in charge), add a plan with the mark, list (back end, console), remove, count again | **not run** (exit 4, then exit 3): as for the rules store. On live it would also stop at `in_charge` until the driver is switched over |
| Rules as axHub sees them (the Rules plugin's rows) `ax_plugins$rules/amberx_rows/{views,layout,drafts}`, `amberx_settings` | **none**: the Rules plugin is not offered at `/mcp` | `--store rules-plugin` | **fail, cannot be checked** (exit 1, nothing written): no tool at all. The rules themselves are the rules-store line |
| Skins as axHub sees them (the Skins plugin) `ax_plugins$skins/*` | **none**: the Skins plugin is not offered at `/mcp`; its owner has no schema yet | `--store skins-plugin` | **fail, cannot be checked** (exit 1, nothing written): no tool at all. The skin library is the skins line |
| Notices as axHub sees them (Phone Connect) `ax_plugins$phone_connect/amberx_rows/{notices,state}` | axf-backend `/mcp` (`phone-connect_*`) | `--store notices` | **fail, cannot be checked** (exit 1, nothing written): the only write (`phone-connect_tell`) puts a real notice on Brett's phone; `phone-connect_clear` clears the whole list |

`--all` stops at the first store (`files`, exit 1).

## What the back end's /mcp does not offer to axHub (listed, not added silently)

From the audit's list, these have no full path from axHub through the back end. This step adds no tool (new files
only); each is a gap for a later step:

| Store | What is missing |
|---|---|
| File store bytes (`devconsole-files:/data`) | any door for axHub; and an upload through `/mcp` (bytes only pass through the `/api/files/` relay) |
| Rules plugin (`ax_plugins$rules/*`) | every tool: its commands name no `effect`, so it is not offered |
| Skins plugin (`ax_plugins$skins/*`) | every tool: not offered |
| Sandbox plugin (`ax_plugins$sandbox/*`) | every tool: it offers none by design (approve and deny are Brett's); no read path either |
| X Gallery (`ax_plugins$xgallery/*`) | not loaded in the live image, not offered (not touched here) |
| `amberx_admin/*`, `amberx_backup/*` | no tool (amberx-db@1's own tables) |
| Accounts | an add and a remove of one row (by design accounts come from axHub's sign-in) |
| Page error log | a remove of one logged error |
| Settings, app registry, screen edits | a marked test key / entry / edit that changes nothing real |
| Notices | a test notice that is kept but not sent, and a remove of one notice |

Until each has one, the check for it says *cannot be checked* and writes nothing.

## What ran on the sandbox (real output)

The sandbox can be reached from this session (Docker on the VPS). The backup was made and checked first:

```
$ AMBERX_BACKUP_DB=amberx_sandbox deploy/backend/backup-db.sh
backup:  /root/hub/data/axf-backend/backups/amberx_sandbox-20261230T075524Z.dump
size:    6.8M (7077017 bytes)
tables:  57 (57 counted in the dump's snapshot: …/amberx_sandbox-20261230T075524Z.dump.counts)

$ AMBERX_BACKUP_DB=amberx_sandbox deploy/backend/verify-backup.sh
…
ax_framework$rules.amberx_rows              55     55     55
ax_plugins$amberx_shell.amberx_rows         16     16     16
ax_plugins$build_studio.amberx_rows       2078   2078   2078
…
OK: all 57 tables have the same row count in the source and the restored backup; dropping amberx_restore_check.
```

Then `check-stores.mjs` one store at a time (each run's output, trimmed of the two header lines):

```
--store files         FAIL files: cannot be checked through the back end (nothing was written)          exit 1
--store accounts      FAIL accounts: cannot be checked …                                                exit 1
--store rules-store   check-stores: $AMBERX_MCP_TOKEN is not set: … Nothing was called.                 exit 4
--store app-registry  FAIL app-registry: cannot be checked …                                            exit 1
--store settings      FAIL settings: cannot be checked …                                                exit 1
--store skins         check-stores: $AMBERX_MCP_TOKEN is not set: … Nothing was called.                 exit 4
--store screen-edits  FAIL screen-edits: cannot be checked …                                            exit 1
--store page-errors   FAIL page-errors: cannot be checked …                                             exit 1
--store plans         check-stores: $AMBERX_MCP_TOKEN is not set: … Nothing was called.                 exit 4
--store rules-plugin  FAIL rules-plugin: cannot be checked …                                            exit 1
--store skins-plugin  FAIL skins-plugin: cannot be checked …                                            exit 1
--store notices       FAIL notices: cannot be checked …                                                 exit 1
--all                 FAIL files: cannot be checked … / Stopped at files: 0 of 12 passed before it.     exit 1
```

With a stand-in token value (not a secret, only to show the next gate) the three checkable stores stop at the next
gate, before any call:

```
check-stores: no sandbox axHub is running on this host (looked for a container named axhub-sandbox or one routed to
axhub-sandbox.amberxai.com or sandbox-axhub.amberxai.com; set AXHUB_SANDBOX_CONTAINER). Nothing was called.   exit 3
```

The gates hold too: a console's address as the back end is refused (`http://devconsole-sandbox:7310/mcp is a
console's door, not the back end's … Nothing was called.`, exit 2), and `--live` is refused here because no backup of
`amberx` was made in the last 24 hours (exit 5); this step does not run against live.

## Why the three checkable stores are not run

On the sandbox, as of Dec 30 2026 07:55 UTC:

- **No sandbox axHub.** The only axHub container on the host is `axhub-james` (`james.amberxai.com`), which the
  scripts never pick. There is no `axhub-sandbox` container and none routed to a sandbox axHub address.
- **No sandbox back end.** `axf-backend-sandbox` is not running (no `axf-backend*` container at all).
- **No token on the sandbox.** The sandbox console has no axHub token by design (its log: *no axHub token for the MCP
  door: this console is not offered to axHub as a service*), so its door answers 404 to anyone.

So nothing was written, nothing was removed, and the results are *not run*. To run them: start the sandbox back
end (`deploy/backend/README.md` → *Start it on the sandbox*), give the sandbox a hub and a token of its own, connect
it (`node deploy/axhub/connect.mjs axf-backend.downstream.json sandbox`, with `AXF_CHECK_BACKEND_URL` pointed at
`axf-backend-sandbox`), back up, then `--store rules-store`, `--store skins`, `--store plans`, one at a time.
The tool names those three checks call (`amberx_rules_*`, `amberx_skins_library|copy|delete`, `build-studio_plans`,
`build-studio_plan_add|remove`, `in_charge`) are read from the code, not from a live door; the script lists the
door's tools first and names any it does not find.

Text Threads, Expenses, X Gallery, Molly and AmberX Studio were not connected, stopped or touched. Nothing in the
old console was changed. No secret is in this report or the repo.
