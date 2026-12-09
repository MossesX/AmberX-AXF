# Lander hooks (hooks@1)

Every `*.mjs` file in this folder is a hook. The lander (`deploy/lander/run.mjs`) loads them on each tick and runs
each one at its stage. A hook can hold the build with a reason. With no hook file here (only this README, an empty
folder, or no folder at all) the lander works exactly as it does without hooks.

## A hook file

```js
// deploy/lander/hooks/20-deploy-freeze.mjs
export const id = 'deploy-freeze';
export const stage = 'pre-land'; // 'pre-land' | 'post-merge' | 'tick'

export async function run(ctx) {
  if (isFrozen(ctx.at)) return { hold: true, reason: 'Deploy freeze until Monday 9:00.' };
  return null; // anything that is not a hold lets the build go on
}
```

The same three as a default export also work: `export default { id, stage, run }`.

- `id`: a short name, unique in the folder. It shows in the build's note and in the lander's answer.
- `stage`: exactly one of the three stages below. A hook for two stages is two files.
- `run(ctx)`: sync or async.

Files run in name order, so a numeric prefix (`10-…`, `20-…`) sets the order. A `*.test.mjs` file is never loaded as
a hook.

## Stages

| Stage | When it runs | What `ctx` adds | What a hold does |
|-------|--------------|-----------------|------------------|
| `pre-land` | Right before the merge: CI is green on the head, the build rules passed, the PR head was read again. | `pr`, `branch`, `head` | The PR is not merged. The build stays at `merging-main` and keeps its place in the line. |
| `post-merge` | After a PR of the build merged into main, before the build is called landed or its next PR is put together. Asked once per merge; a merge the hooks let through is not asked about again. | `pr`, `head`, `mergeSha` | The build is not marked landed (and its next PR is not opened) until the hook lets go. The merge itself stays on main: a hook cannot undo it. |
| `tick` | On every tick, before any build is worked on, also when nothing waits to land. | `builds` (every build the lander sees) | The build picked for this tick is not worked on in this tick. With no build picked there is nothing to hold. |

Every `ctx` also has: `stage`, `hook` (this hook's id), `at` (the tick's time, ISO), `build` (the build's record;
`null` at `tick` when nothing waits), `repo` (the checkout the lander runs git in), `slug` (owner/repo on GitHub),
`base` (`main`) and `remote` (`origin`).

`ctx` is a copy. Changing it changes nothing in the lander or for the next hook.

## Holding a build

Return one of:

```js
return { hold: true, reason: 'why, in plain words' };
return { hold: 'why, in plain words' };
return { result: 'hold', reason: 'why, in plain words' };
return 'hold'; // held with "no reason given": say why instead
```

What happens then:

- The build keeps its place and its status. A hold is not a failure: no attempt is counted, no fix goes out.
- The reason is written on the build once (`Lander: held by hook <id> (<stage>): <reason>`), and again only when the
  hook or the reason changes. The tick's answer carries `hook: { build, id, stage, reason }` and its waiting line.
- The stage is asked again on every tick. When the hook stops holding, the build goes on in that same tick and the
  build gets the note `hook <id> (<stage>) no longer holds the build`.
- The first hook that holds ends the stage for that tick; the hooks after it are not asked.
- A held build keeps its place, so the builds behind it wait too. The watchdog's lander-stall rule
  (`deploy/watchdog/lander-stall.mjs`) sees the same line tick after tick and, after five ticks, alerts the phone once
  that the lander is saying the same thing for that build. That is the signal that a hook has held the line for a
  while; a hold meant to last should say so in its reason.

Anything else (`undefined`, `null`, `true`, `{ ok: true }`, a string that is not `'hold'`) lets the build go on.

## When a hook is broken

A broken hook never stops the line.

- A file that does not load, exports no `id`, an unknown `stage` or no `run`, or repeats an `id` is left out and said
  in the lander's log (`hook <file>: left out (…)`). The other hooks still load.
- A hook that throws, or gives no answer within 60 seconds, holds nothing. The tick says
  `hook <id> (<stage>) failed (…): it holds nothing` and goes on to the next hook.

If a hook must block when it cannot decide, it has to catch its own errors and return a hold.

## What a hook must not do

- No long work. The tick holds the lander's one lock; a hook has 60 seconds.
- No merging, pushing to `main`, or closing PRs. A hook answers; the lander acts.
- No writing to the builds store from inside the hook. Return a hold and the lander writes the note.

## Where the lander keeps its notes

`<lander data folder>/hooks.json` (`AXF_LANDER_DIR`, default `/opt/axf/.axf-console/lander`): per build, the hold in
force and the last merge the `post-merge` hooks let through. It is the lander's own; the entry goes when the build
lands. Nothing is written there while no hook exists.

## Not run

Hooks do not run on a dry run (`run.mjs tick --dry-run`), on a PR sync (`run.mjs sync-prs`), or inside a test run
unless the test hands them over (`tick({ hooks: [...] })` or `tick({ hooksDir })`).

Tests: `node --test deploy/lander/test/hooks.test.mjs`.
