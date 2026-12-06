# Text Threads (console plugin)

The console screen for the text-message thread viewer at https://johnny.amberxai.com (`apps/text-threads`): the
imported conversations, the backup imports with their reports and the share links, with the same actions as the
site's admin. Uploading a backup stays on the site itself.

## Server part

`server/__init__.py` is the entry; the routes are in `server/routes.py`, mounted at `/api/plugins/text-threads`
(console token, 404 while the plugin is off). Each route calls the Text Threads service API with the service token
and returns the service's JSON unchanged.

| Route | Command | What it does |
| --- | --- | --- |
| `GET threads` | `threads` | every conversation: name, numbers, message count, dates, size, share link |
| `GET threads/{thread_id}/messages` | `messages` | one page of a conversation (`before`, `after`, `around`, `limit`) |
| `PATCH threads/{thread_id}` | `rename-thread` | `{name}`; an empty name puts the original back |
| `DELETE threads/{thread_id}?confirm=true` | `delete-thread` | deletes the conversation, its messages and media for good |
| `POST threads/{thread_id}/shares` | `create-share` | `{expiresAt?, passcode?}`; the link is returned once, an older one stops working |
| `GET shares` | `shares` | every share link and its state (live, expired, revoked) |
| `DELETE shares/{share_id}` | `revoke-share` | the link stops working at once |
| `GET imports` | `imports` | every uploaded backup and its counts |
| `GET imports/{import_id}` | `import-report` | counts per conversation and in total, next to what the file claims |
| `GET settings`, `PUT settings` | `settings`, `settings-set` | the service address and the token variable's name |

Every route is declared in `plugin.json` → `commands` (plugin-commands@1), so it is also on
`/api/control/text-threads/<command>`, MCP (`text-threads_<command>`), `axf text-threads <command>` and voice.
The two deletes are destructive: through control@1 they need a confirm token, and `delete-thread` also refuses
without `confirm=true` on the route itself.

Errors: the service's 400, 404, 409, 410, 413 and 422 keep their status and `detail`. A refused token (401, 403 or
a redirect to the sign-in page), any other answer, a timeout or a dead address is 502 with the reason. No token in
the environment is 503 naming the variable to set.

## Settings

Settings → Plugins → Text Threads. Saved in `settings.json` in the data folder (0600).

| Setting | Default | Notes |
| --- | --- | --- |
| `serviceUrl` | `https://johnny.amberxai.com` (or `AXF_TEXT_THREADS_URL` when nothing is saved) | http or https, the address only |
| `tokenEnv` | `AXF_TEXT_THREADS_TOKEN` | the **name** of the environment variable holding the token; must start with `AXF_TEXT_THREADS_` or `TT_` |

The token is the service's `TT_ADMIN_TOKEN` (24+ characters). It is read from the console's environment on every
call; it is never stored by the plugin, never returned and never sent to a browser.

The public address sits behind axHub's sign-in wall, which answers a caller without a session with a redirect before
the service sees the token. When that happens the routes say so (502). Point `serviceUrl` (or `AXF_TEXT_THREADS_URL`)
at the service's address inside the VPS, for example `http://text-threads:8000`, or let the service's API path
through the wall for bearer callers.

## Systems check

`server/health.py` is optional. When the file exists the entry loads it and calls its `register_later()` (else
`register()`); a missing or broken one never stops the routes. `AXF_TEXT_THREADS_NO_HEALTH=1` skips it.

## Notifications

The plugin sends none, so it has no `notify.json`.

## Install, remove, test

```bash
node apps/console-web/plugins/text-threads/install.mjs
node apps/console-web/plugins/text-threads/uninstall.mjs            # data folder, switched off
node apps/console-web/plugins/text-threads/uninstall.mjs --all      # + this folder: nothing is left
node framework/cli/plugin-lifecycle.mjs check text-threads
node framework/cli/plugin-commands.mjs check text-threads
python3 apps/console-web/plugins/text-threads/server/test.py        # the service is mocked on 127.0.0.1
```

Data: `.axf-console/plugins/text-threads/` (only `settings.json`). Environment: `AXF_TEXT_THREADS_URL`,
`AXF_TEXT_THREADS_TOKEN`, `AXF_TEXT_THREADS_NO_HEALTH`.
