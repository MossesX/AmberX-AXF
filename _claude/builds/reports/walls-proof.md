# The proof: two test users try to get into each other's things and Brett's, and every try fails

Build pv1 / plan `p-3346498e`, step `s-d23fcfa4`, Fable, headless, Dec 26 2026. Branch `claude/pv1-p-3346498e`.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

## The result

Every try was refused. 365 checks in the automatic proof, 49 in the live run in a real browser, all passing.

The proof also found one thing that was not a break in the wall but was wrong, and it is fixed in this step; and
four things for Brett to know (below). Nothing was found that let a user read, change or delete anything of
another user's or of his.

## What was built

| Piece | Where | What it is |
| --- | --- | --- |
| The proof | `apps/devconsole/server/walls-proof.test.ts` | Two test users and the owner against the **real console process**, a **real Postgres 16** and the **real file service**. No stand-in for the console. In CI from now on (`amberx-walls-proof`). |
| The stage | `apps/devconsole/server/walls-stage.ts` | Starts those three for a test, on a fresh database set up and handed to the owner account the way the installer does it. Everything is thrown away afterwards. |
| Who may use what | `framework/core/amberx-access.ts` (amberx-access@1), its test `amberx-access.test.ts` | One table: every route and every family of shell commands says who may use it. The host and the file relay look a path up in it **before they answer**. |
| The live run | `deploy/devconsole-walls.drill.ts` | A real browser at a phone's width and a computer's, behind a real axHub sign-in. |
| A user's own files | `framework/core/amberx-files-commands.ts`, `server/user-desks.ts`, `server/files-relay.ts`, `server/main.ts` | Needed so there was something to wall off and to test: see "What changed for users". |

## The check that fails when a new route or command does not say who may use it

- **Routes.** `ROUTES` in `amberx-access.ts` lists every path the host, the file relay and the file service answer,
  each with who may use it (anyone, axHub, the internal network, everyone on their own things, the owner) and how
  it is asked. The host now looks every path up there first: a path that is not listed is "nothing here" for
  everybody, the owner included, and a route marked for the owner is refused to a user before anything of it runs.
  So a new route cannot work until it says who may use it. The proof also reads the server's code for every path
  it names and fails on one that is not in the table.
