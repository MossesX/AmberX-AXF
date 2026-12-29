# Sandbox page: show that the answer was taken

Build `p-fe97f345`, step `s-eadcfb32`. Rules version: d28-17da43a4 (the framework's shipped defaults).

## What changed

- `apps/devconsole/plugins/sandbox/index.ts`: `progressOf` reads where an answer is off the build's row as the gate
  leaves it (approved, sent, testing, live, failed with why; denied, build told). `waiting`, `open` and the page carry
  it as `answer`. A build takes one answer: the same answer again on that commit writes nothing ("Already approved;
  nothing was sent twice"), the other answer is refused, and two presses at once are taken one after the other.
- `apps/devconsole/plugins/sandbox/screen.ts`: once answered, the Approve and Deny presses are gone and the same
  section shows the steps (each a name and a word: Done, Now, Next, It stopped here), one line of what is happening
  or why it failed, and the build's facts. While the answer is on its way the page reads itself again every 2 seconds.
  The history's chip says where the answer is (Sent, Testing, Live, Failed).
- Plugin version 0.5.0; README section "Approve or deny before anything merges".

## Proof

| Check | Result |
| --- | --- |
| `npx -y tsx apps/devconsole/plugins/sandbox/sandbox.test.ts` | 120 passed |
| `npx -y tsx apps/devconsole/server/desktop-icons.test.ts` | 70 passed |
| `apps/devconsole/plugins/sandbox/answer.clickthrough.test.ts` (real console, Postgres 16, Chromium; the page is never reloaded) | 23 passed |
| `node framework/cli/framework-rules.mjs check` | 19 rule checks passed |

The gate itself is not run in the drill; its part is played by writing what it writes into the row.

## Pictures (from the drill)

Computer, light: [waiting](sandbox-answer-taken/desktop-light-1-waiting.png),
[approved](sandbox-answer-taken/desktop-light-2-approved.png), [sent](sandbox-answer-taken/desktop-light-3-sent.png),
[testing](sandbox-answer-taken/desktop-light-4-testing.png), [failed](sandbox-answer-taken/desktop-light-5-failed.png),
[live](sandbox-answer-taken/desktop-light-6-live.png).
Phone, dark: [waiting](sandbox-answer-taken/phone-dark-1-waiting.png),
[denied](sandbox-answer-taken/phone-dark-2-denied.png), [build told](sandbox-answer-taken/phone-dark-3-told.png).
