# Each user gets their own desktop (amberx-users@1)

Build pv1 / plan `p-3346498e`, step `s-061384bc`, Opus, headless, Dec 26 2026. Branch `claude/pv1-p-3346498e`.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What it does

- **Closed to users by default.** Nothing changes on the live console until Brett opens it: a user keeps getting the
  "not ready" page. "open amberx to users" (`amberx.users.open`) or the **Open to users** switch in the Dev Console's
  settings (new section **Users**) opens it; "close amberx to users" closes it again and every desktop is kept.
- **A shell per account.** While open, each user account gets its own AmberX shell (`apps/devconsole/server/user-desks.ts`,
  `createUserDesks` in `framework/core/amberx-users.ts`): its own app registry, windows, dock, tiles, settings screens,
  settings pages and skin preview. Made on the account's first request (once, however many arrive together), let go of
  after 30 minutes idle or past 200 held, rebuilt from the account's rows on the next request.
- **Its own rows.** Everything it saves lands in Postgres under the account id (amberx-db@1 version 4 row level
  security): installed apps, arrangement, pins, the skin and side it picked (its own appearance document), every app's
  settings. Install or remove = that account only; Brett's desktop and other users' are untouched.
- **Starter set.** A new account starts with exactly the apps Brett picked ("add notes to the starter set", eight at
  most), on its first visit only; later changes only affect new accounts.
- **User-built apps.** An app a user installs from their own manifest is on their desktop only. Brett lists them
  ("what apps have users built"), shares one ("share my diary with everyone") so every user may install it, or stops
  sharing it.
- **Brett's tools refused, not just hidden.** amberx-app@1 gains `audience` (`owner` default, `everyone`). Owner apps
  and their plugins, standalone plugins and the shell's owner commands are never loaded into a user's shell or offered
  to one. A user who names one by command, phrase, app, address or manifest id gets 403 `not_allowed`
  ("Dev Console is Brett's own and is not open to your account.") before anything runs (`ownerRefusal`,
  `ownerVoiceRefusal`). The starter set and sharing refuse them too.

## Contract and code changes

| File | Change |
| --- | --- |
| `framework/core/amberx-users.ts` | new: amberx-users@1 (decision row `users.json`, `userCatalog`, `createUserDesks`, refusals, `amberx.users.*` commands, `usersSection`) |
| `framework/core/amberx-apps.ts` | manifest key `audience` (`APP_AUDIENCES`, `openToUsers`); `catalog` may be a function; `starter` for a first start (default unchanged: the whole catalog) |
| `framework/core/amberx-shell.ts` | `dispose()`: stop apps and drop listeners, nothing saved touched |
| `apps/devconsole/server/host.ts` | `HostWorld` / `HostUsers`; one `serve()` for the owner's desktop and a user's; `not_allowed` refusals; a user's view carries `desk` |
| `apps/devconsole/server/user-desks.ts` | new: builds a user's world, Brett's commands, the account list |
| `apps/devconsole/server/main.ts` | wires it; Users section in the Dev Console's settings |
| `apps/devconsole/main.mjs` | empty desktop uses the host's words for a user (status role, address) |
| `apps/devconsole/app.manifest.json` | `"audience": "owner"` (explicit) |
| `framework/cli/ci-checks.mjs` | CI check `devconsole-users-desktop` |

Compatibility: an app manifest without `audience` is the owner's, so every existing app stays exactly as it was. The
owner's world is the same objects as before (the host just names them `ownerWorld`).

## Tests

- New `apps/devconsole/server/users-desktop.test.ts`: **65 passed, 0 failed** (real host, real per-user wiring, real
  database layer over the stand-in that walls users apart like row level security). Covers: closed by default; starter
  set; per-user install / remove / windows / dock / tiles / app settings / skin and look.css; the starter set refusing
  Brett's tools; eleven refusals (commands, voice, app names, address, manifest id); a user's own voice command; user-built
  app private until shared; new-account starter vs existing desktops; close and reopen keeps desktops; rows per account;
  the Users section's presses are all registered commands; held desktops made once and let go of.
- `node framework/cli/ci-scope.mjs tests --run`: see the result line in the step's final message.
- `node framework/cli/framework-rules.mjs check`: 24 of 25 pass; rule 8's plugin-lifecycle finding is only in gitignored
  local `apps/*/_claude/shared/` copies (not tracked, not in CI), untouched by this step.

## Screens (local, in-process host, real page and look)

| | |
| --- | --- |
| A user's desktop, phone, light: the starter set (Notes) and an app to install | ![](users-desktop/user-desktop-phone-light.jpg) |
| A user's desktop, desktop, dark | ![](users-desktop/user-desktop-desktop-dark.jpg) |
| A user's empty desktop, phone, dark: what it means and what happens next | ![](users-desktop/user-empty-phone-dark.jpg) |
| Brett: Dev Console settings → Users, desktop, dark | ![](users-desktop/owner-users-settings-desktop-dark.jpg) |
| Brett: Dev Console settings → Users, phone, light | ![](users-desktop/owner-users-settings-phone-light.jpg) |

## Known gaps

- No app on this host is for everyone yet, so on the live console a user's desktop starts empty until one ships with
  `"audience": "everyone"` or a user-built app is shared. That is the point of "never Brett's tools".
- Standalone plugins (no app) are always Brett's; a plugin manifest can't yet say it is for everyone.
- A user's Files section of an app's settings is left out (it carries server housekeeping); their files are already
  theirs at the store. For the limits step.
- The sandbox stays hub admins only (`AXF_WALL_USERS=off`), so trying it as a user there needs a second admin-free wall.
  A user's desktop can be checked in the sandbox by Brett only through the test or the local shots above.
- Desktops held in memory are per container: fine with one container; more than one would need sticky sessions.
- Kotlin twin deferred (spec/PORTING.md).
