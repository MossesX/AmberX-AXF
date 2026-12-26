# The Users screen: add, pause, limit and remove users (amberx-people@1)

Build pv1 / plan `p-3346498e`, Fable, headless, Dec 26 2026. Branch `claude/pv1-p-3346498e`.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

Brett, Dec 25 2026 (voice): do this build so James can get in.

## What it does

Owner only. A plugin of the new console on its own (`apps/devconsole/plugins/users/`, its own icon and window), on
top of the accounts' own commands in the framework (`framework/core/amberx-people.ts`).

- **The list.** Everybody with an account: name, status as a word (Owner, Active, Invited, Invite ran out, Paused,
  Not here yet), last seen, the apps on their desktop, the room their files take against their limit. Search, a
  filter by status. A row opens in place with the facts and every press that works on that person; its menu holds the
  same presses in submenus (Sign-in, Apps, Room for files).
- **Add a person.** axHub makes the account (role user) with a temporary password. It is shown once, in one dialog,
  with Copy. The person must pick their own at their first sign-in; a temporary password is good for 3 days.
- **James, one tap.** The screen opens with "James is ready to add" at the top: **Add James** makes the account
  `james`, shows the temporary password once, and that is all. The build did not make his live account, and no
  password is in the code, the plan, a log or this report. His hub at james.amberxai.com is not touched by anything
  here. (Settings: *A person ready to add*; empty = nobody is offered.)
- **Reset password** (a new temporary one, shown once the same way) and **Sign out everywhere**.
- **Pause.** The account gets a page that says it is paused and nothing else (no desktop, no command, no file link),
  at once, and everything it has is kept. With Brett's own hub sign-in on the request its sign-in on axHub is stopped
  and its sessions ended too. **Let back in** undoes both; the desktop is as they left it.
- **Room for files.** A limit per person (500 MB to 10 GB from the menu, or typed), and the room every account without
  a limit of its own gets (2 GB until he sets another). The file store holds every upload to it and says so in plain
  words. Nothing is ever deleted by a limit.
- **Starter apps** (what a new account starts with) and **an app for one person** (install or take off): only apps a
  user may have; one of Brett's own tools is refused.
- **View as.** Opens the person's desktop the way they see it, in a new tab: a line across the top says whose it is,
  nothing can be pressed or said on it, it is written down who looked at whom, and it ends by itself after 30 minutes
  or with **Stop viewing**.
- **Remove.** Asks first, in a dialog that offers **Save a copy of their data** (one file) and **Pause instead**. The
  press itself asks once more. Then the account is deleted on axHub, closed here for good, and what it saved is
  removed (the database keeps its own backup for 14 days). If axHub refuses or cannot be asked, nothing here is touched.
- **What was done to accounts**: who was added, paused, looked at, removed, and by whom (never a password).

