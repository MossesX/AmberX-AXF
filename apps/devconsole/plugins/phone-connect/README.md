# Phone Connect (amberx-plugin@1, the new console)

What the new console tells the phone. A plugin on its own (it names no app): its own icon and window, 16 commands,
a settings page made by the framework, two tables on axHub.

The old console pushed to the phone through its own alert hub. The new console only made events of the same things.
This plugin turns them into notices and gets them to the paired phone, by the road Phone Connect's contract names
(`framework/spec/PHONE-CONNECT.md`): axHub's phone service.

| Part | Where | What it does |
| --- | --- | --- |
| In the console | `index.ts`, `screen.ts`, `shared.ts`, `plugin.json` | hears the events, keeps each as a notice (a row), shows what was sent and what was not, the switches, its page |
| On the VPS host | `deploy/devconsole-phone.mjs` | the carrier: every 15 seconds it takes what waits (`outbox`), sends each notice through axHub (`phone.notify`) and says what happened (`sent`). From `/etc/cron.d/devconsole-phone` (written by `deploy/install-devconsole.sh`; never for the sandbox) |

The console's container reaches nothing outside and holds no hub token, so it cannot send anything itself. The
carrier asks it inside its own container (the wall secret never leaves it) and holds the host's hub token.

## What is sent

Each kind is a setting of the plugin, on by default, and can be switched off by voice.

| Kind | When | From |
| --- | --- | --- |
| Approvals | a build is in the sandbox and waits for his answer before it merges (asked once a minute; told once per build, round and commit) | `sandbox.waiting` |
| Steps over their time cap | a step has run past its cap and asks whether to keep going (again a cap later) | `build-studio.step.overtime` |
| Stuck steps and builds | a step was stopped because it was stuck in a loop; a build the pipeline cannot move (its alert turned loud) | `build-studio.step.stuck`, `pipeline.alert` |
| Failures | a build failed, or was given up on | `build-studio.build.status` → failed, `pipeline.gave-up` |
| Landings | a build landed on main | `build-studio.build.status` → landed |
| Notes | a line Claude or another plugin asked to send | `phone-connect.tell` |

- **Once.** The same thing never makes a second notice (its key is its row). Clearing the list does not tell an
  approval again.
- **Never silent.** A notice that could not be sent goes back to waiting with the reason and is tried again (5 tries
  by default); after that it shows as **Not sent** with why, and can be sent again. Nothing is dropped without a word.
- **Never late.** A notice that could not be sent for six hours is given up on: old news does not buzz the phone.
- **Not from the sandbox.** A test copy tells the phone nothing, and says so on its page.
- **Each plugin can be missing.** It listens through the shell; with no Build Studio, Pipeline or Sandbox it hears
  nothing from them and carries on.

## Commands

| Say | Command | What it does |
| --- | --- | --- |
| "phone connect" | `phone-connect.open` | how it is, as data |
| "is my phone getting notices" | `phone-connect.status` | ready, sending, not getting through, not carrying, off |
| "what was sent to my phone" | `phone-connect.notices` | the notices, newest first (`{ state?, kind?, limit? }`) |
| "send a test notice to my phone" | `phone-connect.test` | one notice, to see it arrive |
| "tell my phone …" | `phone-connect.tell` | a note (`{ title, body?, url?, kind?, key? }`; a page of amberxai.com only) |
| "send the failed notices again" | `phone-connect.retry` | every one that was not sent, or one (`{ id }`) |
| "clear the phone notices" | `phone-connect.clear` | the sent and unsent ones; the ones waiting stay |
| "which notices go to my phone" | `phone-connect.kinds` | every kind, on or off |
| "send landing notices to my phone" / "stop sending landing notices to my phone" | `phone-connect.kind.on` / `.kind.off` | one kind |
| "switch the phone notices on" / "off" | `phone-connect.on` / `.off` | all of them; off drops what waits and says how many |
| "phone connect help" | `phone-connect.help` | what it is |
| (the carrier) | `phone-connect.outbox`, `phone-connect.sent` | what waits, and what happened to it |
| (the shell) | `phone-connect.screen` | its page (page@1) |

