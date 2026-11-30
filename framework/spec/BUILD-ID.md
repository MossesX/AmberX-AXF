# build-id@1: one build ID, made on the VPS

Brett, Nov 30 2026: "ONE id, called the build ID." A plan and its build are the same thing at two moments, so they
carry the same id. The id is made in exactly one place, the moment a plan is created in Plan Studio, and it follows the
build through the store, the split, every step, the lander and the landed record. Nothing else may make one.

Reference: `framework/core/build-id.mjs` (pure: format, the maker, the gate). IO: `framework/cli/build-id.mjs` (the
provenance records, the CLI, the ask-the-VPS client). Schema: `framework/schemas/build-id.json` (generated from the
core's `jsonSchema()`). Checks: `framework/spec/check-build-id.mjs`, `framework/spec/check-build-id-makers.mjs`.

## The id

`^[a-z0-9][a-z0-9-]{0,39}$`: at most 40 characters of lowercase letters, digits and dashes, starting with a letter or a
digit. It names the worktree folder (`<worktrees>/<id>`), the branch (`claude/<id>`), the tmux session, the log, the
builds store row and the landed / shipped record, and it is what axHub's `vps.build_*` tools take. The title is the
display name and is kept separately. An id never changes and is never reused.

## The one maker

`makeBuildId({ title, taken, via, by, at, host, plan })` in `framework/core/build-id.mjs` is the only function that
turns words into a new build id. It returns `{ id, record }`; the record is the id's provenance.

It runs in one place: the VPS, inside `createBuildId()` of `framework/cli/build-id.mjs`, which reads every taken name
(builds store ids and aliases, every provenance record), makes the id, and writes the provenance record before it
answers. Every surface reaches that one function the same way:

| Surface | How |
| --- | --- |
| REST | `POST /api/build-id` `{ title, via?, plan? }` → `{ id, record }`; `GET /api/build-id/<id>` → state + provenance |
| MCP | `build_id_create`, `build_id_get` |
| CLI | `node framework/cli/build-id.mjs create "<title>"`, `get <id>`, `check <id>` |
| Voice | AmberX: "new build id for …", "build id status …" (the same console actions) |
| Plan Studio | creating a plan (button, console, CLI, Claude) asks for the id; `plan.id` is the build id |

The console web app never makes an id: it asks the server. A process that is not on the VPS asks the console
(`POST /api/build-id`); it never makes one itself (`createBuildId` refuses off the VPS unless it can reach the console).

`shortBuildId` / `uniqueBuildId` stay exported for the maker's own use and for read-side helpers (`planAliases`, which
names legacy long ids). No other file may call them to name a new build: `check-build-id-makers.mjs` fails CI when
one does.

## Provenance (`build-id-record@1`)

One record per id, written once, never rewritten except to add `plan`.

```json
{ "$axf": "build-id-record@1", "id": "one-build-id-made-on-the-vps", "title": "One build ID made on the VPS",
  "origin": "plan-studio", "via": "button", "by": "Brett", "at": "2026-11-30T14:00:00.000Z", "host": "srv-axf",
  "plan": "one-build-id-made-on-the-vps" }
```

- `origin`: `plan-studio` (made by the maker for a Plan Studio plan), `legacy` (a build or plan that existed before
  this rule; written once by the migration, never by a request) or `approved` (an id the maker did not make that a
  person let through with un-reject).
- `via`: the surface that asked: `button`, `console`, `cli`, `claude`, `mcp`, `voice`, `migration`.
- `plan`: the Plan Studio item the id was made for (the item id in the plan tree; for new plans the same as `id`).

Where: `<projects>/amberx-axf/_data/build-ids/<id>.json`, mapped by `framework/schemas/data-store-paths.json` to the
data-store@1 key `builds/ids/<id>.json`, held by axf-data in the `build_ids` table (`services/axf-data/tables.py`).
Read and written through `framework/core/data-files.mjs`, so it follows the namespace's data-store mode.

## Plan and build share the id; `planRef` is a read alias

- A plan created after this rule gets its build id at creation: the plan item's id in the Plan Studio tree IS the
  build id. Sending it to build makes the builds store record with the same id. No `planRef` is written.
- A plan that existed before the rule, and any other item sent as a plan without having been created as one (a
  section, a duplicated or imported plan), keeps its item id: the maker adopts it as the build ID at the moment it is
  sent (`makeBuildId({ adopt })`), when it is a valid, free build ID. Still made in the one place, with a record.
