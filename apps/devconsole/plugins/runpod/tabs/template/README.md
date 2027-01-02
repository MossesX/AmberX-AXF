# {{PLUGIN_NAME}}

A tab of the RunPod app (`runpod-tab@1`), made by `create-tab-plugin.mjs`. It is an AmberX plugin like any other
(`amberx-plugin@1`, `framework/core/AMBERX-PLUGIN-CONTRACT.md`). Once this folder is in `apps/devconsole/plugins`
it shows under **Add tab** in RunPod. Nothing in the RunPod app changes.

| File | What it is |
| --- | --- |
| `plugin.json` | everything it adds: its commands, its settings, its title bar |
| `index.ts` | what each command runs: what a tab of it needs, the page of a tab, start and stop of its pod |

## What a tab of it needs

`manifest()` in `index.ts` is the tab manifest. Change the pod there.

| Field | What it says |
| --- | --- |
| `pods` | its pods: one, several, or none (`[]`) |
| `compute` | `gpu` or `cpu` |
| `gpus`, `gpuMemoryGb` | GPU pods: how many GPUs, and the least graphics memory of each, in GB |
| `cores` | the least CPU cores |
| `memoryGb`, `diskGb` | memory and disk, in GB |
| `template` | the RunPod template it starts from |
| `ports` | the ports it opens: `{ port, kind: http or tcp, label }` |
| `idleMinutes` | minutes a pod may sit idle before it stops (here: its setting *Minutes idle before its pod stops*) |

RunPod checks the manifest before it lists the plugin. A bad one is refused and RunPod says why in plain words.

## Its pods

- **It never talks to RunPod and holds no RunPod key.** The app starts and stops its pods, knows their price, time
  and logs, stops a pod that sits idle, and asks for the yes before a pod starts.
- **It sees its own pods only.** When a tab of it opens, the app gives it a key (`tab.open`). `pods()` in
  `index.ts` asks the app with that key: `start`, `stop`, `price`, `time`, `used` (and `logs`, `list` the same
  way). A pod of another plugin answers as one that does not exist.
- **Say when a pod is used.** `used` starts its idle time again. A pod nobody uses is stopped.
- Changing tabs never stops a pod and never resets a tab: keep what a tab shows in the pod or in a table of this
  plugin, by the tab's id.

## Its page

`tab.screen` answers the page of one tab as data (page@1). Every press on it is one of this plugin's commands, so
it works by a tap, by voice, by REST and by MCP. Give every block an id that never changes and a name, so edit mode
can pick it. It draws no frame and no settings screen: the framework does both.

## What it never does

- Import anything from outside its folder, or another plugin's code.
- Store anything by itself: its data is its settings and its tables, on axHub.
- Name another plugin as something it needs. With RunPod missing, `open` says so and nothing breaks.

## Check it

```bash
npx -y tsx apps/devconsole/plugins/runpod/tabs/registry.test.ts
```
