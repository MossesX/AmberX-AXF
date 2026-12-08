# Ghost rows: B-3522 cleared, the others listed

Build `archive-build-detail-reach-rows-tagged`, step s7. Dec 8 2026. Tool: `deploy/expected-state/clear-ghost-build.mjs`.

**Read "What went wrong" first.** The first run of the archive leaked into the live pipeline for about 8 minutes. It is
repaired as far as this step could repair it; three leftovers need a decision.

## 1. B-3522 is archived

| | Before | After |
|---|---|---|
| Build | `fix-forward-4ed51f192-1` (B-3522) "Fix forward: main is red" | same |
| Status | `building` since 2026-12-04 10:56:49 UTC | `archived` (archivedFrom `building`) at 2026-12-08 12:01:56 UTC |
| PR | 1094 (open, branch `lander/fix-forward-4ed51f192-1`) | untouched |
| Row | `builds/items/default/b-fix-forward-4ed51f192-1.json` | same row, build rev 2 → 3 |
| Summary row (what `pipeline_status` reads) | `building` | `archived` |

- Written through the builds store (`setFlowStatus` → `withStore`): journal `builds/journal/2026-12`, seq 20555, store
  rev 36252 of the `default` profile, action `clear-ghost:archive`, by `archive-build-detail-reach-rows-tagged--s7`.
- Journal note and the note on the build: "Archived as a ghost (building since 2026-12-04T10:56:49.768Z): shown as
  building since Dec 4 2026 10:56 UTC, PR 1094, tagged 'all', so unreachable by detail and archive; no live session".
- Live check before the write: no tmux session and no `claude -p` process for it.
- Expected state: nothing to finish. The document keeps no list of builds ("read from the builds store"), and
  `expected-state.mjs check build fix-forward-4ed51f192-1` already answered "no build has this ID". No `finish` was run.

### Where the row really was (differs from the brief)

The brief says the row is unreachable because it is tagged `all`. What the table shows:

- The row lives in the build store profile **`default`**, which stopped being the active profile on Dec 4 at 10:59:50
  UTC, three minutes after the row went to `building`. The active profile is `fresh-dec-4`.
- Build detail, archive and the Active tab read the active profile's rows only, so they cannot see any row of `default`.
- `pipeline_status` reads the summary store (`builds/store.json` rows), which still holds every build of `default` next
  to the builds of `fresh-dec-4`. That is why it showed B-3522.