- A record that already has a `planRef` (builds sent before this rule, plan epics from the build queue) keeps it
  verbatim. It is read-only: `findBuild(store, ref)` resolves the id, then the alias (build-id@1 `alias`, legacy long
  ids), then a stored `planRef`. On every store write (`enforceBuildId` in `withStore`) a changed `planRef` is put
  back and a new record that names a `planRef` other than its own id loses it: a build has one id.
- Readers that ask "which plan is this build from" use `planRefOf(build)`: the stored alias on an old record, the
  build's own id on a build sent from Plan Studio after the rule.

### Migration (`meta.versions.buildId`)

`migrateBuildIdNow` (`framework/cli/builds-store.mjs`; run by the dispatcher on its first pass and by the install on
landing) stamps `meta.versions.buildId = { version: 1, at, by }` in one journalled write (`migrate-build-id`). No record
is rewritten and no id changes. The stamp's `at` is the moment the rule starts: every build in the store then
gets a `legacy` provenance record (`migrateLegacy`); a build created later without a record gets none, and the gate
refuses it. Until the stamp is there the gate judges nothing. A scratch store (`AXF_BUILDS_STORE`, tests) is stamped
only by the run that asks for it.

## The gate (`gateBuildId`)

Run on the VPS at intake (splitting), before anything is split, queued or launched. Pure:
`gateBuildId(id, { record, build })` → `{ ok: true }` or `{ ok: false, reason, detail }`.

| Reason | When |
| --- | --- |
| `missing-id` | no id was given |
| `bad-format` | the id does not match the pattern |
| `not-from-plan-studio` | no provenance record for the id (it was not made by the maker) |
| `repeat` | the id's build is already built, landed or complete (`isLanded`), or was shipped |

A legacy record (`origin: legacy`) passes the provenance test: builds that existed before the rule keep running.
Nothing ever invents an id to get past the gate. Demo builds (demo-build@1: throwaway, named by the demo script with
the reserved `demo-` prefix) are not real builds and are not judged; the maker never gives out a `demo-` id.

Where it runs (`framework/cli/build-gate.mjs`): the dispatcher's every pass (`pipeline.mjs` `gateIntake`, first thing
in `intake`), over every build in `pending`, `queued` or `splitting`; again in the Pipeline 2.0 splitter for a build
that reached it some other way; and in `request()` for an id the caller names. A gate that cannot read its records
fails closed: nothing is split or queued that pass, and one alert says so.

A refused build is parked as `rejected` (builds@1 status) with `rejection: { reason, detail, at, by, from }`
(`build-rejection@1`) on its own record. A request that has no usable id cannot be a row, so it is kept in the store's
`meta.rejected` list (the same `build-rejection@1` plus `title` and a `ref` that is not a build id). Either way one phone
alert goes out through `axf.notify@1` (`build-orchestrator` → `build-rejected`), and the dispatcher, the retry ladder,
the watchdog and the lander never touch a rejected build. Only a person can put it back (`unreject`, personOnly): a
rejected build goes back to the status it was rejected from, and when its id had no record the person's word becomes
the record (`origin: approved`); a rejected repeat is closed and that id may run once more; a request with no usable
id gets a new plan and build ID from the maker, because a person asked for it. Un-reject is never a command a session,
an agent or the console token can run: REST, MCP, the CLI and voice all end at the same check (Brett's own signed-in
console session).

## Status follows the id

There is one record per build, keyed by the id. The lander, builds-live, the landed and shipped records and the plan row
all read and write that record by id. No second key (plan id, pending id, branch name) decides which record a status
belongs to: every status writer (`withBuild`, `setFlowStatus`, builds-live `linkBuild` / run-end, `shipped.mjs`) looks
its build up with `buildById` (the id, or the short alias of a legacy long id: the same build), and the lander's own
store adapter matches `id` only. `findBuild` (which also answers to a pending id or an old `planRef`) is for reading a
name a person typed, never for deciding where a status goes. The lander's merge line holds no record without an id
and no rejected build.

## The watchdog

The expected-state watchdog keeps no hand-written list of allowed builds or sessions. It judges the builds that have an
id and are not complete, and the axf tmux sessions and claude processes that belong to no such build. The Autofixer is
never touched. It runs every 20 minutes. A builds store it cannot read is a health@1 alert, never a silent pass.
(`framework/spec/EXPECTED-STATE.md`.)

## Porting

The core is pure and baked into every app (`src/axf/core/build-id.mjs`). No Kotlin twin: recorded as a deferred gap in
`framework/spec/PORTING.md`.
