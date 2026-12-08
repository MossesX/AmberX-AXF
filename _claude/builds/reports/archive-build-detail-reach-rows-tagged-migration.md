# Migration of rows tagged 'all': archive-build-detail-reach-rows-tagged, step s6

Dec 8 2026. Tool: `framework/cli/migrate-all-profile-rows.mjs`. Test: `framework/spec/check-migrate-all-profile-rows.mjs` (9 checks, fixture store in a temp folder).

## Result

- Dry run and `--apply` both ran against the live store. **`--apply` retagged 0 rows and wrote nothing**: the tool's guard held all 12 candidates. No row, note or journal line was added; no row or table was deleted or moved.
- 96 open rows carry the tag `all` (status not landed, complete or archived; deleted rows left out): 12 in the active build store profile `fresh-dec-4`, 84 in `default`.
- The ghost B-3522 `fix-forward-4ed51f192-1` is one of the 84 in `default` (still `building`, tag `all`). It is left for the step that archives it.

## Why nothing was retagged (needs a decision before the migration is applied)

The plan assumed `all` is a stray tag that only Plan Studio 2.0 rows get. The live store says otherwise:

1. **`all` is the base tag of nearly every build.** The tag is the `profiles` field of the builds@1 record (build-profiles@1; `MERGED_PROFILE = 'all'` in `framework/plan/builds-store-core.mjs`). 1,310 of the 1,316 rows in the builds table carry it, including this build itself (B-0046, `building`, sessions running).
2. **There are two "active profiles".** The active build store profile (build-store-profiles@1, where rows are kept) is `fresh-dec-4`. The active build profile (build-profiles@1, what the tag names) is `all`; its list holds `all` and `test-sandbox` only.
3. **A row tagged `fresh-dec-4` is hidden on today's code.** Every builds list (orchestrator, its status table, the Builds page, the pending list) reads `buildsOf(store, <active build profile>)`, which is the rows whose tag includes `all`. Two rows already carry the tag `fresh-dec-4` and are missing from the orchestrator list right now, both in `split` since Dec 4:
   - B-0010 `axhub-raise-per-project-memory-file-cap`
   - B-0011 `fix-x-gallery-mockup-build-put-live-demo`
   (B-0006 `x-gallery-photo-video-gallery-app-2`, landed, has the same tag.)

Retagging the 12 rows to `fresh-dec-4` now would have taken them, this running build included, out of those lists: the same fault this build is removing. So the tool refuses a target that is not on the build-profiles@1 list, and reports the rows as held.

The 84 rows kept in `default` are listed and left alone in every case: the builds store writes the active profile's rows only, and tagging a row with a store it is not in would make a new mismatch between tag and home.

### What applies it later

Once the shared lookup of this build (steps 1 and 2) is live and a row tagged `fresh-dec-4` shows in the orchestrator lists, either of these retags the 12 rows, one note each:

- add `fresh-dec-4` to the build-profiles@1 list, then `node framework/cli/migrate-all-profile-rows.mjs --apply`
- or `node framework/cli/migrate-all-profile-rows.mjs --apply --allow-unlisted`

Check first that B-0010 and B-0011 are visible in the orchestrator list; if they are not, a retag still hides rows. The other way to settle it is to decide that `all` stays the tag for builds (the readers treat `all` as in every profile) and retag B-0010, B-0011 and B-0006 back to `all` instead.

## Dry run (live store)

