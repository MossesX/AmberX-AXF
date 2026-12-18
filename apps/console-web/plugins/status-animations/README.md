# Status animations

Console plugin (`ai.amberx.axf.console.status-animations`, capability `status-animations@1` on the server and
`axf.status-animations@1` in the browser). It owns the animation of every pipeline **build status** and **step status**.

Brett, Dec 18 2026: "Is there a way to configure the animations? I want to be able to configure them." … "make the
animations [in] the orchestrator a plugin." … "you can configure them to the moon … a very clean UI … clean and compact,
where all the options … need to be expandable … and the context menu has to be powerful."

## What it does

- **Settings → Plugins → Status animations**: one compact row per status with a live mini preview. Tap a row to open its
  options, folded into Motion, Colour and glow, Still look and Where it plays. A folded *Defaults every status follows*
  card holds the global defaults.
- **Every option is a setting, per status**: animation (16 in the library: none, pulse, blink, breathe, inner glow, glow
  ring, fade sweep, shimmer, moving stripes, fill up, pulsing edge bar, double flash, heartbeat, shake, bob, underline),
  speed, easing, delay, repeat (0 = forever), direction, intensity, colour and glow colour (theme tokens), background
  tint, edge bar, bold, italic, dim, and the surfaces it plays on (status badges, slots dialog rows, grid rows), plus on /
  off. Timing, intensity, glow and surfaces inherit the global defaults until a status sets its own.
- **Right-click / long-press a row** (only what works on that row, in submenus): Preview, open / fold, turn on / off, copy
  settings, paste (everything or one section; only once something was copied from another status, and only the parts
  that keep it unique), apply a section to other statuses (every other, a group, one), swap with another status,
  duplicate from a preset (only presets no other status looks like), reset this one (when changed) or all, and show
  where it plays (the pages that registered where statuses show).
- **Defaults** are the old orchestrator's status styles (status-styles@1, Nov 21 2026) mapped onto today's statuses;
  old names that no longer exist are dropped, new ones got their own. **No two statuses share an animation**: a pick
  that would make a status look exactly like another is refused with a warning naming the other one (signature: animation,
  colour, direction, glow, still look; timing alone never counts).
- Honors the console's **Animations** switch (Settings → Appearance) and **reduced motion**: motion sits inside
  `prefers-reduced-motion: no-preference` and stops under the framework's reduced-motion mark; the still look stays.
- Every colour, size and duration is a token (`--fx-<tone>` mixed with `--fx-opacity-muted`, `--fx-space`,
  `--fx-border-w`, `--fx-anim-sweep-dur`), so it follows every theme, light and dark.

| Old orchestrator status | Today | Default |
|---|---|---|
| idea / draft | build: planned | still, muted, italic, dimmed |
| pending | build: pending | still, info tint |
| ready | build: queued | still, accent edge bar |
| splitting / assigning models | build: splitting | slow accent shimmer |
| building | build: building | slow accent fade sweep |
| running CI | build: testing | info moving stripes |
| build complete | build: built | still, green edge bar |
| rolling back | build: fix PR | amber stripes moving backwards |
| merging into main | build: landing | green fade sweep with glow |
| landed | build: landed | still, green tint |
| failed | build: failed | still, red edge bar, bold |
| parked | step: to do | still, muted, dimmed |
| active | step: running | accent pulse |
| completed / in PR | step: done | still, green, bold |
| rolling back (badge ring) | step: failed | red glow ring |
| parked / idea | step: skipped | still, muted edge, italic, dimmed |

## For other plugins (web/client.ts)

The client imports nothing and answers "nothing" while this plugin is uninstalled or off, so another plugin never keeps
a stale item:

```ts
animAttrs(statusKey('build', item.status), 'badge')  // spread on a badge / row: it animates per its settings
animItems(statusKey('step', s.status))               // "Animation settings" for a menu opened on one status
animPageItems()                                      // "Animations…" for a page's own menu
onAnimations(rerender)                               // it loaded, changed or went away
ensureAnimations(rt)                                 // load it if it is installed but not loaded yet
animService()?.registerJump({ id, label, jump })     // where statuses show (the row menu's "Show where it plays")
animService()?.declareStatuses([{ id, label, tone }]) // statuses its defaults don't know yet
```

Status keys are `<group>:<status>` (`build:building`, `step:running`); surfaces are `badge`, `dialog`, `grid`.

## Commands (voice, REST, MCP, console-control)

Actions: `status-animations.open`, `.open-status:<status>`, `.fold:<status>`, `.set:<status>:<option>:<value>` (`default`
returns an inherited option to the global default), `.global:<option>:<value>`, `.on:<status|all>:<on|off|flip>`,
`.preview:<status>`, `.copy:<status>`, `.paste:<status>:<all|motion|look|still|where>`,
`.apply:<from>:<section>:<ids|all>`, `.swap:<a>:<b>`, `.preset:<status>:<preset>`, `.reset:<status>`, `.reset-all`,
`.jump:<status>:<where>`, `.list`, `.reload`.

REST (`/api/plugins/status-animations/…`, also MCP plugin commands): `GET state`, `GET status/{id}`, `POST set`,
`POST global`, `POST on`, `POST reset`, `POST swap`, `POST apply`, `POST preset`, `POST statuses`.

## Data and lifecycle

Brett's changes are saved as differences from `defaults.json` through data-store@1 (`plugins/status-animations/config.json`
in the plugin's data folder). Nothing outside this folder names it: install / uninstall add and remove nothing
elsewhere, and `uninstall.mjs --all` leaves nothing behind. Tests: `python3 test.py` (server, lifecycle, runs `test.mts`).
