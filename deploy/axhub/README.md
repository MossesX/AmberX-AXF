# axHub connections (`deploy/axhub`)

Each `*.downstream.json` here (`axhub-downstream@1`) describes one service axHub lists and forwards calls to. axHub
keeps the route and the token, never the data. `connect.mjs` puts one file on axHub's list and checks it.

| File | axHub service | Address | Network |
|---|---|---|---|
| `axf-backend.downstream.json` | `devconsole` (takes it over) | `http://axf-backend:7310/mcp` | `axf-data` |
| `axf-data.downstream.json` | `data` | `http://axf-data:7700/mcp` | `axf-data` |
| `devconsole.downstream.json` | `devconsole` (today, and the undo of axf-backend) | `http://devconsole:7310/mcp` | `coolify` |

The other files here belong to the old console and are left as they are.

## connect.mjs

```bash
node deploy/axhub/connect.mjs --check                                   # every file maps to a valid axHub service
node deploy/axhub/connect.mjs <file> [sandbox|live] [--live] [--dry-run] # connect one file and check it
node deploy/axhub/connect.mjs <file> [sandbox|live] [--live] --remove   # undo it
```

- One connection per run. The target defaults to the **sandbox** axHub; the live one (`axhub.amberxai.com`) is refused
  without `--live`. Sandbox container: `$AXHUB_SANDBOX_CONTAINER`, or one named `axhub-sandbox` / routed to
  `axhub-sandbox.amberxai.com`. Live: `$AXHUB_LIVE_CONTAINER`, or the one routed to `axhub.amberxai.com`. No other
  hub (such as `james.amberxai.com`) is ever picked.
- It uses axHub's own operator CLI inside the hub's container: `axhub vault set <prefix>-token` (the token, on stdin),
  `axhub services add` (namespace = the file's `prefix`, `allowInsecureHttp` for an internal `http://` name, the
  file's `confirm` as tool policies, preset `recommended`), then `axhub services show`.
- The token comes from the environment only, under the variable the file names in `auth.env`; load it into the shell
  first (`set -a; . <the file in auth.file>; set +a`). It is never an argument, never printed, never in the repo.
- axHub's container only sits on `coolify`. When a file names another network, the script joins the hub to it
  (`docker network connect`). Coolify gives axHub a new container on every deploy, so **run it again after an axHub
  redeploy**; the run is idempotent.
- Exit codes: 0 connected and checked, 1 a check failed, 2 usage or refused target, 3 no such hub here, 4 no token.

## Order (one at a time, sandbox before live)

### 1. The back end (`axf-backend.downstream.json`)

Only once the back end's own container runs (`axf-backend`, the console's image with `AXF_ROLE=backend`, network
`axf-data`, port 7310, `/healthz` answering).

```bash
set -a; . /etc/devconsole/axhub.env; set +a        # AMBERX_MCP_TOKEN
node deploy/axhub/connect.mjs axf-backend.downstream.json            # sandbox
node deploy/axhub/connect.mjs axf-backend.downstream.json live --live # only after the sandbox run passed
```

- **Check:** the run's three checks say yes: axHub lists `devconsole` at `http://axf-backend:7310/mcp`, reaches
  `/healthz`, and opens `/mcp` with the token (its tool count is printed, and any difference from the file). Then one
  read through axHub, e.g. `devconsole.in_charge`.
- **Undo:** `node deploy/axhub/connect.mjs axf-backend.downstream.json [live --live] --remove` connects
  `devconsole.downstream.json` again: the same `devconsole` service points back at the console. Nothing else moves.

### 2. The older data store (`axf-data.downstream.json`)

Only after step 1 is checked on the same hub.

```bash
set -a; . /root/hub/data/axf-data/conf/env/axhub.env; set +a        # AXF_DATA_TOKEN
node deploy/axhub/connect.mjs axf-data.downstream.json               # sandbox
node deploy/axhub/connect.mjs axf-data.downstream.json live --live    # only after the sandbox run passed
```

- **Check:** axHub lists `data` at `http://axf-data:7700/mcp`, reaches `/v1/health`, and opens `/mcp` with the token:
  11 tools (`data_status`, `notes_list`, `note_read`, `note_write`, `settings_get`, `settings_set`, `rows_query`,
  `row_patch`, `data_get`, `data_list`, `data_append`). Then one read through axHub: `data.data_status`.
- **Undo:** `node deploy/axhub/connect.mjs axf-data.downstream.json [live --live] --remove` takes `data` off the list
  and the hub off network `axf-data` when nothing else listed uses it. The token stays in the vault as `data-token`
  until `axhub vault remove data-token`.

## Not connected here

Not connected, stopped or deleted by this work; each is connected when Brett moves it over:

- **Text Threads**
- **Expenses**
- **X Gallery** (comes with its own port, p-745c87bb)
- **Molly** (not needed)
- **AmberX Studio** (not needed)
