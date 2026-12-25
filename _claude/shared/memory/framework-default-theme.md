# Framework default theme (snapshot)

Saved Dec 4 2026, 4:27 PM ET, on Brett's voice order. This is what was active in the Dev Console at that moment. It is the default theme every app uses (see plan `rules-every-build-reads`, rule 4).

No token was overridden at save time: every value below is the asset's own value.

## Active assets

- color-theme: `arctic-daylight`
- style-theme: `humanist`
- Other active slots at save time: layout `focus-top`, typography `compact`, density `compact`, sizing `compact`, style-package `amber-signature`, design-package `hub-default`, skin `amberx-house`, interface `amber`, icon-pack `amberx-outline`, theme-switch `fresh-day-night`.

## Color theme tokens (arctic-daylight, 16 of 16)

| id | token | value |
| --- | --- | --- |
| bg | --fx-bg | #f2f5f8 |
| surface | --fx-surface | #ffffff |
| surface2 | --fx-surface2 | #f7f9fb |
| surface3 | --fx-surface3 | #e8edf2 |
| text | --fx-text | #14202b |
| muted | --fx-muted | #5d6d7c |
| border | --fx-border | #d6dfe7 |
| accent | --fx-accent | #1567e6 |
| accentText | --fx-accent-text | #ffffff |
| accentSoft | --fx-accent-soft | rgba(21,103,230,0.10) |
| danger | --fx-danger | #ce2f38 |
| success | --fx-success | #177e4f |
| warning | --fx-warning | #966319 |
| info | --fx-info | #077994 |
| focus | --fx-focus | #1567e6 |
| shadow | --fx-shadow | rgba(20,40,70,0.12) |

## Style theme tokens (humanist, core 30 of 120)

| id | value |
| --- | --- |
| fontFamily | 'Source Sans 3', system-ui, -apple-system, 'Segoe UI', sans-serif |
| fontDisplay | 'Source Serif 4', system-ui, -apple-system, 'Segoe UI', sans-serif |
| fontMono | 'Source Code Pro', ui-monospace, 'SFMono-Regular', Menlo, monospace |
| fontSize | 15 |
| space | 9 |
| borderWidth | 1 |
| motion | 200 |
| blur | 10 |
| headingWeight | 600 |
| tracking | 0 |
| density | comfortable |
| radius.sm | 6 |
| radius.md | 10 |
| radius.lg | 14 |
| shadow.sm | 0 1px 3px var(--fx-shadow) |
| shadow.md | 0 8px 24px var(--fx-shadow) |
| shadow.lg | 0 20px 56px var(--fx-shadow) |
| wrapGroups | false |
| opacityDisabled | 0.4 |
| opacityMuted | 0.62 |
| opacityHover | 0.08 |
| opacityTint | 0.14 |
| opacityScrim | 0.5 |
| opacityGlass | 0.7 |
| opacityDialog | (not set) |
| opacitySettings | (not set) |
| opacityPanel | (not set) |
| opacityMenu | (not set) |
| opacityToolbar | (not set) |
| opacityBanner | (not set) |

## Grid and tab tokens (the other 90 of 120)

The 32 `grid.*` tokens and 58 `tabs.*` tokens were all at their registry default (value = default, none overridden). They are not copied here one by one; the token registry holds their defaults.

## Not settled yet

- arctic-daylight is a light color theme. The dark half of the default (rule 3: every app has light and dark) is not picked yet.
- This file is a written snapshot only. Nothing reads it yet, and it is not a Postgres table.