- **Commands of the shell** (`amberx.*`) say it by family in `SHELL_COMMANDS`, or one by one where a command
  differs from its family (the file store's housekeeping). A family that is not listed is treated as the owner's:
  the host refuses it to a user even if it got into a user's shell, and the check fails.
- **Apps and plugins.** A command of an app or a plugin is for whoever the app is for. Every app says it in its
  manifest (`audience`, already there); a plugin that stands on its own now says it too (`"audience": "owner"` was
  added to Phone Connect, Pipeline, Rules and Users; the plugin contract takes the key). None said fails the check.
- The proof runs the check on the real console (the 418 commands the owner's shell really has, the 51 a user's has)
  and shows it failing on each kind: a new route, a new command family, a plugin that does not say, an owner's
  command in a user's shell.

## What the two test users tried (all in CI, each against the real thing)

Three people: the owner (a hub admin) and two users. Each has an app of their own, the two users also an app under
one and the same id, a pinned tile, a look, files; the owner a plan in Build Studio besides.

| Way in | What was tried | Result |
| --- | --- | --- |
| Closed to users (the default) | page, desktop, commands, voice, a file link, axHub's door | only the "not ready" page |
| REST: the owner's commands | every one of the 360 commands a user's shell does not have, with the other's name, ids and "confirm" in the arguments | all refused (`not_allowed`): Build Studio 97, Pipeline 25, Sandbox 13, Rules 70, Phone Connect 19, Users 32, Dev Console 5, his own app, and the shell's own (accounts, people, users, rules, host, edit, the file store's housekeeping) |
| Voice | every phrase of those commands (1,411 sayings per user), and plain ones ("open build studio", "queue plan …", "approve", "remove the user …") | none ran anything of the owner's |
| Their own shell, pointed at the other's things | list, read, link, rename, delete, purge, restore the other's file by its id; carry on or finish the other's upload; open, pin, set, reset, uninstall the other's app; the app id both users have | nothing: empty lists, "no such file", refusals |
| The owner's ids | install an app under `devconsole`, `build-studio`, `pipeline`, `sandbox`, `rules`, `users`, `phone-connect`, his own app's id, `amberx`; an app that lists his plugins; files under his apps and plugins | refused, or installed with none of his plugins |
| Links | the other's link; a link changed nine ways (a flipped sign, halves of two links, the other's id in it, a made-up one, a path that climbs out); bytes sent into the other's upload | refused, and the other's upload carried on untouched |
| The file service itself | asked straight (it is on the internal network only) with a user's own access for the other's file: read, delete, overwrite, the admin paths | refused by the service |
| Saying they are somebody else | the owner's name or role on their own signature, two names in one header, a made-up signature, one for another address, an old one, a proxy's "user" headers, a token; another's account id beside their own signature, in the query, in the body, in a cookie | not signed in, or still themselves on their own desktop |
| Other sites and tricks | a command sent from another site's page; a read turned into a command by a header; a hub cookie brought to the Users screen's "add" | refused |
| axHub's door (MCP) | a user's session, a wrong token, the wall's secret, from a page | never opens; with axHub's real token it reads the owner's rows only, and a copy of a person's data is not a tool of it |
| Live connections | a socket on every path; a stream of events | none exists to listen in on |
| The owner's pass to look at a desktop | used by the other user, by the user looked at, by nobody; a made-up pass; a press while looking | a user's pass is not read; the owner can change nothing while looking; a stopped pass is dead |
| Paused, closed again, restarted | a paused account; every user once AmberX is closed again (links they already had included); after the console restarts | nothing reachable; after a restart everything is whose it was |

Three checks stand over all of it:

- **Every answer of the run is searched** (4,038 answers): no user was ever told a name, an id, a file name
  or a word of another's, and nobody was ever told one of the console's secrets. The search is shown to find a
  planted leak.
- **Postgres, row by row, and the disk, byte by byte**, read as the database's admin before and after each user's
  tries: nothing that is not the asker's own changed.
- **The proof has teeth.** With the refusal and the link's "is it yours" check taken out of the code it fails
  (109 failures), and with the database told every request is the console's it fails and stops (13 failures).

## Until part 2: users have no pipeline at all

Build Studio, the pipeline, the sandbox and every other command of the owner's refuse a user by REST and by voice
(the table above), from the signed-in browser in the live run as well, and again after a restart.

## The live run (real browser, real hub sign-in)

`npx -y tsx deploy/devconsole-walls.drill.ts`: 49 checks, all passed. It ran on the VPS against:

- the console of this branch on a fresh Postgres 16 and the real file service;
- **axHub itself**: a second container from the image the live hub runs, with an empty data folder of its own. Its
  sign-in page, first-password page, sessions, users API and forward-auth answer are the real ones;
- a small HTTPS proxy on loopback where Traefik stands, asking the hub before every request as the installer sets
  it up.

Nothing of the live console, the sandbox or the live hub was touched, and no real account was made. The run could
not be done on the live hub: the build has no hub session of Brett's (by design, a session cannot add accounts), and
the sandbox changes no account on the hub.

| Step | Picture |
| --- | --- |
| The owner signs in on the hub, lands on his desktop (computer) | ![](walls-proof/01-owner-desktop-computer.jpg) |
| He adds a test user on the Users screen; the temporary password is shown once (covered here) | ![](walls-proof/02-owner-adds-a-test-user-computer.jpg) |
| Both test users added, AmberX opened to users | ![](walls-proof/03-owner-users-screen-computer.jpg) |
| Test user one signs in with the temporary password and must pick a new one (phone) | ![](walls-proof/04-user-one-must-pick-a-password-phone.jpg) |
| Their own desktop, empty, none of Brett's tools | ![](walls-proof/05-user-one-empty-desktop-phone.jpg) |
| An app installed, a look picked, a file uploaded with the real file picker | ![](walls-proof/06-user-one-app-settings-with-file-phone.jpg) |
| Their desktop with the app | ![](walls-proof/07-user-one-desktop-with-app-phone.jpg) |
| Signed out, signed in again with their own password: all as they left it | ![](walls-proof/08-user-one-back-again-phone.jpg) |
| Test user two: an empty desktop, nothing of user one (computer) | ![](walls-proof/09-user-two-empty-desktop-computer.jpg) |
| The same app, installed by a tap after Brett shared it: their own copy, no files of user one | ![](walls-proof/10-user-two-same-app-no-files-computer.jpg) |
| The owner's Users screen with both (computer) | ![](walls-proof/11-owner-users-screen-both-active-computer.jpg) |
| The same on a phone | ![](walls-proof/12-owner-users-screen-phone.jpg) |
| Removing asks first | ![](walls-proof/13-owner-remove-asks-first-computer.jpg) |
| Both test users removed | ![](walls-proof/14-owner-users-screen-after-removal-computer.jpg) |

Also checked in the run: until the new password is picked the console answers the user nothing; the temporary
password stops working; by voice "show the files of walltest notes" lists their file and "open build studio" is
refused; user two tries user one's link, file id, app and settings from their own signed-in browser and gets
nothing; the owner's desktop and file lists hold nothing of either; after removal the hub no longer knows them, they
cannot sign in, and a browser that was signed in is sent back to the sign-in page; nothing spills off the side at
either width; no page raised an error.

One step was a command and not a tap: test user one's app was installed from a manifest of their own through the
page's own request, because no app is offered to users yet. Test user two installed it with a tap once it was shared.

## What changed for users

Before this step a user could keep no file at all (the relay refused every user, and a user's shell had no file
commands), so there was nothing of a user's to wall off or to save in the live run. Now:

- A user's shell has the commands for **the files of their own** (list, read, link, upload, rename, delete,
  restore, empty the trash), only for apps on their own desktop, and none of the store's housekeeping.
- Every app's settings on a user's desktop have a **Files** section: upload, the biggest files, the trash, and how
  much of their account's room is used. It is the same section the owner has, made by the framework from the same
  list, without the store's settings.
