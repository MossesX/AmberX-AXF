# Builds

A tab of the RunPod app (`runpod-tab@1`), made with `create-tab-plugin.mjs`. It is an AmberX plugin like any other
(`amberx-plugin@1`, `framework/core/AMBERX-PLUGIN-CONTRACT.md`) and shows under **Add tab** in RunPod. Nothing in the
RunPod app changed to add it.

Brett, Dec 31 2026: "Builds are really controlled from the console. The plugin, all it needs to do is monitor the
slots." So it **only watches**.

| File | What it is |
| --- | --- |
| `plugin.json` | its commands, its one setting, its title bar |
| `index.ts` | what each command runs: the tab manifest (no pod), the page, the taps |
| `screen.ts` | what it reads of Build Studio and the page it draws from that (pure) |
| `screen.test.ts` | the test, with made-up answers |

## What it shows, live

- **The switch:** which side the console's switch is on (VPS slots or RunPod slots), and whether new steps wait and why.
- **Build slots:** each slot is free (and says where the next step goes), or shows the step in it, the build it is
  from, how long it has run, and whether it runs on RunPod or the VPS (with the build pod's name on RunPod).
- **Build pods:** how many are running, how busy (slots in use of the slots they hold), the price an hour now, and what
  build pods cost today (UTC). With none running it says so in words.
- **A note** when the pipeline is paused, or when more steps run than there are slots.

The page reads everything again by itself every *Seconds between looks* (its setting, 10 by default). On a phone the
slots are two columns (the slot with its step, and where it runs); everything else is in the lines under them, so the
words wrap and nothing scrolls sideways. It has no look of its own: tones and the framework's blocks only, so it
wears every skin, light and dark.

## Where it reads from

Build Studio's **read** commands only, through the shell:

| Command | What it gives |
| --- | --- |
| `build-studio.pipeline.slots` | every step slot: free, or the build and step in it and since when |
| `build-studio.pipeline.running` | the running steps with the place written on each when it started (RunPod or VPS); a step with no place ran on the VPS, so it works before any build runs on RunPod |
| `build-studio.slots.which` | the switch, what build pods cost an hour now and what they cost today |

The number of build pods is the pods the running steps name, or as many as their price an hour says, whichever is
more (Build Studio does not list its build pods by command yet).

## What a tap does

- A busy slot: opens its build in Build Studio (`build-studio.plan`, then Build Studio's window).
- The switch's state: opens the switch in Build Studio, Settings, Pipeline (`build-studio.brake`).

Both only show something. There is no press that starts, stops or queues a build, and none that changes the switch:
that is done in the console. The test holds it to that: every press on every page, and every command it sends, is
checked against Build Studio's own `plugin.json` (read commands only).

## By voice

"what is in the build slots", "open the build in slot 2", "open the slots switch", "new builds tab".

## Check it

```bash
npx -y tsx apps/devconsole/plugins/runpod-builds/screen.test.ts
```
