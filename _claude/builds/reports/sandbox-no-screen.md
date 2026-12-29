# Only builds that change a screen wait in the sandbox

Build `p-fe97f345`, step `s-724284a6`, Dec 29 2026. Rules version d28-17da43a4.

Brett, Dec 28 2026: "You don't need to do things in the sandbox unless it's a UI."

## What changed

- The sandbox gate (`deploy/sandbox-gate.mjs`) judges every pull request from the files it really changes. A build
  that changes nothing on screen is not put in the sandbox and does not wait for him: the gate signs a no-screen pass
  for that exact commit, CI runs, and it merges by itself once CI is green. A build that changes a screen, a file the
  gate does not know, a list of files it could not read whole, or the gate itself waits for him as before.
- `merge-gate.yml` still writes the required status only from a signed answer, and checks a no-screen pass a second
  time against the pull request's files before it writes it.
- The Sandbox page lists a no-screen pass in *Builds approved and denied* as "No screen changed" with where its merge
  is. Help, the README and the rules text say the new rule.

## On screen

The only change on screen is one kind of row in the history, and the words of Help and of the empty page.

| | |
| --- | --- |
| Computer, light: a no-screen build being tested | ![](sandbox-no-screen/desktop-light-7-no-screen.png) |
| Phone, dark: the same | ![](sandbox-no-screen/phone-dark-4-no-screen.png) |
| Phone, dark: after it merged, said by the page itself | ![](sandbox-no-screen/phone-dark-5-no-screen-live.png) |

One look was made, not three: the row uses the history grid and the chip the page already has, with new words.

## Proof

| Case | Where |
| --- | --- |
| A text-only build passes, is signed, merges on green CI, nobody asked | `deploy/sandbox-gate.test.mjs`, `deploy/sandbox-gate.drill.test.mts` (real git, real plugin) |
| A server-only build, the same | `deploy/sandbox-gate.test.mjs` |
| A screen change waits, however green and however long | `deploy/sandbox-gate.test.mjs`, the drill |
| A mix of both waits, whatever the build says about itself | `deploy/sandbox-gate.test.mjs`, the drill |
| A build that turns into a screen change on a later commit (and back) | `deploy/sandbox-gate.test.mjs` |
| Files the gate does not know, a list cut short, a change to the gate | `deploy/sandbox-gate.test.mjs` |
| GitHub refuses a signed pass whose files change a screen | `deploy/sandbox-gate.test.mjs` |
| The page and voice: listed, never his to answer, help | `apps/devconsole/plugins/sandbox/sandbox.test.ts`, `answer.clickthrough.test.ts` (a real browser) |
