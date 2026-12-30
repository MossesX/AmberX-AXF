# Proof: axHub reads and writes every store with the console switched off

Build p-4e1ab339, step s-7c24a082, Dec 30 2026. Rules version: d28-b55a7c63 (the framework's shipped defaults).

**Result: not run, and it would not pass.** No store passed. This session cannot reach a test copy: there is no
test axHub on this host, and no test token. On top of that, 9 of the 12 stores on the audit's list cannot be
checked through the back end at all, because its `/mcp` has no safe write-and-remove for them. So the console
cannot be called "only UI" yet.

## The script

`node deploy/backend/prove-console-off.mjs [--dry-run] [--keep]` works on a test copy only:

- database `amberx_proof`, restored from a fresh backup of `amberx`
- back end `axf-backend-proof` (`AXF_ROLE=backend`)
- console `devconsole-proof` (`AXF_ROLE=console`, `AXF_BACKEND_URL` set to the test back end)
- test axHub `$AXHUB_TEST_CONTAINER`, which must be named by hand

It refuses, and calls nothing, when any target is a live name or address: `amberx`, `amberx_sandbox`, `devconsole`,
`devconsole-sandbox`, `axf-console`, `axf-backend`, `axf-data`, `axhub-james`, or a hub routed to
axhub.amberxai.com or james.amberxai.com. It also refuses when the database address doesn't name `amberx_proof`, a
token is missing, a test container is already running, or a live `axf-backend` exists. That last one matters
because the connection file's address would then reach the live back end.

The stages run in the order the step asks for:

1. Backup and its check, then the restore.
2. The test back end and console.
3. `connect.mjs` for axf-backend, then for axf-data.
4. The console works through the back end.
5. The console is stopped.
6. Every store in `check-stores.mjs`'s list is checked through axHub. The checks' "console sees it" read goes to the
   back end, because the console is off.
7. `/framework/rules` must answer 200 with `source: "store"`.
8. One marked rule is written while the console is off. The console is started again and must show it, then only
   that rule is removed.
9. `undo.sh` runs. axHub's `devconsole` service must point back at the console, and the console must answer on its
   own.

The script prints one line per store and exits non-zero if any store fails. Afterwards it removes the test
containers and the copy (the backup is kept).

## The real output (Dec 30 2026, this session)

```
$ node deploy/backend/prove-console-off.mjs
Test copy: database amberx_proof (from amberx), back end axf-backend-proof, console devconsole-proof, axHub (none named); image devconsole-sandbox:latest.
REFUSED no test axHub: set AXHUB_TEST_CONTAINER to a test axHub's container (none is picked by itself)
REFUSED no AXF_PROOF_DATABASE_URL: the test containers' database address (database amberx_proof)
REFUSED no AMBERX_MCP_TOKEN: the test axHub's token for the back end
REFUSED no AXF_DATA_TOKEN: axHub's token for axf-data
Nothing was called, started, stopped or written.

FAIL files         cannot be checked: a way to write a file through /mcp: an upload sends its bytes through the console's /api/files/ relay, which /mcp does not carry; the bytes themselves: devconsole-files is only on network axf-data and has no door of its own for axHub
FAIL accounts      cannot be checked: a write: an account row is made only when somebody signs in on axHub; /mcp offers no add; a remove of one row: amberx_accounts_close only marks an account closed (the row stays, by design)
FAIL rules-store   not run: the run was refused before stage 1
FAIL app-registry  cannot be checked: a marked test entry: the registry is one document of the apps that ship; the only write is installing or uninstalling a real app, which a check must not do
FAIL settings      cannot be checked: a marked test key: settings are the keys each manifest declares, so a write changes a real setting; /mcp offers no key of its own for a test row
FAIL skins         not run: the run was refused before stage 1
FAIL screen-edits  cannot be checked: a marked test edit: an edit changes a real piece of a real app's screen and is logged for good (reset logs a second change); a landing opens a pull request. /mcp offers no test row and no remove of one logged change
FAIL page-errors   cannot be checked: a remove of one logged error: the log is a ring of rows with no remove, so a written test row could not be taken out again
FAIL plans         not run: the run was refused before stage 1
FAIL rules-plugin  cannot be checked: every tool: the Rules plugin offers no command to axHub (its commands name no effect), so /mcp has no read and no write of its rows. The rules themselves are the rules-store check
FAIL skins-plugin  cannot be checked: every tool: the Skins plugin is not offered at /mcp, and its owner has no schema yet (nothing saved). The skin library is the skins check
FAIL notices       cannot be checked: a marked test row that is not sent: phone-connect_tell puts a real notice on Brett's phone; a remove of one notice: phone-connect_clear clears the whole list

Stopped: refused before stage 1
Did not pass for: files, accounts, rules-store, app-registry, settings, skins, screen-edits, page-errors, plans, rules-plugin, skins-plugin, notices.
exit 2
```

The gates were checked with a live hub and the live database named as targets, using stand-in token values (not
secrets). Both were refused and nothing was called:

```
REFUSED axhub-james is a live (or someone else's) axHub, not a test one
REFUSED AXF_PROOF_DATABASE_URL names database "amberx", not amberx_proof
Nothing was called, started, stopped or written.
```

## Per store

| Store | Result | Why |
|---|---|---|
| files | fail | `/mcp` has no file write (bytes go through `/api/files/`), and the bytes service has no door for axHub |
| accounts | fail | no add (accounts come from axHub's sign-in), and close only marks a row closed |
| rules-store | not run | no test axHub or token on this host |
| app-registry | fail | the only write installs or uninstalls a real app |
| settings | fail | there is no test key, so a write changes a real setting |
| skins | not run | no test axHub or token on this host |
| screen-edits | fail | an edit changes a real screen and is logged for good |
| page-errors | fail | the error log has no remove |
| plans | not run | no test axHub or token. On the copy it would also stop at `in_charge` while the old Build Studio is in charge |
| rules-plugin | fail | the Rules plugin offers no tool at `/mcp` |
| skins-plugin | fail | the Skins plugin is not offered at `/mcp` |
| notices | fail | the only write sends a real notice to Brett's phone, and clear removes the whole list |

## What it takes to pass

- A test axHub on this host, with its own token. Then run with `AXHUB_TEST_CONTAINER`, `AXF_PROOF_DATABASE_URL`
  (a role on `amberx_proof`), `AMBERX_MCP_TOKEN` and `AXF_DATA_TOKEN` set in the environment.
- Back end `/mcp` tools that allow a marked test row, plus a remove of just that row, for files, accounts,
  app-registry, settings, screen-edits, page-errors and notices. The Rules and Skins plugins also need tools at
  `/mcp` at all.

Until both are done, the result stays **did not pass**.

## Repo tests

- `npx -y tsx apps/devconsole/server/backend-proxy.test.ts`: 51 passed, 0 failed
- `npx -y tsx apps/devconsole/server/role.test.ts`: 40 passed, 0 failed
- `npx -y tsx framework/core/rules-api.test.ts`: 22 passed, 0 failed

Nothing live was stopped, connected or changed. Text Threads, Expenses, X Gallery, Molly and AmberX Studio were
not touched. Nothing in the old console was changed. No data was moved or deleted, and no secret is in this
report or the repo.
