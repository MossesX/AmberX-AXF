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

`framework/spec/settings-sources-baseline.json` lists every setting key name defined in more than one store today
(35 on Dec 1 2026). `node framework/spec/check-settings-sources.mjs` fails on a key that is not listed, on a listed
key that gains a store, and on a count above the baseline. `--write-baseline` lowers it after a duplicate got its
one owner; it refuses to raise it.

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