```
migrate-all-profile-rows (dry run) · build archive-build-detail-reach-rows-tagged · 2026-12-08T11:55:31.263Z
target profile: fresh-dec-4 · active build store profile: fresh-dec-4 · active build profile: all · build profiles listed: all, test-sandbox
open rows tagged "all" (status not landed / complete / archived): 96

Would retag "all" → "fresh-dec-4": 0

Held, not retagged: 12. Why: "fresh-dec-4" is not on the build-profiles@1 list (all, test-sandbox): every builds list reads the rows tagged with the active build profile ("all"), so the retag would hide the row
- B-0046 `archive-build-detail-reach-rows-tagged` · building · tag ["all"] · store fresh-dec-4 · since 2026-12-08T11:48:37.728Z · Archive and build detail reach rows tagged all; clear ghost B-3522
- B-0013 `why-jam-went-unseen-watchdog-blind` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-07T00:24:08.049Z · Why the jam went unseen: watchdog is blind behind the active build; repair check
- B-0035 `lander-fix-pr1129-1--amber` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-07T00:14:14.870Z · Fix and land the Text thread viewer (PR 1129). Hand build on Brett's voice order
- B-0033 `lander-deadlock-fix` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-06T18:27:16.250Z · Fix: lander deadlock (Plan Studio plan / build id: lander-deadlock-stuck-b-0012-
- B-0015 `overlay-drop-down-mic-mute-call-record` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-06T12:46:07.786Z · Overlay drop-down: mic mute, call record, background video and audio recorders
- B-0023 `rules-first-every-build-step-knows-runs` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-06T07:41:08.354Z · Rules first: every build step knows and runs the repo's checks before it finishe
- B-0012 `watchdog-rule-nothing-dead-may-hold-line` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-06T05:58:21.307Z · Watchdog rule: nothing dead may hold the line (failed empty build, ghost 'buildi
- B-0019 `plan-studio-rows-one-short-line-each` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:54.283Z · Plan Studio rows: one short line each, details in the expanded row (no wall of w
- B-0018 `orchestrator-rows-one-short-line-each` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:35.095Z · Orchestrator rows: one short line each, details in the expanded row (no wall of 
- B-0021 `setting-open-plan-item-expanded-row` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:29.234Z · Setting: open a plan item in an expanded row instead of a dialog
- B-0020 `notes-field-word-wrap-when-plan-item` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:17.714Z · Notes field word wrap when a plan item is open
- B-0017 `orchestrator-table-leaves-out-builds-x` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:10.386Z · Orchestrator table leaves out builds (X Gallery B-0006 and three others missing)

Left as they are (kept in another build store profile): 84
- B-3521 `watchdog-fix-dispatcher-pipeline2-mjs-3` · split · tag ["all"] · store default · since 2026-12-04T10:57:15.505Z · Watchdog fix: dispatcher:pipeline2.mjs advance started autofixer-learn-x-gallery
- B-3522 `fix-forward-4ed51f192-1` · building · tag ["all"] · store default · since 2026-12-04T10:56:49.768Z · Fix forward: main is red
- B-3517 `x-gallery-mockup-at-demo-amberxai-com` · failed · tag ["all"] · store default · since 2026-12-04T10:46:55.398Z · X Gallery mockup at demo.amberxai.com
- B-3519 `fix-x-gallery-mockup-publish-workflow` · split · tag ["all"] · store default · since 2026-12-04T10:25:07.758Z · Fix: X Gallery mockup publish workflow is red on main (tsc errors in src/sample/
- B-3515 `watchdog-fix-dispatcher-pipeline2-mjs-2` · split · tag ["all"] · store default · since 2026-12-04T01:17:14.324Z · Watchdog fix: dispatcher:pipeline2.mjs advance started x-gallery-personal-photo-
- B-3491 `watchdog-fix-unknown-started-axf-10` · pending · tag ["all"] · store default · since 2026-12-02T11:52:32.244Z · Watchdog fix: unknown started axf-switchtest-two-4088966, which belongs to no op
- B-3490 `watchdog-fix-unknown-started-axf-9` · pending · tag ["all"] · store default · since 2026-12-02T11:50:47.176Z · Watchdog fix: unknown started axf-switchtest-one-4088966, which belongs to no op
- B-3488 `watchdog-fix-unknown-started-axf-8` · pending · tag ["all"] · store default · since 2026-12-02T10:06:42.318Z · Watchdog fix: unknown started axf-switchtest-one-3520428, which belongs to no op
- B-3485 `watchdog-fix-unknown-started-axf-7` · pending · tag ["all"] · store default · since 2026-12-02T07:27:54.828Z · Watchdog fix: unknown started axf-switchtest-one-2621989, which belongs to no op
- B-3483 `axhub-pass-pick-length-in-hours-1-to-24` · pending · tag ["all"] · store default · since 2026-12-02T05:59:18.119Z · axHub pass: pick length in hours, 1 to 24
- B-3465 `share-search-library-grid-toolbar-word` · pending · tag ["all"] · store default · since 2026-12-01T11:27:05.894Z · Share Search library: grid toolbar or word that opens a sort & filter dialog, on
- B-3360 `fast-stale-check-page-load-build-store` · pending · tag ["all"] · store default · since 2026-12-01T11:26:49.697Z · Fast stale check on page load: build store only, no GitHub calls
- B-3122 `grids-get-their-own-full-token-set` · pending · tag ["all"] · store default · since 2026-12-01T11:26:42.700Z · Grids get their own full token set (colours, hover, selected, lines)
- B-3074 `axhub-raise-per-project-memory-file-cap-from-500-to-750` · pending · tag ["all"] · store default · since 2026-12-01T11:26:34.908Z · axHub: raise per-project memory file cap from 500 to 750
- B-3054 `every-skin-ships-a-light-and-a-dark-colour-theme-studio-pro-executive-field` · pending · tag ["all"] · store default · since 2026-12-01T11:26:27.702Z · Every skin ships a light and a dark colour theme (Studio Pro, Executive, Field, 
- B-3389 `fable-check-can-plugins-marked-removal` · pending · tag ["all"] · store default · since 2026-12-01T11:26:20.807Z · Fable check: can the plugins marked for removal be uninstalled (report, then rem
- B-3209 `plan-studio-collapse-all-expand-all` · pending · tag ["all"] · store default · since 2026-12-01T11:26:13.120Z · Plan Studio: Collapse all / Expand all
- B-3213 `toolbar-widgets-in-any-banner-style` · pending · tag ["all"] · store default · since 2026-12-01T11:26:05.562Z · Toolbar widgets in any banner style
- B-3398 `one-store-plans-builds-one-table-build-2` · pending · tag ["all"] · store default · since 2026-12-01T11:25:55.617Z · One store: plans and builds in one table, build store profiles, fresh store
- B-3396 `project-manager-plugin-lean-fable-create` · pending · tag ["all"] · store default · since 2026-12-01T11:25:48.209Z · Project manager plugin (lean, Fable): create, switch, rename, archive projects
- B-3395 `project-manager-plugin-lean-create` · pending · tag ["all"] · store default · since 2026-12-01T11:25:41.211Z · Project manager plugin (lean): create, switch, rename, archive projects
- B-3202 `toolbars-moved-to-side-become-vertical` · pending · tag ["all"] · store default · since 2026-12-01T11:25:33.539Z · Toolbars moved to the side become a vertical column next to the content
- B-3200 `pending-banner-list-every-pending-build` · pending · tag ["all"] · store default · since 2026-12-01T11:25:25.645Z · Pending banner: list every pending build, send to Queue from the banner
- B-3443 `fix-passing-account-health-check-clears` · pending · tag ["all"] · store default · since 2026-11-30T03:37:39.468Z · Fix: a passing account health check clears a stale 'out until' mark
- B-3439 `pipeline-autofixer-keeps-brett-updated` · pending · tag ["all"] · store default · since 2026-11-30T00:26:20.452Z · Pipeline Autofixer keeps Brett updated on his phone
- B-3437 `ui-api-parity-newer-plugins` · pending · tag ["all"] · store default · since 2026-11-29T23:56:46.681Z · UI = API parity: plugins added since the Nov 8 audit
- B-3309 `server-safe-mode-one-emergency-button` · pending · tag ["all"] · store default · since 2026-11-29T22:49:38.456Z · Server safe mode: one emergency button that instantly sheds load on the VPS
- B-3295 `server-gate-reject-any-build-without` · pending · tag ["all"] · store default · since 2026-11-29T22:49:19.250Z · Server gate: reject any build without an orchestrator build ID
- B-3307 `queue-stall-detector-vps-spots-queued` · pending · tag ["all"] · store default · since 2026-11-29T22:48:55.006Z · Queue stall detector: VPS spots queued builds that aren't running and fixes it i
- B-3298 `out-credits-account-failover-flag-dead` · pending · tag ["all"] · store default · since 2026-11-29T22:48:34.429Z · Out-of-credits account failover: flag the dead account and move every slot to th
- B-3301 `orchestrator-master-pause-switch-stop` · pending · tag ["all"] · store default · since 2026-11-29T22:48:18.076Z · Orchestrator master pause switch: stop sending builds to the VPS
- B-3308 `load-spike-alarm-vps-detects-cpu-load` · pending · tag ["all"] · store default · since 2026-11-29T22:47:48.556Z · Load spike alarm: VPS detects CPU/load spikes, rings the phone, flashing banner 
- B-3291 `land-watchdogs-pr-832-fix-two-red-ci` · pending · tag ["all"] · store default · since 2026-11-29T22:47:32.630Z · Land watchdogs PR #832: fix its two red CI checks
- B-3302 `host-phone-connect-apk-axhub-browser` · pending · tag ["all"] · store default · since 2026-11-29T22:47:17.430Z · Host the Phone Connect APK on axHub for browser download
- B-3304 `deep-links-to-plugin-s-settings-don-t` · pending · tag ["all"] · store default · since 2026-11-29T22:46:56.879Z · Deep links to a plugin's settings don't open it (console_open just reloads the m
- B-3303 `console-app-text-way-too-big-system-font` · pending · tag ["all"] · store default · since 2026-11-29T22:46:29.968Z · Console app: text way too big (system font scale, Samsung DeX)
- B-3289 `one-landing-line-pull-main-merge-one` · pending · tag ["all"] · store default · since 2026-11-29T22:46:15.482Z · One landing line: pull in main and merge one build at a time
- B-3287 `watchdog-plugin-owns-every-vps` · pending · tag ["all"] · store default · since 2026-11-29T22:45:31.248Z · Watchdog plugin owns every VPS automation and its rules
- B-3286 `vps-frees-stale-build-slots-every-2` · pending · tag ["all"] · store default · since 2026-11-29T22:45:04.585Z · VPS frees stale build slots every minute
- B-3285 `vps-frees-stale-build-slots-every-minute` · pending · tag ["all"] · store default · since 2026-11-29T22:44:39.954Z · VPS frees stale build slots every minute
- B-3284 `axhub-routes-for-console-hub` · pending · tag ["all"] · store default · since 2026-11-29T22:44:21.457Z · axHub repo: JSON routes for connectors, handoff and auth admin; redirect old pag
- B-3283 `fix-ci-red-main-watchdog-test-vs-done` · pending · tag ["all"] · store default · since 2026-11-29T22:44:01.980Z · Fix CI red on main: watchdog test vs done-means-merged guard, alerts engine job
- B-3282 `active-tab-stop-button-grid-alignment` · pending · tag ["all"] · store default · since 2026-11-29T22:43:40.190Z · Active tab Stop button and grid alignment fix
- B-3281 `active-tab-add-stop-button-per-running` · pending · tag ["all"] · store default · since 2026-11-29T22:43:09.694Z · Active tab: add Stop button per running build and fix grid alignment
- B-3279 `api-fully-drives-every-field-type-forms` · pending · tag ["all"] · store default · since 2026-11-29T22:42:40.824Z · Voice drives the whole app: your mouth is the mouse (Fable sweep)
- B-3278 `vps-sets-every-build-status-manifest` · pending · tag ["all"] · store default · since 2026-11-29T22:42:14.512Z · VPS sets every build status in the manifest; orchestrator files tabs from it
- B-3274 `dispatcher-split-builds-evenly-across` · pending · tag ["all"] · store default · since 2026-11-29T22:41:43.735Z · Dispatcher: split builds evenly across Claude accounts
- B-3273 `settings-fix-part-2-blank-toolbars` · pending · tag ["all"] · store default · since 2026-11-29T22:41:13.314Z · Settings fix part 2: blank toolbars, locked settings layout
- B-3269 `flagship-professional-skin-covering` · pending · tag ["all"] · store default · since 2026-11-29T22:40:51.306Z · Flagship professional skin covering everything (Fable Ultra Code)
- B-3268 `land-pr-730-reset-all-button-far-right` · pending · tag ["all"] · store default · since 2026-11-29T22:40:30.425Z · Land PR #730 Reset all button (far right)
- B-3267 `fix-banner-settings-interface-tab` · pending · tag ["all"] · store default · since 2026-11-29T22:39:59.445Z · Fix: banner settings Interface tab changes the banner, not the settings window
- B-3265 `toolbars-5-5-claude-accounts-glossary` · pending · tag ["all"] · store default · since 2026-11-29T22:39:32.353Z · Toolbars 5/5: Claude accounts, Glossary, leftovers + hide the rest
- B-3264 `toolbars-2-5-plan-studio-ui-review-2` · pending · tag ["all"] · store default · since 2026-11-29T22:39:00.535Z · Toolbars 2/5: Plan Studio, UI Review, Plugin Manager
- B-3263 `toolbars-4-5-chat-viewer-codebase` · pending · tag ["all"] · store default · since 2026-11-29T22:38:25.521Z · Toolbars 4/5: Chat viewer, Codebase changes, Agent swarm/Breakroom
- B-3262 `toolbars-3-5-settings-appearance-systems` · pending · tag ["all"] · store default · since 2026-11-29T22:37:59.077Z · Toolbars 3/5: Settings + Appearance, Systems check, Notifications
- B-3261 `toolbars-2-5-plan-studio-ui-review` · pending · tag ["all"] · store default · since 2026-11-29T22:37:34.628Z · Toolbars 2/5: Plan Studio, UI Review, Plugin Manager
- B-3257 `right-click-running-build-pop-open` · pending · tag ["all"] · store default · since 2026-11-29T22:36:40.397Z · Right-click a running build: pop open the terminal focused on its headless sessi
- B-3256 `right-click-running-build-open-headless` · pending · tag ["all"] · store default · since 2026-11-29T22:36:08.328Z · Right-click a running build: open its headless session in a terminal to watch it
- B-3254 `live-build-status-real-time-grids-15` · pending · tag ["all"] · store default · since 2026-11-29T22:35:34.475Z · Live build status: real-time grids, 15-second VPS liveness check, animated runni
- B-3253 `rebuild-every-context-menu-toolbar-nav` · pending · tag ["all"] · store default · since 2026-11-29T22:35:08.469Z · Rebuild every context menu, toolbar, nav menu and app menu: compact console defa
- B-3252 `notify-phone-when-queue-starts-building` · pending · tag ["all"] · store default · since 2026-11-29T22:34:37.619Z · Notify the phone when the Queue starts building
- B-3250 `separate-settings-per-plugin-reset` · pending · tag ["all"] · store default · since 2026-11-29T22:34:15.763Z · Separate settings per plugin + reset confirm dialog
- B-3249 `pending-optimizer-ai-finds-pending` · pending · tag ["all"] · store default · since 2026-11-29T22:33:52.413Z · Pending optimizer: AI finds pending builds that should be one and combines them
- B-3247 `grid-filter-plugin-one-filter-search` · pending · tag ["all"] · store default · since 2026-11-29T22:33:00.451Z · Grid Filter plugin: one filter/search/sort dialog that ties to any grid, plus an
- B-3246 `merge-queue-view-every-build-s-fully` · pending · tag ["all"] · store default · since 2026-11-29T22:32:33.023Z · Merge queue view: every build that's fully built and ready to merge but not merg
- B-3245 `nothing-saved-browser-all-console` · pending · tag ["all"] · store default · since 2026-11-29T22:31:56.080Z · Nothing saved in the browser: all console settings and asset overrides live on t
- B-3244 `rebuild-fresh-main-collapsible-sections` · pending · tag ["all"] · store default · since 2026-11-29T22:31:28.220Z · Rebuild fresh on main: collapsible sections in every settings screen (was #372)
- B-3243 `change-asset-only-assets-built-screen` · pending · tag ["all"] · store default · since 2026-11-29T22:30:58.577Z · Change asset: only assets built for this screen/plugin can be swapped in
- B-3242 `grids-layout-control-voice-controlled` · pending · tag ["all"] · store default · since 2026-11-29T22:30:28.915Z · Grids & layout control: voice-controlled grids, full column set, Containers menu
- B-3235 `live-hot-refresh-every-grid-list-re` · pending · tag ["all"] · store default · since 2026-11-29T22:29:58.496Z · Live hot refresh: every grid and list re-renders instantly when its data changes
- B-3234 `auto-lander-drag-rows-to-set-merge-order` · pending · tag ["all"] · store default · since 2026-11-29T22:29:40.130Z · Auto-lander: drag rows to set merge order, lander follows it
- B-3233 `edit-ui-mode-inline-edit-anything-active` · pending · tag ["all"] · store default · since 2026-11-29T22:29:22.852Z · Edit UI mode: inline-edit anything, active only while Ctrl is held
- B-3231 `settings-opened-banners-nav-menu` · pending · tag ["all"] · store default · since 2026-11-29T22:29:03.769Z · Settings opened from banners, nav menu and toolbars must open in the floating wi
- B-3228 `builds-keep-their-slot-across-phases` · pending · tag ["all"] · store default · since 2026-11-29T22:28:40.917Z · Builds keep their slot across phases
- B-3227 `shrink-git-history-drop-old-builds` · pending · tag ["all"] · store default · since 2026-11-29T22:28:19.348Z · Shrink git history: drop the old builds journal parts
- B-3225 `gate-auto-lander-tab-and-controls` · pending · tag ["all"] · store default · since 2026-11-29T22:27:58.326Z · Gate auto-lander tab and controls
- B-3219 `icon-packs-with-drag-drop-pack-designer` · pending · tag ["all"] · store default · since 2026-11-29T22:27:23.214Z · Icon packs with drag-drop pack designer
- B-3154 `picker-dialog-plugin-replaces-all` · pending · tag ["all"] · store default · since 2026-11-29T22:27:06.502Z · Picker dialog plugin replaces all dropdowns
- B-3123 `grid-token-set-colours-hover-selected` · pending · tag ["all"] · store default · since 2026-11-29T22:26:49.752Z · Grid token set: colours, hover, selected, lines
- B-3118 `skin-animations-animated-colour-swatches` · pending · tag ["all"] · store default · since 2026-11-29T22:26:31.476Z · Skin animations: animated colour swatches, skin-switch sweep, swatch picker
- B-3107 `land-project-create-mcp-resolve-clash` · pending · tag ["all"] · store default · since 2026-11-29T22:26:12.527Z · Land project-create-mcp: resolve clash in status.json and PORTING.md
- B-2753 `blueprint-notes-tasks` · pending · tag ["all"] · store default · since 2026-11-29T22:25:54.094Z · Blueprints switch notes, tasks and to-dos too (+ permanent Global group)
- B-2749 `plan-blueprints` · pending · tag ["all"] · store default · since 2026-11-29T22:25:29.523Z · Plan Studio: Blueprints
- B-2998 `one-to-do-list-amberx-and-console-read-the-same-source` · pending · tag ["all"] · store default · since 2026-11-12T18:20:11.920Z · One to-do list: AmberX and console read the same source
```

