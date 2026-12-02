# settings-sources@1 — one true source for every console setting

Brett, Nov 21 2026: "One true source: get the redundant settings out." A setting is stored under **one key**, shown
under **one wording**, and every screen that shows it reads and saves that key. A screen never keeps its own copy.

## The registry

`framework/schemas/settings-sources.json`, plus the part a plugin ships as `settings-sources.json` in its own folder
(same shape; a plugin's file is named `plugin:<folder>/<file>`, so the framework never names a plugin by path).

| Field | Meaning |
|---|---|
| `sources[]` | A setting that once had a second copy. `store { file, key, module }` is the one stored key, `label` the one wording, `edit` / `read` how it is reached without the UI (REST, plugin commands over MCP and voice, CLI). |
| `sources[].aliases[]` | The old keys. **Read aliases**: a store that still carries one is read from it, nothing writes it again, and its `migration` moves the value over once. |
| `sources[].retiredWording[]` | Labels that may not come back on a screen. |
| `distinct[]` | Settings that look alike and are not the same thing, with the reason. |
| `sameName` | Key names the audit finds in more than one store: `oneStore` (the folders hold one store between them) or `differentSettings` (same name, different thing), each with its reason. |

## Rules

1. One stored key. A second place for the same value is an alias in the registry, read only.
2. Migration keeps the value saved last when two copies disagree and writes what it kept and dropped as a `settings-migrated`
   line in the owning module's journal (`build-limit.log.jsonl`, the pipeline's `log.jsonl`). It never raises an owner-only value (Builds at once).
3. One wording. Every screen, help entry and command description uses `label`.
4. A screen reads and saves through the owning module's API. No `localStorage`, `writeLocal` or settings-registry
   copy of a merged key.
5. A new setting that repeats the job of a listed one is added as its alias, never as its own key.

## The merged settings today

| Setting | Stored as | Read aliases |
|---|---|---|
| Builds at once | `<agent-slots dir>/build-limit.json` `maxBuilds` (`framework/cli/build-limit.mjs`) | agent-slots `settings.json` `maxAgents` |
| Sessions per account | claude-workers `workers.json` `limits.building`, per account `perAccount.<name>.building` (`deploy/claude-workers.mjs`) | pipeline `settings.json` `parallelPerAccount`, pipeline `accounts.json` `<name>.parallel`, Claude setting `builds.maxParallel` |
| Launch builds without asking | Claude setting `builds.launchWithoutAsking` | pipeline `settings.json` `autoQueue` |
| Max launch brief size (bytes) | Claude setting `builds.briefMaxBytes` | pipeline `settings.json` `briefMaxBytes` |

## The resolver: only the owner writes (Dec 1 2026)

`framework/core/settings-sources.mjs` and its Python twin `apps/console-web/server/settings_sources.py` answer the
same question the same way (both replay `framework/spec/fixtures/settings-sources.json`):

- `checkWrite(reg, { key, store })` / `check_write(reg, key, store)`: a write to a key from any store that is not its
  owner is refused (`not_owner`), and a retired read alias is never written again (`alias`). `guardWrite` /
  `guard_write` throw. A key no source names is not policed.
- `resolveKey` / `resolve_key`: the one key to read and write instead of an alias.
- `store` is the writer's module as the registry spells it (`framework/cli/build-limit.mjs`,
  `plugin:build-orchestrator/pipeline.mjs`).

Wired in today: the pipeline's `saveSettings` (JS) and the console-control server setter `set_server_setting`
(Python). A new settings writer calls the guard with its own module reference.

### Scoped keys

A store whose key names are common words (`enabled`, `maxAttempts`, `cleanup`) declares `store.scope`. Everyone
else, and every address, then says `<scope>.<key>` (`lander.enabled`), which is the name the resolver owns; the bare
name stays free for other stores' own settings. The lander's settings are registered this way (owner
`deploy/lander/settings.mjs`, scope `lander`), and so are their console-control addresses (`setting:lander.<key>`).

## The duplicates ratchet

`framework/spec/settings-sources-baseline.json` lists every setting key name defined in more than one store today:
35 on Dec 1 2026, none since Dec 2 2026. `node framework/spec/check-settings-sources.mjs` fails on a key that is not
listed, on a listed key that gains a store, and on a count above the baseline. `--write-baseline` lowers it after a
duplicate got its one owner; it refuses to raise it. With the baseline at zero, any key name written out in two stores
fails CI.

## Scopes: a store is a namespace (Dec 2 2026)

Many stores name their settings with common words: seven different stores have their own `enabled`. Those are not one
setting kept twice, they are seven settings. A store that uses such words declares a **scope** in the registry
(`scopes[]` in `framework/schemas/settings-sources.json`, or in a plugin's own `settings-sources.json` for a plugin's
store):

```json
{ "scope": "reaper", "module": "framework/cli/reaper.mjs", "decl": "DEFAULTS", "label": "Reaper", "why": "…" }
```

- Outside its own file every key of that store is `<scope>.<key>` (`reaper.enabled`). That is the name the audit
  counts and the name the resolver owns: `checkWrite` refuses a write to `reaper.enabled` from any other store, in the
  JS resolver and the Python twin alike (`ownerOf`, `scopeOf` / `owner_of`, `scope_of`; the shared fixture replays both).
