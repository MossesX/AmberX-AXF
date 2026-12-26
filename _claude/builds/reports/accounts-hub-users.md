# Accounts: the hub's users reach the new console (build pv1 / plan `p-3346498e`)

Dec 26 2026, Fable, headless. Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What changed

- **No second set of accounts.** axHub keeps them (admin and user roles, passwords, temporary passwords, disable,
  delete, its account page). Nothing here makes an account, signs anybody in or keeps a credential. There is no
  sign-up: a person exists here only because the hub's admin made them an account there.
- **The wall lets signed-in hub users through** to devconsole.amberxai.com (`deploy/install-devconsole.sh`:
  `/auth/verify?user_paths=/`). The sandbox stays hub admins only (`AXF_WALL_USERS=off` in `deploy/install-sandbox.sh`).
- **The host decides who it is on every request** (`apps/devconsole/server/host.ts`, `callerOf`): only from the hub's
  signed headers. A hub admin is the **owner**; every other hub account is a **user**. A name, role or id in a body,
  a query or any other header is never read.
- **A user gets one plain page and nothing else:** "AmberX is not ready for your account yet" (403), with the
  framework's stylesheet and the starter look (never the look Brett picked). Every other path, every command sent or
  spoken, and every file answers 403 `not_ready`. Nothing of Brett's is read from the database for those answers.
  So approvals, vetoes, VPS commands, GitHub, Hostinger and server settings stay owner only: a user can run nothing.
- **A stable id** (`framework/core/amberx-accounts.ts`, amberx-accounts@1): the first time the hub names somebody they
  get an account id here (a row in the shell's `accounts` table in Postgres on axHub). Whatever the next steps let a
  user own is kept under that id, never under the username.
- **The owner's commands:** "who has an account" (`amberx.accounts.list`), "close the account of <name>" then
  "confirm close the account of <name>" (`amberx.accounts.close`). Closing deletes nothing and is asked first.
- **The installer's check tests the new rule instead of dropping the old one.** It asks the running container four
  things and needs `200 401 403 page`: a hub admin gets the shell, a signed-out caller does not, a signed-in user gets
  no data and runs no command, and that user's page is the not-ready page and nothing else. The dry run
  (`deploy/dryrun/devconsole.sh`) fails a container that hands a user the shell, runs a user's command or serves a
  user any other page.

## The hub sends the username only

Checked in axHub's code (read only, `packages/server/src/web.ts`, `/auth/verify`): the wall answers with
`X-Auth-User` (the username), `X-Auth-Role`, `X-Auth-Perms`, `X-Auth-Via` and `X-Auth-Sig`. axHub has a stable id for
every user (`id`, a UUID, in `accounts.ts`) but does not send it.

So that a deleted and re-made username can never inherit the old one's data:

1. Nothing is kept under a username. The account id is random and never reused.
2. Closing an account here cuts the username off from it for good: the same username gets a new, empty account.
3. An account that has been tied to a hub id is never again accepted by its username alone.
4. In this step a user owns nothing at all (they only see the not-ready page), so there is nothing to inherit yet.

**The gap that is left, plainly:** while the hub sends only the username, this side cannot see that an account was
deleted and made again on axHub. Until the hub change below is in, the old account must be closed here when it is
deleted there ("close the account of <name>"). The steps that give users their own data should not land before the
hub change does, or should keep this in their own checks.

## What is needed in the axHub repo (nothing was changed there)

In `packages/server/src/web.ts`, `/auth/verify`, where the `X-Auth-*` headers are set for a signed-in session:

1. Also answer `X-Auth-Uid: <who.user.id>`.
2. Sign it. `X-Auth-Sig` becomes
   `"v2." + ts + "." + hex(HMAC-SHA256(secret, "v2|<ts>|<uid>|<user>|<role>|<perms>|<host lowercased>"))`
   (the same as today's `v1` with the id put in after the timestamp).
3. Apps that only know `v1` (the old console, the wall template) need it kept for them: send `v2` only to hosts that
   ask for it, for example `/auth/verify?sig=v2` in the forwardAuth address (set by the proxy config, not the visitor),
   the way `user_paths` is.

This side is ready for it: the host takes the `v2` form and reads the id only when the signature covers it
(`wallVerify`, `callerOf`), the router already strips a client-sent `X-Auth-Uid` and passes the hub's on, and the
accounts tie themselves to the hub id on the first request that carries it. After that a username that comes back
under another hub id gets a new account by itself and the old one is closed; a renamed hub account keeps its own.
If step 3 is done with `?sig=v2`, one more line is needed here: add it to the verify address in
`deploy/install-devconsole.sh`.

## Other things worth knowing

- **Every hub admin is the owner.** The hub has one role for it. If a second admin account is ever made on axHub it
  has everything Brett has here, as it already did before this step.
- **Live connections:** the host has none today (no WebSocket, no event stream; a test fails if one is added without
  going through the same check). REST, voice and files all pass through `callerOf`. The MCP door takes only axHub's
  own token and names no user: what comes through it is the hub acting for the owner under the hub's own approvals.
- **The not-ready page** is a page@1 document (`notReadyPage`, asset ref `page:amberx-not-ready`) with one state and
  no press. It has no settings, menu or command because a user can do nothing yet.
- **One option, not three:** the page is a single sentence with no choice to make about it; its look is the
  framework's own state block.

## Tests

- `npx -y tsx apps/devconsole/server/accounts.test.ts`: 83 checks (new; CI check `devconsole-accounts`).
- `npx -y tsx apps/devconsole/server/host.test.ts`: 245 checks (two changed for the new rule).
- `bash deploy/dryrun/devconsole.sh`: 34 checks (was 33; the non-admin check now tests the new rule).
- `bash deploy/dryrun/sandbox.sh`: 11 checks (the sandbox's wall is admins only).

## The page

Phone, laptop and very wide, light and dark, as a signed-in hub user sees it (the real host code, signed the way the
hub signs):

| | Light | Dark |
| --- | --- | --- |
| Phone | ![](accounts-hub-users/not-ready-phone-light.png) | ![](accounts-hub-users/not-ready-phone-dark.png) |
| Laptop | ![](accounts-hub-users/not-ready-laptop-light.png) | ![](accounts-hub-users/not-ready-laptop-dark.png) |
| Very wide | ![](accounts-hub-users/not-ready-wide-light.png) | ![](accounts-hub-users/not-ready-wide-dark.png) |
