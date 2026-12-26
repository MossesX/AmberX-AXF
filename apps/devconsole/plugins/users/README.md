# Users (the new console)

The owner's screen for everybody who has an account: who they are, their status as a word, when they were last seen,
the apps on their desktop and the room their files take. A plugin on its own (its own icon and window); it is never
in a user's shell.

The accounts are axHub's. This plugin keeps no row: everything it does is a command of the shell
(`amberx.people.*`, amberx-people@1, `framework/core/amberx-people.ts`), reached through `ctx.run`.

| Part | Where |
| --- | --- |
| Commands, which person is open, the dialogs, the temporary password held for its dialog | `index.ts` |
| The page (page@1): head, notes, search and filter, the grid, what a new account starts with, what was done | `screen.ts` |
| What it lists as settings, commands and events | `plugin.json` |
| The accounts' own commands, the pause, the passes to look at a desktop, the log | `framework/core/amberx-people.ts` |
| axHub's users API, called with the hub session of the owner's own request | `../../server/hub-users.ts` |
| One account's desktop and rows (apps, install, copy, remove) | `../../server/user-desks.ts` (`peopleDesks`) |
| The paused page and the read-only look at a desktop | `../../server/host.ts` |
| A person's room for files | `framework/core/amberx-files.ts` (`admin.userLimit`, `userLimitBytes`) |
| Tests and the screens in a real browser | `users.test.ts` |

## What each press does

| Press | Command | Said | Needs his own axHub sign-in on the request |
| --- | --- | --- | --- |
| Add a person | `users.add` | "add the user james" | yes |
| Reset password | `users.password.reset` | "reset the password of james" | yes |
| Sign out everywhere | `users.signout` | "sign out the user james" | yes |
| Pause / Let back in | `users.pause` / `users.resume` | "pause the user james" / "let the user back in james" | here at once; on axHub too when it came |
| Room for files | `users.limit`, `users.limit.default` | "limit the user james to 2 gb" | no |
| Install / take off an app | `users.install` / `users.uninstall` | "install for the user james notes" | no |
| Starter apps | `amberx.users.starter.add` / `.remove` | "add notes to the starter set" | no |
| View as | `users.viewas`, `users.viewas.stop` | "view as the user james" | no |
| Save a copy of their data | `users.export` | "copy the data of the user james" | no |
| Remove | `users.remove.ask`, then `users.remove` | "remove the user james", then "confirm remove the user james" | yes (or "Remove what is here") |

Every one is a registered command, so it runs by a tap, by voice, by REST (`POST /api/shell/run`) and as a tool of
axHub's door (`users_<command>`); the page, Copy, Done, Close and the copy of a person's data are `effect: host` and
are never tools (a person's data is never handed to an AI client).

## The temporary password

Made per call in the host (`tempPassword`, 16 characters in four groups), sent to axHub, shown once in one dialog and
held in memory only until that dialog is closed (five minutes at most). It is in no row, no log entry, no event and
no command's answer except the page itself and its Copy press. A temporary password of the hub's is good for 3 days;
the person must pick their own at their first sign-in.

## What needs axHub

`hub-users.ts` calls `GET /auth/api/session`, `GET /auth/api/users`, `POST /auth/api/users` and
`POST /auth/api/users/<id>` with the `axhub_session` cookie the owner's browser sent with the request being served,
the session's own CSRF value and the hub's Origin. The hub's checks (session, admin, picked password, CSRF, Origin,
JSON) all still decide. Nothing of the hub's is kept here: there is no stored sign-in to fall back on. A request with
no such cookie (axHub's MCP door, a carrier, a browser whose cookie does not reach this address) changes nothing on
the hub and answers `needsHub` with the hub's own users page (`users.hub` opens it).

The sandbox reads the hub's list and changes no account on it (it is a test copy, and the accounts are the live
ones): add, reset, sign out, stop sign-in and delete say so there. Pausing here, room, apps and View as work on the
sandbox's own copy.

## Settings

Listed in `plugin.json` (the framework makes the page): the person offered to add (`firstUser`, `firstUserName`),
whether owners and the history show, and how often the list is read again.

## Check

```bash
npx -y tsx apps/devconsole/plugins/users/users.test.ts
PLAYWRIGHT_PKG=<…/package.json> npx -y tsx apps/devconsole/plugins/users/users.test.ts shots /tmp/users-shots
```

## For the next build of a plugin here

- `server/host.test.ts` loads `main.mjs` in a stand-in page: page code that throws at the top (reading
  `window.location` there) makes that test end with no output at all instead of failing. No "✓ amberx-host@1" line
  means it did not finish.
- `server/accounts.test.ts` pins how the host hands a request on (its source text) and that the only thing read from
  a query is the owner's pass to look at a desktop. Change the host on purpose, and those two checks with it.
- `desktop.css` takes look tokens only (the host test refuses any literal, `rem` included). The 44 px floor for a
  finger is in `framework/ui/axf.css`.
- A command with an `effect` becomes a tool of axHub's door; `read` runs with no approval, so anything that hands out
  a person's data is `host`. After adding commands: `cd apps/devconsole && npx -y tsx server/hub-service.test.ts write`.
- The sandbox shares the live axHub: whatever a plugin does to the hub must only read there.
- A page that re-reads itself (`refresh`) restarts a dialog's opening; leave `refresh` out while a dialog is open.
- The icon packs have twelve glyphs; a name they lack draws the default.