## --apply (live store)

Store rev before and after: unchanged by this tool (0 writes). A second `--apply` gave the same answer: 96 found, 0 retagged, 12 held, 84 left.

```
migrate-all-profile-rows (apply) · build archive-build-detail-reach-rows-tagged · 2026-12-08T11:55:42.647Z
target profile: fresh-dec-4 · active build store profile: fresh-dec-4 · active build profile: all · build profiles listed: all, test-sandbox
open rows tagged "all" (status not landed / complete / archived): 96

Retagged "all" → "fresh-dec-4": 0

Held, not retagged: 12. Why: "fresh-dec-4" is not on the build-profiles@1 list (all, test-sandbox): every builds list reads the rows tagged with the active build profile ("all"), so the retag would hide the row
- B-0046 `archive-build-detail-reach-rows-tagged` · building · tag ["all"] · store fresh-dec-4 · since 2026-12-08T11:48:37.728Z · Archive and build detail reach rows tagged all; clear ghost B-3522
- B-0013 `why-jam-went-unseen-watchdog-blind` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-07T00:24:08.049Z · Why the jam went unseen: watchdog is blind behind the active build; repair check
- B-0035 `lander-fix-pr1129-1--amber` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-07T00:14:14.870Z · Fix and land the Text thread viewer (PR 1129). Hand build on Brett's voice order
- B-0033 `lander-deadlock-fix` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-06T18:27:16.250Z · Fix: lander deadlock (Plan Studio plan / build id: lander-deadlock-stuck-b-0012-
- B-0015 `overlay-drop-down-mic-mute-call-record` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-06T12:46:07.786Z · Overlay drop-down: mic mute, call record, background video and audio recorders
- B-0023 `rules-first-every-build-step-knows-runs` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-06T07:41:08.354Z · Rules first: every build step knows and runs the repo's checks before it finishe
- B-0012 `watchdog-rule-nothing-dead-may-hold-line` · failed · tag ["all"] · store fresh-dec-4 · since 2026-12-06T05:58:21.307Z · Watchdog rule: nothing dead may hold the line (failed empty build, ghost 'buildi
- B-0019 `plan-studio-rows-one-short-line-each` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:54.283Z · Plan Studio rows: one short line each, details in the expanded row (no wall of w
- B-0018 `orchestrator-rows-one-short-line-each` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:35.095Z · Orchestrator rows: one short line each, details in the expanded row (no wall of 
- B-0021 `setting-open-plan-item-expanded-row` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:29.234Z · Setting: open a plan item in an expanded row instead of a dialog
- B-0020 `notes-field-word-wrap-when-plan-item` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:17.714Z · Notes field word wrap when a plan item is open
- B-0017 `orchestrator-table-leaves-out-builds-x` · split · tag ["all"] · store fresh-dec-4 · since 2026-12-06T01:50:10.386Z · Orchestrator table leaves out builds (X Gallery B-0006 and three others missing)

Left as they are (kept in another build store profile): 84
- B-3521 `watchdog-fix-dispatcher-pipeline2-mjs-3` · split · tag ["all"] · store default · since 2026-12-04T10:57:15.505Z · Watchdog fix: dispatcher:pipeline2.mjs advance started autofixer-learn-x-gallery
- B-3522 `fix-forward-4ed51f192-1` · building · tag ["all"] · store default · since 2026-12-04T10:56:49.768Z · Fix forward: main is red
- B-3517 `x-gallery-mockup-at-demo-amberxai-com` · failed · tag ["all"] · store default · since 2026-12-04T10:46:55.398Z · X Gallery mockup at demo.amberxai.com
- B-3519 `fix-x-gallery-mockup-publish-workflow` · split · tag ["all"] · store default · since 2026-12-04T10:25:07.758Z · Fix: X Gallery mockup publish workflow is red on main (tsc errors in src/sample/
- B-3515 `watchdog-fix-dispatcher-pipeline2-mjs-2` · split · tag ["all"] · store default · since 2026-12-04T01:17:14.324Z · Watchdog fix: dispatcher:pipeline2.mjs advance started x-gallery-personal-photo-
- B-3491 `watchdog-fix-unknown-started-axf-10` · pending · tag ["all"] · store default · since 2026-12-02T11:52:32.244Z · Watchdog fix: unknown started axf-switchtest-two-4088966, which belongs to no op
- B-3490 `watchdog-fix-unknown-started-axf-9` · pending · tag ["all"] · store default · since 2026-12-02T11:50:47.176Z · Watchdog fix: unknown started axf-switchtest-one-4088966, which belongs to no op
- B-3488 `watchdog-fix-unknown-started-axf-8` · pending · tag ["all"] · store default · since 2026-12-02T10:06:42.318Z · Watchdog fix: unknown started axf-switchtest-one-3520428, which belongs to no op
- B-3485 `watchdog-fix-unknown-started-axf-7` · pending · tag ["all"] · store default · since 2026-12-02T07:27:54.828Z · Watchdog fix: unknown started axf-switchtest-one-2621989, which belongs to no op
- B-3483 `axhub-pass-pick-length-in-hours-1-to-24` · pending · tag ["all"] · store default · since 2026-12-02T05:59:18.119Z · axHub pass: pick length in hours, 1 to 24
- B-3465 `share-search-library-grid-toolbar-word` · pending · tag ["all"] · store default · since 2026-12-01T11:27:05.894Z · Share Search library: grid toolbar or word that opens a sort & filter dialog, on
- B-3360 `fast-stale-check-page-load-build-store` · pending · tag ["all"] · store default · since 2026-12-01T11:26:49.697Z · Fast stale check on page load: build store only, no GitHub calls
- B-3122 `grids-get-their-own-full-token-set` · pending · tag ["all"] · store default · since 2026-12-01T11:26:42.700Z · Grids get their own full token set (colours, hover, selected, lines)
- B-3074 `axhub-raise-per-project-memory-file-cap-from-500-to-750` · pending · tag ["all"] · store default · since 2026-12-01T11:26:34.908Z · axHub: raise per-project memory file cap from 500 to 750
- B-3054 `every-skin-ships-a-light-and-a-dark-colour-theme-studio-pro-executive-field` · pending · tag ["all"] · store default · since 2026-12-01T11:26:27.702Z · Every skin ships a light and a dark colour theme (Studio Pro, Executive, Field, 
- B-3389 `fable-check-can-plugins-marked-removal` · pending · tag ["all"] · store default · since 2026-12-01T11:26:20.807Z · Fable check: can the plugins marked for removal be uninstalled (report, then rem
- B-3209 `plan-studio-collapse-all-expand-all` · pending · tag ["all"] · store default · since 2026-12-01T11:26:13.120Z · Plan Studio: Collapse all / Expand all
- B-3213 `toolbar-widgets-in-any-banner-style` · pending · tag ["all"] · store default · since 2026-12-01T11:26:05.562Z · Toolbar widgets in any banner style
- B-3398 `one-store-plans-builds-one-table-build-2` · pending · tag ["all"] · store default · since 2026-12-01T11:25:55.617Z · One store: plans and builds in one table, build store profiles, fresh store
- B-3396 `project-manager-plugin-lean-fable-create` · pending · tag ["all"] · store default · since 2026-12-01T11:25:48.209Z · Project manager plugin (lean, Fable): create, switch, rename, archive projects
- B-3395 `project-manager-plugin-lean-create` · pending · tag ["all"] · store default · since 2026-12-01T11:25:41.211Z · Project manager plugin (lean): create, switch, rename, archive projects
- B-3202 `toolbars-moved-to-side-become-vertical` · pending · tag ["all"] · store default · since 2026-12-01T11:25:33.539Z · Toolbars moved to the side become a vertical column next to the content
- B-3200 `pending-banner-list-every-pending-build` · pending · tag ["all"] · store default · since 2026-12-01T11:25:25.645Z · Pending banner: list every pending build, send to Queue from the banner
- B-3443 `fix-passing-account-health-check-clears` · pending · tag ["all"] · store default · since 2026-11-30T03:37:39.468Z · Fix: a passing account health check clears a stale 'out until' mark
- B-3439 `pipeline-autofixer-keeps-brett-updated` · pending · tag ["all"] · store default · since 2026-11-30T00:26:20.452Z · Pipeline Autofixer keeps Brett updated on his phone
- B-3437 `ui-api-parity-newer-plugins` · pending · tag ["all"] · store default · since 2026-11-29T23:56:46.681Z · UI = API parity: plugins added since the Nov 8 audit
- B-3309 `server-safe-mode-one-emergency-button` · pending · tag ["all"] · store default · since 2026-11-29T22:49:38.456Z · Server safe mode: one emergency button that instantly sheds load on the VPS
- B-3295 `server-gate-reject-any-build-without` · pending · tag ["all"] · store default · since 2026-11-29T22:49:19.250Z · Server gate: reject any build without an orchestrator build ID
- B-3307 `queue-stall-detector-vps-spots-queued` · pending · tag ["all"] · store default · since 2026-11-29T22:48:55.006Z · Queue stall detector: VPS spots queued builds that aren't running and fixes it i
- B-3298 `out-credits-account-failover-flag-dead` · pending · tag ["all"] · store default · since 2026-11-29T22:48:34.429Z · Out-of-credits account failover: flag the dead account and move every slot to th
- B-3301 `orchestrator-master-pause-switch-stop` · pending · tag ["all"] · store default · since 2026-11-29T22:48:18.076Z · Orchestrator master pause switch: stop sending builds to the VPS
- B-3308 `load-spike-alarm-vps-detects-cpu-load` · pending · tag ["all"] · store default · since 2026-11-29T22:47:48.556Z · Load spike alarm: VPS detects CPU/load spikes, rings the phone, flashing banner 
- B-3291 `land-watchdogs-pr-832-fix-two-red-ci` · pending · tag ["all"] · store default · since 2026-11-29T22:47:32.630Z · Land watchdogs PR #832: fix its two red CI checks
- B-3302 `host-phone-connect-apk-axhub-browser` · pending · tag ["all"] · store default · since 2026-11-29T22:47:17.430Z · Host the Phone Connect APK on axHub for browser download
- B-3304 `deep-links-to-plugin-s-settings-don-t` · pending · tag ["all"] · store default · since 2026-11-29T22:46:56.879Z · Deep links to a plugin's settings don't open it (console_open just reloads the m
- B-3303 `console-app-text-way-too-big-system-font` · pending · tag ["all"] · store default · since 2026-11-29T22:46:29.968Z · Console app: text way too big (system font scale, Samsung DeX)
- B-3289 `one-landing-line-pull-main-merge-one` · pending · tag ["all"] · store default · since 2026-11-29T22:46:15.482Z · One landing line: pull in main and merge one build at a time
- B-3287 `watchdog-plugin-owns-every-vps` · pending · tag ["all"] · store default · since 2026-11-29T22:45:31.248Z · Watchdog plugin owns every VPS automation and its rules
- B-3286 `vps-frees-stale-build-slots-every-2` · pending · tag ["all"] · store default · since 2026-11-29T22:45:04.585Z · VPS frees stale build slots every minute
- B-3285 `vps-frees-stale-build-slots-every-minute` · pending · tag ["all"] · store default · since 2026-11-29T22:44:39.954Z · VPS frees stale build slots every minute
- B-3284 `axhub-routes-for-console-hub` · pending · tag ["all"] · store default · since 2026-11-29T22:44:21.457Z · axHub repo: JSON routes for connectors, handoff and auth admin; redirect old pag
- B-3283 `fix-ci-red-main-watchdog-test-vs-done` · pending · tag ["all"] · store default · since 2026-11-29T22:44:01.980Z · Fix CI red on main: watchdog test vs done-means-merged guard, alerts engine job
- B-3282 `active-tab-stop-button-grid-alignment` · pending · tag ["all"] · store default · since 2026-11-29T22:43:40.190Z · Active tab Stop button and grid alignment fix
- B-3281 `active-tab-add-stop-button-per-running` · pending · tag ["all"] · store default · since 2026-11-29T22:43:09.694Z · Active tab: add Stop button per running build and fix grid alignment
- B-3279 `api-fully-drives-every-field-type-forms` · pending · tag ["all"] · store default · since 2026-11-29T22:42:40.824Z · Voice drives the whole app: your mouth is the mouse (Fable sweep)
- B-3278 `vps-sets-every-build-status-manifest` · pending · tag ["all"] · store default · since 2026-11-29T22:42:14.512Z · VPS sets every build status in the manifest; orchestrator files tabs from it
- B-3274 `dispatcher-split-builds-evenly-across` · pending · tag ["all"] · store default · since 2026-11-29T22:41:43.735Z · Dispatcher: split builds evenly across Claude accounts
- B-3273 `settings-fix-part-2-blank-toolbars` · pending · tag ["all"] · store default · since 2026-11-29T22:41:13.314Z · Settings fix part 2: blank toolbars, locked settings layout
- B-3269 `flagship-professional-skin-covering` · pending · tag ["all"] · store default · since 2026-11-29T22:40:51.306Z · Flagship professional skin covering everything (Fable Ultra Code)
- B-3268 `land-pr-730-reset-all-button-far-right` · pending · tag ["all"] · store default · since 2026-11-29T22:40:30.425Z · Land PR #730 Reset all button (far right)
- B-3267 `fix-banner-settings-interface-tab` · pending · tag ["all"] · store default · since 2026-11-29T22:39:59.445Z · Fix: banner settings Interface tab changes the banner, not the settings window
- B-3265 `toolbars-5-5-claude-accounts-glossary` · pending · tag ["all"] · store default · since 2026-11-29T22:39:32.353Z · Toolbars 5/5: Claude accounts, Glossary, leftovers + hide the rest
- B-3264 `toolbars-2-5-plan-studio-ui-review-2` · pending · tag ["all"] · store default · since 2026-11-29T22:39:00.535Z · Toolbars 2/5: Plan Studio, UI Review, Plugin Manager
- B-3263 `toolbars-4-5-chat-viewer-codebase` · pending · tag ["all"] · store default · since 2026-11-29T22:38:25.521Z · Toolbars 4/5: Chat viewer, Codebase changes, Agent swarm/Breakroom
- B-3262 `toolbars-3-5-settings-appearance-systems` · pending · tag ["all"] · store default · since 2026-11-29T22:37:59.077Z · Toolbars 3/5: Settings + Appearance, Systems check, Notifications
- B-3261 `toolbars-2-5-plan-studio-ui-review` · pending · tag ["all"] · store default · since 2026-11-29T22:37:34.628Z · Toolbars 2/5: Plan Studio, UI Review, Plugin Manager
- B-3257 `right-click-running-build-pop-open` · pending · tag ["all"] · store default · since 2026-11-29T22:36:40.397Z · Right-click a running build: pop open the terminal focused on its headless sessi
- B-3256 `right-click-running-build-open-headless` · pending · tag ["all"] · store default · since 2026-11-29T22:36:08.328Z · Right-click a running build: open its headless session in a terminal to watch it
- B-3254 `live-build-status-real-time-grids-15` · pending · tag ["all"] · store default · since 2026-11-29T22:35:34.475Z · Live build status: real-time grids, 15-second VPS liveness check, animated runni
- B-3253 `rebuild-every-context-menu-toolbar-nav` · pending · tag ["all"] · store default · since 2026-11-29T22:35:08.469Z · Rebuild every context menu, toolbar, nav menu and app menu: compact console defa
- B-3252 `notify-phone-when-queue-starts-building` · pending · tag ["all"] · store default · since 2026-11-29T22:34:37.619Z · Notify the phone when the Queue starts building
- B-3250 `separate-settings-per-plugin-reset` · pending · tag ["all"] · store default · since 2026-11-29T22:34:15.763Z · Separate settings per plugin + reset confirm dialog
- B-3249 `pending-optimizer-ai-finds-pending` · pending · tag ["all"] · store default · since 2026-11-29T22:33:52.413Z · Pending optimizer: AI finds pending builds that should be one and combines them
- B-3247 `grid-filter-plugin-one-filter-search` · pending · tag ["all"] · store default · since 2026-11-29T22:33:00.451Z · Grid Filter plugin: one filter/search/sort dialog that ties to any grid, plus an
- B-3246 `merge-queue-view-every-build-s-fully` · pending · tag ["all"] · store default · since 2026-11-29T22:32:33.023Z · Merge queue view: every build that's fully built and ready to merge but not merg
- B-3245 `nothing-saved-browser-all-console` · pending · tag ["all"] · store default · since 2026-11-29T22:31:56.080Z · Nothing saved in the browser: all console settings and asset overrides live on t
- B-3244 `rebuild-fresh-main-collapsible-sections` · pending · tag ["all"] · store default · since 2026-11-29T22:31:28.220Z · Rebuild fresh on main: collapsible sections in every settings screen (was #372)
- B-3243 `change-asset-only-assets-built-screen` · pending · tag ["all"] · store default · since 2026-11-29T22:30:58.577Z · Change asset: only assets built for this screen/plugin can be swapped in
- B-3242 `grids-layout-control-voice-controlled` · pending · tag ["all"] · store default · since 2026-11-29T22:30:28.915Z · Grids & layout control: voice-controlled grids, full column set, Containers menu
- B-3235 `live-hot-refresh-every-grid-list-re` · pending · tag ["all"] · store default · since 2026-11-29T22:29:58.496Z · Live hot refresh: every grid and list re-renders instantly when its data changes
- B-3234 `auto-lander-drag-rows-to-set-merge-order` · pending · tag ["all"] · store default · since 2026-11-29T22:29:40.130Z · Auto-lander: drag rows to set merge order, lander follows it
- B-3233 `edit-ui-mode-inline-edit-anything-active` · pending · tag ["all"] · store default · since 2026-11-29T22:29:22.852Z · Edit UI mode: inline-edit anything, active only while Ctrl is held
- B-3231 `settings-opened-banners-nav-menu` · pending · tag ["all"] · store default · since 2026-11-29T22:29:03.769Z · Settings opened from banners, nav menu and toolbars must open in the floating wi
- B-3228 `builds-keep-their-slot-across-phases` · pending · tag ["all"] · store default · since 2026-11-29T22:28:40.917Z · Builds keep their slot across phases
- B-3227 `shrink-git-history-drop-old-builds` · pending · tag ["all"] · store default · since 2026-11-29T22:28:19.348Z · Shrink git history: drop the old builds journal parts
- B-3225 `gate-auto-lander-tab-and-controls` · pending · tag ["all"] · store default · since 2026-11-29T22:27:58.326Z · Gate auto-lander tab and controls
- B-3219 `icon-packs-with-drag-drop-pack-designer` · pending · tag ["all"] · store default · since 2026-11-29T22:27:23.214Z · Icon packs with drag-drop pack designer
- B-3154 `picker-dialog-plugin-replaces-all` · pending · tag ["all"] · store default · since 2026-11-29T22:27:06.502Z · Picker dialog plugin replaces all dropdowns
- B-3123 `grid-token-set-colours-hover-selected` · pending · tag ["all"] · store default · since 2026-11-29T22:26:49.752Z · Grid token set: colours, hover, selected, lines
- B-3118 `skin-animations-animated-colour-swatches` · pending · tag ["all"] · store default · since 2026-11-29T22:26:31.476Z · Skin animations: animated colour swatches, skin-switch sweep, swatch picker
- B-3107 `land-project-create-mcp-resolve-clash` · pending · tag ["all"] · store default · since 2026-11-29T22:26:12.527Z · Land project-create-mcp: resolve clash in status.json and PORTING.md
- B-2753 `blueprint-notes-tasks` · pending · tag ["all"] · store default · since 2026-11-29T22:25:54.094Z · Blueprints switch notes, tasks and to-dos too (+ permanent Global group)
- B-2749 `plan-blueprints` · pending · tag ["all"] · store default · since 2026-11-29T22:25:29.523Z · Plan Studio: Blueprints
- B-2998 `one-to-do-list-amberx-and-console-read-the-same-source` · pending · tag ["all"] · store default · since 2026-11-12T18:20:11.920Z · One to-do list: AmberX and console read the same source
```
