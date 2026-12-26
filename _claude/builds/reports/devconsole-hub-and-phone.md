# Claude, voice and the phone reach the new Build Studio

Build pv1, plan `p-4143c48d`, Fable, Dec 26 2026. Branch `claude/pv1-p-4143c48d`.
Rules version: d27-7208ebe0 (the framework's shipped defaults).

## What was asked

Claude reaches Build Studio through axHub's `axf-console` service, which is the old console. Connect the new console
to axHub as its own service, so Claude can read, add, edit, send, recall and archive plans and see the pipeline there,
with the same approvals as now. Before the switch the old one answers, after it the new one, and the one not in
charge says plainly where to go. Phone Connect: start approvals, steps over their time cap, stuck steps, failures and
landings must still reach the phone. Every command works by voice.

## What was built

### 1. The new console is its own service on axHub: `devconsole`

| Part | Where |
| --- | --- |
| The door: a shell's commands as MCP tools (amberx-mcp@1) | `framework/core/amberx-mcp.ts` |
| What this console offers, who is in charge, `say`, `commands`, `plan_park`, `in_charge` | `apps/devconsole/server/hub-service.ts` |
| The route `POST /mcp` and the hub's token | `apps/devconsole/server/host.ts`, `main.ts` |
| What a command does and takes (`effect`, `takes`; two optional command keys of amberx-plugin@1) | `framework/core/amberx-plugin-contract.ts`, `AMBERX-PLUGIN-CONTRACT.md`, `amberx-shell.ts`, `amberx-plugin-loader.ts` |
| The document axHub registers the service from | `deploy/axhub/devconsole.downstream.json` |
| The token, made once, for the container and for axHub | `deploy/install-devconsole.sh` (`/etc/devconsole/env`, `/etc/devconsole/axhub.env`, both root only) |

- **124 tools.** Build Studio 92, Phone Connect 16, the Pipeline 12 (each plugin's own commands and its three settings
  commands), and four of the host's own. A command added to a plugin's manifest is a tool on the next start; nothing is
  written twice.
- **Read, add, edit, send, recall, archive, see the pipeline**: `build-studio_plans` / `_plan`, `_plan_add`,
  `_plan_edit` / `_step_add` / …, `_queue` / `_pend` / `_emergency`, `_recall`, `_archive_add` / `_archive` /
  `_archive_restore`, `_orchestrator` / `_pipeline_status` / `_slots`, `pipeline_status`. The test does exactly this
  list through the door.
- **The same approvals as now.** In the old console a read runs, a write is a veto call and deleting from the archive
  is approved. Here: `read` runs at once (47 tools), `change` is a veto call (71), `remove` is approved call by call
  (6: `archive.delete`, `driver.take`, `driver.release`, the pipeline's `on`, `off`, `give-up`). The downstream
  document is written from the door and the test fails when they differ.
- **Never offered:** the host's commands (`pipeline.hello`, `pipeline.report`, `driver.sync`, the carrier's two, the
  pages), and every plugin that does not offer itself: the Sandbox's approve and deny and the Rules stay a person's.
  `say` cannot get around either.
- **Who may call:** only axHub's own token (a bearer, compared in constant time, 32 characters or more). A session, a
  browser, a wrong or short token are refused; with no token set (the sandbox) the door answers "not connected". The
  open health answer says nothing of it.
- **A call from outside never moves the screen.** Found on the way: a nav command run by REST opened the app's window
  whoever asked. It now opens only when nobody else is named as the one who asked (`framework/core/amberx-apps.ts`).

### 2. The one not in charge says where to go

- Before the switch: `in_charge` says the old Build Studio (service `axf-console`) is in charge; every read here
  carries `inCharge` and says it is a copy and how old; every change is refused and its message names `axf-console`.
- After the switch: the answers say this one is in charge and that nothing changed in the old one is built.
- **Not done, and why: the old console itself is not changed** (rule 24: nothing touches it). After the switch its
  Build Studio still takes a change and says nothing. Two things cover it without touching it: its pipeline is off
  (the switch is refused otherwise), so nothing changed there is ever built; and the new service's instructions and
  `in_charge` tell every session which one to use. Closing that door properly is a change in axHub (take the
  `build-studio_*` write tools of `axf-console` off its list at the switch), which is the hub's own repo.

### 3. Every command works by voice

- `say { text }` runs what was said exactly as his own voice does in the console. The test says the first phrase of
  every offered command and fails when one is not heard.
- Voice from the page is unchanged (`POST /api/shell/voice`).

### 4. Phone Connect in the new console

| Part | Where |
| --- | --- |
| The plugin (on its own: its icon, its window, its page, its settings) | `apps/devconsole/plugins/phone-connect/` |
| The carrier on the VPS host | `deploy/devconsole-phone.mjs`, `/etc/cron.d/devconsole-phone` (every minute, four passes 15 s apart) |

- A build waiting for an answer in the sandbox ("start approval"), a step over its time cap, a stuck step (and a
  build the pipeline cannot move), a failure and a landing each become one notice: a row, sent once, to the paired
  phone through axHub's `phone.notify`.
- The container can reach nothing outside and holds no hub token, so the host carries them, the same way the
  pipeline's driver reaches the console.
- Not sent = tried again (5 tries), then shown as **Not sent** with the hub's words and a **Send again**. Old news
  (six hours) is never sent late. The sandbox sends nothing. Off drops what waits and says how many.
- The pipeline's loud alerts go this way too; its own axHub tool is a second road, used only when one is set, and it
  no longer raises "alerts stay in the console".

## Tested

| Test | Checks |
| --- | --- |
| `npx -y tsx apps/devconsole/server/hub-service.test.ts` | 70 |
| `npx -y tsx apps/devconsole/plugins/phone-connect/phone-connect.test.ts` | 96 |
| `node deploy/devconsole-phone.test.mjs` (the real plugin, a stand-in hub) | 24 |
| `bash deploy/dryrun/devconsole.sh` (token, carrier's cron line, the sandbox gets neither) | 31 |
| `npx -y tsx framework/core/amberx-plugin-contract.test.ts` | 118 |
| `python3 apps/devconsole/plugins/pipeline/test.py`, `pipeline.test.ts` | 80, 71 |
| `apps/devconsole/server/host.test.ts`, `build-studio/*.test.ts`, `amberx-apps`, `amberx-shell`, `amberx-plugin-loader` | green |
| `node framework/cli/framework-rules.mjs check` | 25 rule checks passed |

The click-through (`apps/devconsole/clickthrough.test.mjs`, run against a live console) gained step 16: Phone Connect
by voice, reading only, so a run never buzzes his phone.

## The Phone Connect page

Drawn by the shell from a page@1 document, with the framework's controls and the look in force. No page errors, no
sideways scroll and no tap target under 44 px on the phone in any of the 20 shots.

| | |
| --- | --- |
| Phone, light | ![](devconsole-hub-and-phone/many-phone-light.png) |
| Phone, dark | ![](devconsole-hub-and-phone/many-phone-dark.png) |
| Laptop, light | ![](devconsole-hub-and-phone/many-laptop-light.png) |
| Laptop, dark | ![](devconsole-hub-and-phone/many-laptop-dark.png) |
| Very wide | ![](devconsole-hub-and-phone/many-wide-light.png) |
| A notice did not get through (laptop) | ![](devconsole-hub-and-phone/not-getting-through-laptop-light.png) |
| A notice did not get through (phone, dark) | ![](devconsole-hub-and-phone/not-getting-through-phone-dark.png) |
| Before the carrier has asked | ![](devconsole-hub-and-phone/first-look-phone-light.png) |
| Nothing sent yet | ![](devconsole-hub-and-phone/empty-ready-laptop-light.png) |
| One kind off | ![](devconsole-hub-and-phone/one-kind-off-laptop-light.png) |
| Off | ![](devconsole-hub-and-phone/off-phone-light.png) |

States: nothing yet, one, many, long text, not getting through, the carrier not asking, off, the sandbox, the other
plugins missing. Each says what happened and what to do next.

## Not proven here

- **axHub was not reachable from this session** (its tools were not granted), so two things were not done against
  the real hub: registering the service, and one real call of `phone.notify`. Both are built to its written
  contracts (`axhub-downstream@1` as the two documents already in `deploy/axhub/`; PHONE-CONNECT.md's `notify`) and
  tested against stand-ins. The first real proof after the deploy: `in_charge` through the hub, and "send a test
  notice to my phone".
- **Nothing is deployed.** The token, the cron line and the door come with the next `deploy/install-devconsole.sh`.

## Not done, and why

- **The phone's app has no new version.** It already shows a `notify` and opens its page; nothing in it had to change
  (and Android work is on hold). Rule 22 asks for a new version only when the phone needs something.
- **Approve and Deny are not on the notice.** The notice opens the sandbox, where the answer is given. A decision
  never travels as a command (PHONE-CONNECT.md, personOnly).
- **The old console after the switch** (above).
- **UI Review.** It is a plugin of the old console; this build may not write to it (rule 24). The page is shown above
  and runs in the sandbox for his answer (rule 23).

## To carry on

1. Deploy the branch to the sandbox, then live (`deploy/install-devconsole.sh`): it makes the token and the cron line.
2. axHub: register `deploy/axhub/devconsole.downstream.json` (token file `/etc/devconsole/axhub.env`).
3. On the VPS: the host's hub token in `/etc/devconsole/phone.env` (`AXHUB_TOKEN=…`) if the pipeline's env file has none.
4. "Send a test notice to my phone".