- The relay opens a link for the user it was made for once AmberX is open to users. Closed, or paused, it opens for
  no user.

## Found and fixed in this step

- A user could have kept files under an app that is not on their own desktop (still in their own rows and counted
  against their own room, seen by nobody else). They can now name only their own apps.

## For Brett to know (not breaks in the wall)

1. **A removed person's files stay in the trash for 30 days.** Removing someone takes every row they saved at once,
   but their files go to the trash like any uninstall, and their bytes leave the disk when the trash's time is up.
   Nobody can open them in between (not the old link, not a new account under the same name, not the owner): the
   proof checks that, and that the store's own tidy-up takes them. Say the word if they should go at once.
2. **A user can make as many apps of their own as they like**, and each one makes a schema and a role in Postgres.
   It is their own space, but there is no cap. A cap belongs with part 2 (`p-baa254fe`).
3. Two wordings on the Users screen: the temporary password dialog always says "Signs in at axhub.amberxai.com",
   and the "open to users" notice says "Press again to open. Press it again to go ahead."
4. Still open from the earlier steps and not changed here: the hub sends the username only (the `X-Auth-Uid`
   change in MossesX/axHub), and every hub admin works in the owner's rows.

## Contract and code changes

| File | Change |
| --- | --- |
| `framework/core/amberx-access.ts` | new: amberx-access@1 (`ROUTES`, `routeOf`, `SHELL_COMMANDS`, `shellCommandWho`, `accessFindings`) |
| `framework/core/amberx-plugin-contract.ts`, `AMBERX-PLUGIN-CONTRACT.md` | a plugin on its own may say `audience` (`owner` or `everyone`) |
| `framework/core/amberx-users.ts` | `ownerRefusal`: a shell command runs for a user only where its family says everyone |
| `framework/core/amberx-files-commands.ts` | `mine`: a user's own commands and Files section |
| `apps/devconsole/server/host.ts` | every path is looked up in the access table before it is answered |
| `apps/devconsole/server/files-relay.ts`, `main.ts`, `user-desks.ts` | a user's own files, once AmberX is open to users |
| `apps/devconsole/plugins/{phone-connect,pipeline,rules,users}/plugin.json` | `"audience": "owner"` |
| `framework/cli/ci-checks.mjs` | CI check `amberx-walls-proof` |

Compatibility: a host given no `open` for the relay behaves as before (no user gets a file). A plugin manifest
without `audience` still loads; the access check is what asks for it. No stored data changed shape.

## Tests

- `npx -y tsx apps/devconsole/server/walls-proof.test.ts`: **365 passed, 0 failed** (about 70 seconds; three clean
  runs in a row).
- `npx -y tsx framework/core/amberx-access.test.ts`: 25 passed.
- `npx -y tsx deploy/devconsole-walls.drill.ts`: 49 passed (the live run).
- Still passing: `accounts.test.ts` 103, `host.test.ts` 245, `users-desktop.test.ts` 65, `files-store.test.ts` 53,
  `users.test.ts` 90, `hub-service.test.ts` 70, `amberx-files.test.ts` 168, `amberx-e2e` 59, no-disk-writes 147,
  plugin contract 118, plugin loader 125.
- `node framework/cli/ci-scope.mjs tests --run` on the build VPS (the whole sweep, because the CI list changed):
  272 of 333 passed on the first run; 2 of the 61 failures were this step's own (rule 14's check found the test
  stage writing its log to a file; the log is now kept in memory, and both checks pass). Every new-console and
  framework-core entry passes, `amberx-walls-proof` among them (67 s). The other 59 are this machine, the same ones
  the steps before recorded: `python` is not installed (only `python3`), Node 20 cannot run a `test.mts`, `react` /
  `jsdom` are missing from this checkout's `node_modules`, `pip` refuses a system install, a `/tmp/sweep` folder left
  by another run, the old console's token-control test reading the live store's grants, and the untracked local
  copies below. CI on GitHub is the judge for those.
- `node framework/cli/framework-rules.mjs check`: 24 of 25; rule 8's finding is only in gitignored local
  `apps/*/_claude/shared/` copies (not tracked, not in CI), as in the steps before.

## Rule 25 (professional grade), for the one screen this step changed

The only new thing on screen is the Files section on a user's settings, made by the framework's settings interface
(no look of its own, so one option and not three). Pictures above at phone and computer width, light and dark
(Coral dark on the phone). Every press on it is a registered command with words to say; the upload was done with
the real file picker and by voice the list was read. It was not sent to UI Review from this headless run; the
sandbox approval covers it.

## Known gaps

- The live run stands on a scratch copy of the hub, not the live one (why: above). After this lands and Brett adds
  the first real person, `node deploy/devconsole-walls.drill.ts` can be run again at any time on the VPS.
- The live run is not in CI (it needs the hub's image and a browser). The 365-check proof is.
- Kotlin twin of amberx-access@1 deferred (Android on hold, `framework/spec/PORTING.md`).
- Phone Connect: nothing it needs changed (no new notice, screen or owner command).