- `module` is the owner, the only writer. `declaredIn` names the file that holds the defaults table when it is not the
  writer (the lander: written by `deploy/lander/settings.mjs`, declared in `deploy/lander/lander-core.mjs`). `decl`
  names the table when the file has more than one.
- A scope is one module's. The check fails a scope declared twice, a table with two scopes, a scope that names no
  real defaults table, and a plugin part that scopes a module outside its own plugin.
- A scope does not hide a real duplicate: a second module that writes the same table out again is unscoped, shares the
  bare names with nothing else only if it is alone, and fails as before.

## Every duplicate found, and what was done (Dec 2 2026)

The audit found 35 key names in more than one store. Twenty-three were one store written out twice; each now has one
list and the other side reads it. Twelve were different settings that share a word; each store got its scope.

One store written out twice, now one list:

| Keys | Was in | The one owner now | How the other reads it |
|---|---|---|---|
| `maxHeavy` `minFreeGb` `closeFinishedAfterSec` `pollSec` `priorityRules` `guardWarnTrips` `swapWarnMb` `swapWarnMin` | `framework/cli/agent-slots.mjs` and the agent-slots plugin server | `framework/cli/agent-slots.mjs` `DEFAULTS` | the plugin server asks the engine (`agent-slots.mjs keys`) |
| `rules` (and the CI skip `enabled`) | `framework/core/gate-rules.mjs` and `deploy/lander/ci-skip.mjs` | gate-rules@1 `CI_SKIP_DEFAULTS` | the lander makes its starting rules from that table |
| `apiOverflow` | the orchestrator's pipeline settings and the planner in `framework/core/build-pipeline.mjs` | the orchestrator's pipeline settings | the planner takes it from its caller |
| `preloadCount` `pins` `bannersFirst` `order` `idle` `cache` `modes` | `apps/console-web/src/lazyEngine.ts` and the plugin-manager server | `apps/console-web/src/lazy-defaults.json` | the shell imports it, the server reads the same file |
| `staleMin` `maxRetries` (and the recovery watchdog's `enabled`, `graceMin`) | `framework/core/build-watchdog.mjs` and the orchestrator's `watchdog/sessions.mjs` | build-watchdog@1 `DEFAULTS` | the plugin's key list is made from that table and its own extras |
| `diskPct` `graceSec` `loadFactor` `serverWatch` (and the VPS watchdog's `enabled`, `dryRun`, `intervalMin`, `notify`, `cleanup`) | `deploy/expected-state/watchdog-core.mjs` and the Expected state screen | `deploy/expected-state/watchdog-core.mjs` `DEFAULT_SETTINGS` | the screen keeps titles only; its keys come from that table of titles and a test holds each to the owner |

A setting kept by two parts of the product, now one owner:

| Setting | Was | The one owner now |
|---|---|---|
| Account on / off | the orchestrator's own switch (`use` on its account record, Toggle use, `POST /pipeline/account {use}`, `pipeline.mjs account --use`) beside Claude accounts | Claude accounts (claude-workers: a stopped worker, an API account's `enabled`). The orchestrator's button, API field and CLI flag are gone; an old `use: false` moves to the owner (source `accounts.onOff`) |

Different settings that shared a word, now each under its store's scope:

| Word | Stores (scope) |
|---|---|
| `enabled` | `lander`, `expected-state`, `watchdog-l2`, `reaper`, `build-watchdog`, `auto-lander-policy`, `ci-skip`, `approvals.alarm`, `voice-notes` |
| `maxAttempts` | `lander`, `watchdog-l2`, `auto-lander-policy`, `retry-ladder` |
| `cleanup` | `lander`, `expected-state` |
| `dryRun`, `notify` | `expected-state`, `reaper` |
| `graceMin` | `watchdog-l2`, `build-watchdog` |
| `intervalMin` | `expected-state`, `recovery-watchdog`, `chat-viewer` |
| `on` | `approvals.overlay`, `wake-listener` |
| `sound` | `approvals.notice`, `activity.complete` |
| `project` | `hubsync`, `output-recorder` |
| `tools` | `headless-context`, `ai-assistant.chat` |
| `user` | `host-services`, `console-terminal` |

Not found: a model default kept in two stores (the audit finds none; the model a step runs on is decided by model
triage alone).

Still two things on purpose: the lander's own settings (scope `lander`) and auto-lander-policy@1, the settings of the
gate rule `auto-lander` in the gate rule set. The lander that lands builds reads only the first. The second is the
older contract's rule settings and is not read by it; retiring that rule's settings is its own change.

## Tools

- `node framework/cli/settings-audit.mjs [--json|--md]`: the inventory (every registered setting and module store,
  the screens that name each key, key names in more than one store, labels that repeat).
- `node framework/cli/check-settings-sources.mjs` (CI): fails when an alias is registered or stored again, two
  registered settings share a wording, a key name sits in two stores unexplained, a screen stores its own copy or
  shows a retired wording. It also probes the engines in a scratch store.
- `node framework/spec/check-settings-sources.mjs` (CI): proves the check fails on each of those, replays the resolver
  fixture and runs the duplicates ratchet.
- `python apps/console-web/server/test_settings_sources.py` (CI): the Python resolver on the same fixture.

Android: nothing to port. The stores and screens are the Dev Console's and the VPS's (web, Node, Python); no
cross-port contract changed.
