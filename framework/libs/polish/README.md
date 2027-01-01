# Polish (`ai.amberx.axf.polish`)

Motion, depth and glow, loading looks and little sounds for every app, in one library every app and plugin gets by
itself (Brett, Dec 31 2026: "Why did they look so bland ... Everything looks very bland." / "Whoa. Yo, I need that
right now."). `library.json` is its description file. There is nothing to add in an app: the tokens join the look
every app wears.

| Piece | Where |
| --- | --- |
| The token contract | `tokens.ts` (the table is the engine's: `framework/core/engines/polish.mjs`, polish@1). Complete: a piece never adds a token |
| What a skin sets | `data.polish` of a skin. A skin that says nothing gets the middle |
| How it is put on | `framework/core/amberx-look.ts` → `shellLook`: the tokens join the look's variables, light and dark |
| What an app may do | `polish` in `app.manifest.json` (`framework/core/amberx-apps.ts`): turn a group or a piece off, down, normal or up. Never a piece of its own |
| What the person sets | `setPolish({ level, motion, glow, sounds })` in `index.ts` |
| The named pieces | files beside these (`motion.ts`, `depth.ts`, `loading.ts`, `sounds.ts`); each calls `registerPiece` |
| The keyframes | one set: `POLISH_KEYFRAMES` in the engine, `registerKeyframes` adds to it. The customize and look tokens engines read theirs from it |
| Signals | `signals.ts`: `signal(kind, { userCaused })`, `onSignal(handler)` |
| Tests | `npx -y tsx framework/libs/polish/polish.test.ts` (CI) |

## The order

1. The skin's value, or the middle.
2. The app's manifest turning a piece up or down.
3. The person's level and switches.

Each group has one amount a piece multiplies its effect by: `--fx-motion-amount`, `--fx-depth-amount`,
`--fx-glow-amount`, `--fx-skeleton-amount`, `--fx-sound-amount`. It is the skin's loudness times the app's turn times
the person's level, and 0 where the person switched the group off.

## What a skin sets

```json
"polish": {
  "level": "lively",
  "motion": { "short": 90, "medium": 160, "long": 240, "spring": 0.8, "travel": 3 },
  "depth": { "cardShadow": "md", "windowShadow": "lg" },
  "glow": { "focus": 0.6, "freshColor": "accent" },
  "loading": { "speed": 1100 },
  "sound": { "set": "middle", "volume": 0.6 },
  "light": { "depth": { "cardEdge": "paper" } }
}
```

Every field is optional. `level` is calm, soft, middle, lively or loud. A value off its list or out of its range is
the middle (`polishProblems(skin)` says which). `light` and `dark` hold a value for one side only.

| Group | Field → token | Kind |
| --- | --- | --- |
| `motion` | `short` `medium` `long` → `--fx-motion-short` `-medium` `-long` | milliseconds, 0 to 320 |
| | `spring` → `--fx-motion-spring` (an easing curve) | 0 (none) to 1 (very) |
| | `travel` → `--fx-motion-travel` | a number of `--fx-space`, 0 to 8 |
| | `press` `scale` `hoverScale` → `--fx-motion-press` `-scale` `-scale-hover` | a share of its size |
| | `stagger` → `--fx-motion-stagger` | milliseconds, 0 to 80 |
| `depth` | `<layer>Shadow` → `--fx-depth-<layer>-shadow` (layers: page, card, raised, menu, window) | none, sm, md, lg |
| | `<layer>Edge` → `--fx-depth-<layer>-edge` | none, soft, bright, paper |
| | `<layer>Bg` → `--fx-depth-<layer>-bg` | bg, surface, surface2, surface3 |
| | `lift` `sink` → `--fx-depth-lift` `-sink` | a number of `--fx-space` |
| `glow` | `size` → `--fx-glow-size` | a number of `--fx-space`, 0 to 4 |
| | `focus` `picked` `running` `fresh` → `--fx-glow-focus` `-picked` `-running` `-new` | how strong, 0 to 1 |
| | `focusColor` `pickedColor` `runningColor` `freshColor` → `--fx-glow-<…>-color` | accent, text, success, warning, danger, info |
| `loading` | `bg` → `--fx-skeleton-bg` | hover, tint, surface2, surface3 |
| | `shine` → `--fx-skeleton-shine-color` | tint, hover, surface, accent |
| | `radius` → `--fx-skeleton-radius` | sm, md, lg, none |
| | `speed` → `--fx-skeleton-motion` (one sweep) | milliseconds, 600 to 4000 |
| | `angle` `delay` `blur` → `--fx-skeleton-angle` `-delay` `-blur` | degrees · milliseconds · a number of `--fx-space` |
| `sound` | `set` → `--fx-sound-set` | a name; `middle` unless the skin names one |
| | `volume` → `--fx-sound-volume` | 0 to 1 |

The four `--fx-skeleton-bg`, `-shine-color`, `-radius` and `-motion` are the loading placeholder's own tokens from
the framework's token map, used here for the first time.

## What an app may do

```json
"polish": { "motion": "down", "glow.new": "off", "sound.done": "up" }
```

A key is a group (`motion`, `depth`, `glow`, `loading`, `sound`) or the name of a registered piece; a value is `off`,
`down`, `normal` or `up`. Anything else is refused when the manifest is checked and ignored when it is read.
`applyPolishScope(el, manifest)` puts the turns on the app's root.

## What the pieces obey

`setPolish` sets these on the document root:

| Attribute | Variable | Means |
| --- | --- | --- |
| `data-fx-polish-level="calm \| soft \| middle \| lively \| loud"` | `--fx-polish-person` | the person's level; middle = 1 |
| `data-fx-polish-motion="on \| off"` | `--fx-polish-motion-on` | off = nothing moves |
| `data-fx-polish-glow="on \| off"` | `--fx-polish-glow-on` | off = nothing glows |
| `data-fx-polish-sounds="on \| off"` | `--fx-polish-sound-on` | off = nothing plays |

On an app's root: `data-fx-polish-off`, `-down`, `-up` list the pieces it turned, and `--fx-polish-app-<group>` is
the number of a group it turned.

## Adding a piece

A piece is a file of its own in this folder. It never edits `index.ts`, `tokens.ts` or `signals.ts`.

```ts
import { registerKeyframes, registerPiece } from './index';

registerKeyframes({ 'axf-polish-rise': '@keyframes axf-polish-rise{from{opacity:0;transform:translateY(calc(var(--fx-motion-travel) * var(--fx-motion-amount)))}}' });
registerPiece({
  name: 'motion.window-open',
  label: 'A window slides and fades open',
  tokens: ['--fx-motion-long', '--fx-motion-spring', '--fx-motion-travel', '--fx-motion-amount'],
  keyframes: ['axf-polish-rise'],
  css: ".x{animation:axf-polish-rise var(--fx-motion-long) var(--fx-motion-spring) both}[data-fx-polish-motion='off'] .x{animation:none}",
});
```

`registerPiece` refuses a piece that names a token outside the contract, sets a token, writes `@keyframes` in its
stylesheet or uses keyframes that are not in the set. `polishCss()` is every registered piece's stylesheet with the
keyframes they use, once. An edge light and a shadow share one `box-shadow`, the edge first:
`box-shadow: var(--fx-depth-card-edge), var(--fx-depth-card-shadow)`.

## Signals

`signal(kind, { userCaused })` with kind `window-open`, `window-close`, `switch`, `done`, `failed`, `notice` or
`removed`. `onSignal(handler)` listens and returns what stops it. A signal with no listener does nothing.