Through axHub (the service `devconsole`) all but the carrier's two and the page are tools: the reads run at once,
the rest are veto calls.

Settings (the page is made by the framework): send notices to my phone; each kind; tries before a notice is given up
on (5); notices kept in the list (100).

## Its tip

Version 1.0.1 ships one tip for when the desktop opens (desktop-tips@1, `tips` in `plugin.json`): "Not sure your
phone gets the console's notices? Send it a test one.", with **Send a test** (`phone-connect.test`). It is the
owner's, like the plugin, and shows only while Phone Connect is installed. The desktop's own tip commands
(`amberx.tips.*`: "show me the tips", "turn off the tips") are shell commands with phrases, so the phone's voice
reaches them like every other command; nothing else of Phone Connect changed.

Version 1.0.2 keeps up with the tips becoming a small widget on the desktop (Dec 27 2026): its tip is shown on that
card, one tip at a time, with **Send a test** as the card's Show me. By voice from the phone the card is turned and
put away with the shell's own commands: "next tip", "previous tip" (`amberx.tips.more`, `amberx.tips.previous`),
"close the tips", "show me the tips", "turn off the tips", and "move the tips widget to the bottom left". Nothing of
Phone Connect's own code changed.

Version 1.0.3 keeps up with the pipeline's advice (Dec 29 2026): a `pipeline.alert` marked for the phone (`phone:
true`) is sent once as a note, with the pipeline's own words, though it is not loud. Two things use it: a build of
three or more steps that never runs two side by side ("Could use more slots: …", with what ties its steps together),
and step slots that stayed empty for 10 minutes while a step that could start waited ("Step slots stay empty: …").
The Notes switch turns them off with the other notes. A loud alert is still told as stuck, a quiet one not at all.

## The carrier

```bash
node deploy/devconsole-phone.mjs pass      # one pass
node deploy/devconsole-phone.mjs loop      # four passes 15 seconds apart (the cron line, every minute)
node deploy/devconsole-phone.mjs status    # what the console says of its phone notices
tail -f /var/log/devconsole-phone.log
```

On the host, root only, never in the repo: `AXHUB_TOKEN` (and `AXHUB_URL`) in `/etc/devconsole/phone.env`, else the
pipeline's `/etc/devconsole/pipeline.env`. `AXF_PHONE_NOTIFY_TOOL` (default `phone.notify`) and
`AXF_PHONE_NOTIFY_ARGS` (JSON with `{kind}` `{title}` `{body}` `{url}` `{priority}` `{type}`) name another hub tool
when the phone is reached another way. With no token the notices wait, each says "no axHub token on the host", and
the page shows it.

## Tests

```bash
npx -y tsx apps/devconsole/plugins/phone-connect/phone-connect.test.ts    # the plugin, with the real Build Studio, Pipeline and Sandbox beside it (96 checks)
node deploy/devconsole-phone.test.mjs                                     # the carrier against that plugin and a stand-in hub (24 checks)
```

## Not done here, and why

- **The phone's app was not changed and has no new version.** It already shows a `notify` and opens its page; a notice
  of the new console opens `devconsole.amberxai.com` (or the sandbox) in the browser, which its url policy allows.
- **Approve and Deny are not on the notice.** The notice says a build waits and opens the sandbox; the answer is
  given there (or by his own voice in the console). Deciding from the phone's lock screen is the phone's approval
  card, which belongs to axHub's own approvals, not to the sandbox gate.
- **A notice can arrive twice, never zero times.** If the carrier is cut off after the hub took a notice and before it
  told the console, the console hands that notice out again two minutes later.
- **The road depends on axHub's `phone.notify`.** It could not be called from the build's session (axHub was not
  reachable from it), so the first real notice is the proof: "send a test notice to my phone".