Every press is a registered command (`users.*`), so it runs by a tap, by voice ("add the user james", "pause the user
james", "limit the user james to 2 gb", "view as the user james"), by REST and as a tool of axHub's door.

## axHub: used with Brett's own session, nothing weakened

The accounts stay axHub's. `apps/devconsole/server/hub-users.ts` calls the hub's own users API
(`/auth/api/session`, `/auth/api/users`, `/auth/api/users/<id>`) for the one request being served, with the
`axhub_session` cookie Brett's own browser sent with that request, the session's own CSRF value and the hub's Origin.
Every check of the hub's still decides (session, admin, picked password, CSRF, Origin, JSON). axHub was not changed.

- Nothing of the hub's is kept here: no password, no token, no session. Unlike the old console's relay there is no
  stored owner sign-in to fall back on.
- A request that brought no hub session (axHub's MCP door, a carrier, a browser whose cookie does not reach this
  address) changes nothing on the hub. The answer says so and gives the hub's own users page; the screen has a press
  that opens it. So Claude cannot add, reset or delete an account by itself.
- The press is checked here before the hub is asked: only the owner (the hub's signed headers), only from this
  console's own pages, only as JSON. A user never reaches it: the commands are in no user's shell and are refused by name.
- **For Brett to weigh:** the call names the hub's own Origin, the same way the old console's hub-pages relay does.
  The hub's Origin check exists to stop another site acting for a signed-in admin; that is held here by the host's own
  same-origin check. If he would rather not have that, the fallback already in the screen (open the hub's own users
  page for those five presses) becomes the only way, by switching the relay off.
- **The sandbox** reads the hub's list and changes no account on it: it is a test copy and the accounts are the live
  ones. Add, reset, sign out, stop sign-in and delete say so there. Pausing here, room, apps and View as work on the
  sandbox's own copy. So the add flow itself is seen in the screenshots and the test below, and for real on the live
  console after it lands.

## The shell and a plugin's own page

Checked first, as the step asked: this branch already draws any plugin's own page (page@1,
`framework/core/engines/page.ts`, `drawPage` in `apps/devconsole/main.mjs`; it came in with Build Studio's screen).
Nothing had to be added for that. Three small things were added to the page script for every plugin: an answer that
names a page (`openUrl`) opens it, an answer that hands over a file (`file`, `name`) is saved, and a short press
(Add, Copy, Done) is wide enough for a finger.

## Contract and code changes

| File | Change |
| --- | --- |
| `framework/core/amberx-people.ts` | new: amberx-people@1 (the list, the commands `amberx.people.*`, the pause gate, passes to look, the log, `pausedPage`) |
| `framework/core/amberx-files.ts` | a limit per user over every app and plugin (`admin.userLimit`, `userLimitBytes`, default 2 GB; checked in `begin`); the console's own files have none |
| `apps/devconsole/server/hub-users.ts` | new: the hub's users API for the owner's own request (`HubDoor`), `tempPassword` |
| `apps/devconsole/server/host.ts` | `people`: a paused account gets the paused page; the owner's read-only look (`?as=<pass>`); `AMBERX_HUB_URL` |
| `apps/devconsole/server/user-desks.ts` | `peopleDesks`: one account's apps, install, copy and removal |
| `apps/devconsole/server/main.ts` | wires it; the hub session is carried per request and never kept; a paused account's file links answer nothing |
| `apps/devconsole/plugins/users/` | new plugin: `plugin.json`, `index.ts`, `screen.ts`, `README.md`, `users.test.ts` |
| `apps/devconsole/main.mjs`, `desktop.css` | `openUrl`, a saved file, the "Viewing as" line, "This look has ended" |
| `framework/ui/axf.css` | a short press in a page or its dialog is at least a finger wide |
| `deploy/axhub/devconsole.downstream.json` | the door's tool list, written from the door itself (159 tools) |
| `framework/cli/ci-checks.mjs` | CI check `devconsole-users-screen` |
| `apps/devconsole/server/accounts.test.ts` | two source-pinned checks follow the host's new shape (the one query read is the owner's pass, after the hub's headers said it is the owner) |

Compatibility: an account that was never paused has no row and is not paused. A host given no `people` behaves as
before. `FilesSettings` gained two fields; a user had no limit before and has 2 GB now (no user has files yet).

## Professional grade (rule 25)

1. Complete: every press works; no placeholder. One honest limit: the icon packs have twelve glyphs and none for
   people, so the tile wears the star (adding a glyph means re-baking apps this step may not touch).
2. States: first look, one person, many, nobody matches, very long name, the accounts away (error with Try again),
   no hub sign-in, the sandbox, paused (the person's own page), offline (the shell's own). Each says what to do next.
3. Phone, laptop, very wide, light and dark: screens below; the run reports no sideways scroll and no page error.
4. Status is a word with its colour; phone tap targets are 44 px or more (the run flags any that are not; four were
   found and fixed); every press has an address and a command.
5. The list is held 5 seconds between draws; a page with a question on it is not re-read under the question.
6. Pause instead of remove is offered; remove asks twice and does the hub first; nothing is lost on a refusal.
7. Plain words throughout.
8. Settings (from the manifest), help, tests and uninstall (leaves nothing) are in this build.
9. Second look, trying to break it (done by this session itself: one agent, no sub-agents). Found and fixed: the
   sandbox could have deleted a real hub account; the copy of a person's data would have been an axHub tool that runs
   without approval (now never a tool); the list could show hub facts to a request that brought no hub session; the
   "Viewing as" line sat on the icons and was hard to read; a dialog flickered when the page re-read itself.

## Tests

- New `apps/devconsole/plugins/users/users.test.ts`: **90 passed, 0 failed** (the real host, the walls between users,
  a stand-in hub that holds to the hub's own checks, the plugin loaded as the console loads it).
- `framework/core/amberx-files.test.ts`: 168 passed (4 new, the per-user limit).
- `host.test.ts` 245, `accounts.test.ts` 92, `users-desktop.test.ts` 65, `hub-service.test.ts` 70, page@1 61,
  phone-connect 96, rules 240, sandbox 78, no-disk-writes 145, amberx-e2e 59, settings-check 27: all pass.
- `node framework/cli/framework-rules.mjs check`: 24 of 25; rule 8's finding is only in gitignored local
  `apps/*/_claude/shared/` copies (not tracked, not in CI), as in the step before.
- `bash deploy/dryrun/devconsole.sh`: passed (37 checks).
- `node framework/cli/ci-scope.mjs tests --run` on the build VPS: 272 of 331 passed. Every new-console and
  framework-core entry passed. The 59 that failed are this machine, not the change: 19 need Node 22 to run a
  `test.mts` (the host has Node 20), 26 call `python` (only `python3` is installed), 8 spec checks miss `jsdom` /
  `react` in this checkout's `node_modules`, 2 are `pip` refusing a system install, 1 a Docker name already taken,
  1 a `/tmp/sweep` folder left by another run, 1 the old console's token-control test reading the live store's
  grants, and 1 the untracked local copies named above. CI on GitHub is the judge for those.

## Screens (real browser, the real host and page)

| | |
| --- | --- |
| First look, phone, dark: James ready to add | ![](users-screen/first-look-phone-dark.jpg) |
| First look, laptop, light | ![](users-screen/first-look-laptop-light.jpg) |
| The temporary password, once, phone | ![](users-screen/temporary-password-phone-light.jpg) |
| The temporary password, laptop, dark | ![](users-screen/temporary-password-laptop-dark.jpg) |
| Add a person, phone | ![](users-screen/add-a-person-phone-light.jpg) |
| People, phone, light | ![](users-screen/people-phone-light.jpg) |
| People, phone, dark | ![](users-screen/people-phone-dark.jpg) |
| People, laptop, dark | ![](users-screen/people-laptop-dark.jpg) |
| People, very wide, light | ![](users-screen/people-wide-light.jpg) |
| A person opened, phone, dark | ![](users-screen/person-open-phone-dark.jpg) |
| A person opened, laptop, light | ![](users-screen/person-open-laptop-light.jpg) |
| Remove asks first, phone | ![](users-screen/remove-asks-first-phone-light.jpg) |
| Remove asks first, laptop, dark | ![](users-screen/remove-asks-first-laptop-dark.jpg) |
| Nobody matches, phone | ![](users-screen/nobody-matches-phone-light.jpg) |
| No hub sign-in on the request, phone | ![](users-screen/no-hub-sign-in-phone-light.jpg) |
| Viewing as, phone, dark | ![](users-screen/viewing-as-phone-dark.jpg) |
| Viewing as, laptop, light | ![](users-screen/viewing-as-laptop-light.jpg) |
| What a paused person sees, phone | ![](users-screen/paused-page-phone-light.jpg) |
| What a paused person sees, laptop, dark | ![](users-screen/paused-page-laptop-dark.jpg) |

One option, not three: the screen is the framework's page@1 drawn by the port with the look in force (no look of its
own to choose between); its layout is the same grid every plugin page uses.

## Known gaps

- On the live console, check once that Brett's `axhub_session` cookie reaches devconsole.amberxai.com. If it does not,
  the screen says so itself and the five hub presses open the hub's own users page.
- The hub still sends only the username (the `X-Auth-Uid` change in the accounts report stands). Remove closes the
  account here, so a re-made username starts empty; the gap is only an account deleted on axHub's own page and never
  removed here.
- View as needs somebody who has signed in here at least once; before that they have no desktop to look at, and the screen says so.
- Phone Connect: nothing it needs changed. The new commands reach voice through the shell's own list; no notice kind
  was added.
- The remove dialog and the temporary password dialog were not sent to UI Review from this headless run; the sandbox
  approval covers the screen.
- Kotlin twin deferred (spec/PORTING.md).
