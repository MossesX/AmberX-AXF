# AmberX logos

Rendered from the AmberX logo pack in `framework/assets/logo-mark/` (`amberx.json` for the mark, `amberx-lockup.json` for the full lockup).

- `mark-light.svg`, `mark-dark.svg`: the gem; the X cut takes the page background of the scheme.
- `full-light.svg`, `full-dark.svg`: gem + "AmberX" name.

The in-app `Logo` component (`src/look/Logo.tsx`) draws the same paths inline with theme tokens, so it follows light/dark on its own. These files are for places outside the React tree (favicon, social cards).