- `profiles: ['all']` is on the build record, but it is on **every** build in both profiles (it is the older profile
  list's base id), so the tag alone does not single these rows out. The step 1 lookup needs to reach the other store
  profile, not only match the tag.

## 2. Other rows that are building, split or pending with no live session and no reachable detail

Nothing below was changed. Read at 2026-12-08 12:20 UTC with `clear-ghost-build.mjs list`.

- 1,318 build rows in the table; 90 are building / split / pending and not deleted.
- 9 of those are in the active profile (detail opens them); 1 has a live session (this build).
- **81 are ghosts by the step's test**: 79 `pending`, 2 `split`, 0 `building`. All are in the `default` profile.
- "No live session" = no tmux session `axf-<build>--…` and no `claude -p` process naming the build.
  "No reachable detail" = the row is not in the active profile, so `deploy/pipeline-status/status.mjs build <id>` answers
  not found.
- Four more rows show `building` in the raw store (B-3384, B-3386, B-3387, B-3388) but are marked deleted; the summary
  hides them, so they are not listed.
- `watchdog-fix-dispatcher-pipeline2-mjs-3` (B-3521) was a third `split` ghost before the incident below. It is now
  `sending`, so it is not in the table; see "Left over".

| Number | Build | Title | Status | Since (UTC) | PR | Store profile | Tag |
|---|---|---|---|---|---|---|---|
| B-3491 | watchdog-fix-unknown-started-axf-10 | Watchdog fix: unknown started axf-switchtest-two-4088966, which belong | pending | 2026-12-02 11:52 | - | default | all |
| B-3490 | watchdog-fix-unknown-started-axf-9 | Watchdog fix: unknown started axf-switchtest-one-4088966, which belong | pending | 2026-12-02 11:50 | - | default | all |
| B-3488 | watchdog-fix-unknown-started-axf-8 | Watchdog fix: unknown started axf-switchtest-one-3520428, which belong | pending | 2026-12-02 10:06 | - | default | all |
| B-3485 | watchdog-fix-unknown-started-axf-7 | Watchdog fix: unknown started axf-switchtest-one-2621989, which belong | pending | 2026-12-02 07:27 | - | default | all |
| B-3483 | axhub-pass-pick-length-in-hours-1-to-24 | axHub pass: pick length in hours, 1 to 24 | pending | 2026-12-02 05:59 | - | default | all |
| B-3465 | share-search-library-grid-toolbar-word | Share Search library: grid toolbar or word that opens a sort & filter  | pending | 2026-12-01 11:27 | - | default | all |
| B-3360 | fast-stale-check-page-load-build-store | Fast stale check on page load: build store only, no GitHub calls | pending | 2026-12-01 11:26 | - | default | all |
| B-3122 | grids-get-their-own-full-token-set | Grids get their own full token set (colours, hover, selected, lines) | pending | 2026-12-01 11:26 | - | default | all |
| B-3074 | axhub-raise-per-project-memory-file-cap-from-500-to-750 | axHub: raise per-project memory file cap from 500 to 750 | pending | 2026-12-01 11:26 | - | default | all |
| B-3054 | every-skin-ships-a-light-and-a-dark-colour-theme-studio-pro-executive-field | Every skin ships a light and a dark colour theme (Studio Pro, Executiv | pending | 2026-12-01 11:26 | - | default | all |
| B-3389 | fable-check-can-plugins-marked-removal | Fable check: can the plugins marked for removal be uninstalled (report | pending | 2026-12-01 11:26 | - | default | all |
| B-3209 | plan-studio-collapse-all-expand-all | Plan Studio: Collapse all / Expand all | pending | 2026-12-01 11:26 | #934 | default | all |
| B-3213 | toolbar-widgets-in-any-banner-style | Toolbar widgets in any banner style | pending | 2026-12-01 11:26 | #935 | default | all |
| B-3398 | one-store-plans-builds-one-table-build-2 | One store: plans and builds in one table, build store profiles, fresh  | pending | 2026-12-01 11:25 | - | default | all |
| B-3396 | project-manager-plugin-lean-fable-create | Project manager plugin (lean, Fable): create, switch, rename, archive  | pending | 2026-12-01 11:25 | - | default | all |
| B-3395 | project-manager-plugin-lean-create | Project manager plugin (lean): create, switch, rename, archive project | pending | 2026-12-01 11:25 | - | default | all |
| B-3202 | toolbars-moved-to-side-become-vertical | Toolbars moved to the side become a vertical column next to the conten | pending | 2026-12-01 11:25 | - | default | all |
| B-3200 | pending-banner-list-every-pending-build | Pending banner: list every pending build, send to Queue from the banne | pending | 2026-12-01 11:25 | - | default | all |
| B-3443 | fix-passing-account-health-check-clears | Fix: a passing account health check clears a stale 'out until' mark | pending | 2026-11-30 03:37 | - | default | all |
| B-3439 | pipeline-autofixer-keeps-brett-updated | Pipeline Autofixer keeps Brett updated on his phone | pending | 2026-11-30 00:26 | - | default | all |
| B-3437 | ui-api-parity-newer-plugins | UI = API parity: plugins added since the Nov 8 audit | pending | 2026-11-29 23:56 | - | default | all |
| B-3309 | server-safe-mode-one-emergency-button | Server safe mode: one emergency button that instantly sheds load on th | pending | 2026-11-29 22:49 | - | default | all |
| B-3295 | server-gate-reject-any-build-without | Server gate: reject any build without an orchestrator build ID | pending | 2026-11-29 22:49 | - | default | all |
| B-3307 | queue-stall-detector-vps-spots-queued | Queue stall detector: VPS spots queued builds that aren't running and  | pending | 2026-11-29 22:48 | - | default | all |
| B-3298 | out-credits-account-failover-flag-dead | Out-of-credits account failover: flag the dead account and move every  | pending | 2026-11-29 22:48 | - | default | all |
| B-3301 | orchestrator-master-pause-switch-stop | Orchestrator master pause switch: stop sending builds to the VPS | pending | 2026-11-29 22:48 | - | default | all |
| B-3308 | load-spike-alarm-vps-detects-cpu-load | Load spike alarm: VPS detects CPU/load spikes, rings the phone, flashi | pending | 2026-11-29 22:47 | - | default | all |
| B-3291 | land-watchdogs-pr-832-fix-two-red-ci | Land watchdogs PR #832: fix its two red CI checks | pending | 2026-11-29 22:47 | - | default | all |
| B-3302 | host-phone-connect-apk-axhub-browser | Host the Phone Connect APK on axHub for browser download | pending | 2026-11-29 22:47 | - | default | all |
| B-3304 | deep-links-to-plugin-s-settings-don-t | Deep links to a plugin's settings don't open it (console_open just rel | pending | 2026-11-29 22:46 | - | default | all |
| B-3303 | console-app-text-way-too-big-system-font | Console app: text way too big (system font scale, Samsung DeX) | pending | 2026-11-29 22:46 | - | default | all |
| B-3289 | one-landing-line-pull-main-merge-one | One landing line: pull in main and merge one build at a time | pending | 2026-11-29 22:46 | - | default | all |
| B-3287 | watchdog-plugin-owns-every-vps | Watchdog plugin owns every VPS automation and its rules | pending | 2026-11-29 22:45 | - | default | all |
| B-3286 | vps-frees-stale-build-slots-every-2 | VPS frees stale build slots every minute | pending | 2026-11-29 22:45 | - | default | all |
| B-3285 | vps-frees-stale-build-slots-every-minute | VPS frees stale build slots every minute | pending | 2026-11-29 22:44 | - | default | all |
| B-3284 | axhub-routes-for-console-hub | axHub repo: JSON routes for connectors, handoff and auth admin; redire | pending | 2026-11-29 22:44 | - | default | all |
| B-3283 | fix-ci-red-main-watchdog-test-vs-done | Fix CI red on main: watchdog test vs done-means-merged guard, alerts e | pending | 2026-11-29 22:44 | #830 | default | all |
| B-3282 | active-tab-stop-button-grid-alignment | Active tab Stop button and grid alignment fix | pending | 2026-11-29 22:43 | - | default | all |
| B-3281 | active-tab-add-stop-button-per-running | Active tab: add Stop button per running build and fix grid alignment | pending | 2026-11-29 22:43 | - | default | all |
| B-3279 | api-fully-drives-every-field-type-forms | Voice drives the whole app: your mouth is the mouse (Fable sweep) | pending | 2026-11-29 22:42 | - | default | all |
| B-3278 | vps-sets-every-build-status-manifest | VPS sets every build status in the manifest; orchestrator files tabs f | pending | 2026-11-29 22:42 | - | default | all |
| B-3274 | dispatcher-split-builds-evenly-across | Dispatcher: split builds evenly across Claude accounts | pending | 2026-11-29 22:41 | - | default | all |
| B-3273 | settings-fix-part-2-blank-toolbars | Settings fix part 2: blank toolbars, locked settings layout | pending | 2026-11-29 22:41 | #826 | default | all |
| B-3269 | flagship-professional-skin-covering | Flagship professional skin covering everything (Fable Ultra Code) | pending | 2026-11-29 22:40 | #829 | default | all |
| B-3268 | land-pr-730-reset-all-button-far-right | Land PR #730 Reset all button (far right) | pending | 2026-11-29 22:40 | #803 | default | all |
| B-3267 | fix-banner-settings-interface-tab | Fix: banner settings Interface tab changes the banner, not the setting | pending | 2026-11-29 22:39 | #823 | default | all |
| B-3265 | toolbars-5-5-claude-accounts-glossary | Toolbars 5/5: Claude accounts, Glossary, leftovers + hide the rest | pending | 2026-11-29 22:39 | - | default | all |
| B-3264 | toolbars-2-5-plan-studio-ui-review-2 | Toolbars 2/5: Plan Studio, UI Review, Plugin Manager | pending | 2026-11-29 22:39 | - | default | all |
| B-3263 | toolbars-4-5-chat-viewer-codebase | Toolbars 4/5: Chat viewer, Codebase changes, Agent swarm/Breakroom | pending | 2026-11-29 22:38 | - | default | all |
| B-3262 | toolbars-3-5-settings-appearance-systems | Toolbars 3/5: Settings + Appearance, Systems check, Notifications | pending | 2026-11-29 22:37 | - | default | all |
| B-3261 | toolbars-2-5-plan-studio-ui-review | Toolbars 2/5: Plan Studio, UI Review, Plugin Manager | pending | 2026-11-29 22:37 | - | default | all |
| B-3257 | right-click-running-build-pop-open | Right-click a running build: pop open the terminal focused on its head | pending | 2026-11-29 22:36 | - | default | all |
| B-3256 | right-click-running-build-open-headless | Right-click a running build: open its headless session in a terminal t | pending | 2026-11-29 22:36 | - | default | all |
| B-3254 | live-build-status-real-time-grids-15 | Live build status: real-time grids, 15-second VPS liveness check, anim | pending | 2026-11-29 22:35 | #815 | default | all |
| B-3253 | rebuild-every-context-menu-toolbar-nav | Rebuild every context menu, toolbar, nav menu and app menu: compact co | pending | 2026-11-29 22:35 | - | default | all |
| B-3252 | notify-phone-when-queue-starts-building | Notify the phone when the Queue starts building | pending | 2026-11-29 22:34 | - | default | all |
| B-3250 | separate-settings-per-plugin-reset | Separate settings per plugin + reset confirm dialog | pending | 2026-11-29 22:34 | #814 | default | all |
| B-3249 | pending-optimizer-ai-finds-pending | Pending optimizer: AI finds pending builds that should be one and comb | pending | 2026-11-29 22:33 | - | default | all |
| B-3247 | grid-filter-plugin-one-filter-search | Grid Filter plugin: one filter/search/sort dialog that ties to any gri | pending | 2026-11-29 22:33 | - | default | all |
| B-3246 | merge-queue-view-every-build-s-fully | Merge queue view: every build that's fully built and ready to merge bu | pending | 2026-11-29 22:32 | - | default | all |
| B-3245 | nothing-saved-browser-all-console | Nothing saved in the browser: all console settings and asset overrides | pending | 2026-11-29 22:31 | - | default | all |
| B-3244 | rebuild-fresh-main-collapsible-sections | Rebuild fresh on main: collapsible sections in every settings screen ( | pending | 2026-11-29 22:31 | - | default | all |
| B-3243 | change-asset-only-assets-built-screen | Change asset: only assets built for this screen/plugin can be swapped  | pending | 2026-11-29 22:30 | - | default | all |
| B-3242 | grids-layout-control-voice-controlled | Grids & layout control: voice-controlled grids, full column set, Conta | pending | 2026-11-29 22:30 | - | default | all |
| B-3235 | live-hot-refresh-every-grid-list-re | Live hot refresh: every grid and list re-renders instantly when its da | pending | 2026-11-29 22:29 | - | default | all |
| B-3234 | auto-lander-drag-rows-to-set-merge-order | Auto-lander: drag rows to set merge order, lander follows it | pending | 2026-11-29 22:29 | - | default | all |
| B-3233 | edit-ui-mode-inline-edit-anything-active | Edit UI mode: inline-edit anything, active only while Ctrl is held | pending | 2026-11-29 22:29 | - | default | all |
| B-3231 | settings-opened-banners-nav-menu | Settings opened from banners, nav menu and toolbars must open in the f | pending | 2026-11-29 22:29 | - | default | all |
| B-3228 | builds-keep-their-slot-across-phases | Builds keep their slot across phases | pending | 2026-11-29 22:28 | - | default | all |
| B-3227 | shrink-git-history-drop-old-builds | Shrink git history: drop the old builds journal parts | pending | 2026-11-29 22:28 | - | default | all |
| B-3225 | gate-auto-lander-tab-and-controls | Gate auto-lander tab and controls | pending | 2026-11-29 22:27 | - | default | all |
| B-3219 | icon-packs-with-drag-drop-pack-designer | Icon packs with drag-drop pack designer | pending | 2026-11-29 22:27 | - | default | all |
| B-3154 | picker-dialog-plugin-replaces-all | Picker dialog plugin replaces all dropdowns | pending | 2026-11-29 22:27 | #676 | default | all |
| B-3123 | grid-token-set-colours-hover-selected | Grid token set: colours, hover, selected, lines | pending | 2026-11-29 22:26 | - | default | all |
| B-3118 | skin-animations-animated-colour-swatches | Skin animations: animated colour swatches, skin-switch sweep, swatch p | pending | 2026-11-29 22:26 | - | default | all |
| B-3107 | land-project-create-mcp-resolve-clash | Land project-create-mcp: resolve clash in status.json and PORTING.md | pending | 2026-11-29 22:26 | - | default | all |
| B-2753 | blueprint-notes-tasks | Blueprints switch notes, tasks and to-dos too (+ permanent Global grou | pending | 2026-11-29 22:25 | - | default | all |
| B-2749 | plan-blueprints | Plan Studio: Blueprints | pending | 2026-11-29 22:25 | - | default | all |
| B-2998 | one-to-do-list-amberx-and-console-read-the-same-source | One to-do list: AmberX and console read the same source | pending | 2026-11-12 18:20 | - | default | all |
| B-3519 | fix-x-gallery-mockup-publish-workflow | Fix: X Gallery mockup publish workflow is red on main (tsc errors in s | split | 2026-12-04 10:25 | - | default | all |
| B-3515 | watchdog-fix-dispatcher-pipeline2-mjs-2 | Watchdog fix: dispatcher:pipeline2.mjs advance started x-gallery-perso | split | 2026-12-04 01:17 | - | default | all |

## What went wrong

**The first archive run made the live pipeline treat the dormant `default` profile as live for about 8 minutes
(12:01:48 to about 12:10 UTC).** Cause: the tool set `AXF_BUILD_STORE_PROFILE=default` in its own process and wrote
with everything else on. I did not check what a store write starts before running it against a non-active profile.

What it did:

1. **Exports.** `pending.json` and `build-queue.json` are one set of files for every store profile. The write regenerated
   them from `default`; every writer of the active profile then took them in as "newer builds" (`absorbForeign`).
   - `fresh-dec-4` went from 47 builds to 1,129: 1,081 stray copies of `default` builds (758 landed, 317 pending,
     5 failed, 1 blocked).
   - `default` gained 44 stray copies of `fresh-dec-4` builds.
   - The summary store's rows for those 1,081 ids were overwritten with the copies (for example 234 archived builds
     showed as pending).
   - The active pipeline started working on the copies: 48 journalled writes on 38 of them before they were removed
     (32 `pipeline:alias` renames, 10 watchdog heals, 5 orchestrator notes, 1 lander write; last at 12:10:15).
2. **Hooks.** The build hook's detached children inherited the override, so `pipeline2.mjs advance --by hook` ran
   against `default`. It found "no other build is active" and started `watchdog-fix-dispatcher-pipeline2-mjs-3`
   (B-3521): `split` → `sending`, draft **PR 1152** opened at 12:03:11, worktree
   `/root/axf-builds/watchdog-fix-dispatcher-pipeline2-mjs-3--s1` cut, launcher started. No Claude session started.

What I did about it:

| Step | Result |
|---|---|
| Stopped the 9 processes carrying the override (5 `advance`, the launcher and its children) | none left; no session was started |
| Deleted the 1,081 stray rows from `fresh-dec-4` | back to 48 builds: the 47 from before plus 1 real new one |
| Deleted the 44 stray rows from `default` | back to 1,270 builds |
| Regenerated the exports from the active profile | clean; no stray came back in two later checks |
| Restored the 1,081 summary rows from the real `default` rows | 0 still differ; total back to 1,318 |
| Rewrote the tool so an off-profile write runs sealed off | see "The tool" |

- Strays were identified by four tests together: not named in the active profile's journal before 12:01:48, older record
  shape (no `pipeline-2` flow, no status log), a row of their own, written after 12:01:40. The counts match the
  pre-incident counts exactly (47 and 1,270).
- Every deleted row and every overwritten summary row is backed up whole in
  `/projects/amberx-axf/_data/incidents/2026-12-08-profile-leak/` (four files). The deletes were direct row deletes with
  the etag read, not store writes: the journal never recorded the strays arriving, so it has nothing to undo.

### Left over: needs a decision

1. **B-3521 `watchdog-fix-dispatcher-pipeline2-mjs-3`** (`default` profile) is stuck at `sending`, step s1
   `building`, with nothing running. It was `split` (since Dec 4) before the leak. I asked the store to put it back
   (`builds-store.mjs restore … 36231`, sealed off); the store refused: "a started build is never sent back to Pending:
   it is held where it is until Brett releases it or it is archived" and left a note saying so on the build (store rev
   36269). I did not work around that guard and did not archive it. **`pipeline_status` now shows B-3521 as active**,
   the same kind of ghost as B-3522. To clear it: `node deploy/expected-state/clear-ghost-build.mjs archive
   watchdog-fix-dispatcher-pipeline2-mjs-3 --note "started by the Dec 8 profile leak; nothing runs"`, or release it if
   it should run.
2. **PR 1152** (draft, branch `lander/watchdog-fix-dispatcher-pipeline2-mjs-3`) and the worktree
   `/root/axf-builds/watchdog-fix-dispatcher-pipeline2-mjs-3--s1` exist only because of the leak. I left both: close the
   PR, delete the branch and remove the worktree if the build should stay parked.
3. **Not undone**:
   - Build hook events for the stray adds went to the hook listeners (a Shipped features ledger sync was running
     from about 12:02). I did not check what the listeners recorded.
   - The `buildSeq` counters of both profiles advanced, so build numbers have a gap.
   - Journal lines 20554 to 20590 of 2026-12 hold the leaked run's writes on B-3521.
   - 75 summary rows of `default` differed from their real rows before the incident (only `order`, `rev`,
     `journalHash`); untouched.

### For the other steps of this build

- `AXF_BUILD_STORE_PROFILE` is documented as a read override. Any **write** under it does the above unless exports,
  hooks, the live publish and the projection are off. Steps 1 and 3 (the lookup across profiles, the migration of rows
  to the active profile) should not reach another profile this way.
- The export files shared by every store profile are the channel that copied one profile into the other. Worth a guard
  in `absorbForeign` (take in nothing when the file was written from another store profile).

## The tool

`node deploy/expected-state/clear-ghost-build.mjs archive <build-id> --note "why" [--by who] [--dry] [--json]`
`node deploy/expected-state/clear-ghost-build.mjs list [--status building,split,pending] [--json]`

- Finds the row by id or number across the whole table, every profile.
- Refuses when the build has a live session or process, when the id matches more than one row, when the expected state
  names the build, or without a note. `--dry` writes nothing.
- When the row is not in the active profile, the store write now runs in a child process with exports, build hooks, the
  live publish and the projection off, and the one summary row is patched on its own.
- Checked: `--dry`, `list`, the already-archived answer, and the sealed write child against a scratch store. The sealed
  path has **not** been run against the live table; the one live archive was the unsealed first run.
