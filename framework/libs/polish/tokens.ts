/**
 * lib-polish: the ONE token contract (polish@1). Every token the motions, the depth and glow, the loading looks and
 * the sounds use is named here, with its middle value for light and for dark; the pieces beside this file use these
 * and never add one. The table itself lives in the engine (framework/core/engines/polish.mjs), next to the other
 * engines the look is compiled from, so the look carries the tokens for every app and the token registry lists them.
 *
 * | Group   | Tokens |
 * | ---     | --- |
 * | motion  | `--fx-motion-short` `-medium` `-long` (never over POLISH_MAX_MS) · `--fx-motion-spring` (an easing curve) · `--fx-motion-travel` · `--fx-motion-press` · `--fx-motion-scale` · `--fx-motion-scale-hover` · `--fx-motion-stagger` |
 * | depth   | `--fx-depth-<page|card|raised|menu|window>-shadow` `-edge` `-bg` · `--fx-depth-lift` · `--fx-depth-sink` |
 * | glow    | `--fx-glow-size` · `--fx-glow-<focus|picked|running|new>` (how strong, 0 … 1) and `-color` |
 * | loading | `--fx-skeleton-bg` `-shine-color` `-radius` `-motion` (the loading placeholder's own) · `--fx-skeleton-angle` `-delay` `-blur` |
 * | sound   | `--fx-sound-set` (default "middle") · `--fx-sound-volume` |
 * | overall | `--fx-polish-level`: the skin's loudness, calm to loud |
 *
 * A piece multiplies its effect by its group's amount: `--fx-motion-amount`, `--fx-depth-amount`, `--fx-glow-amount`,
 * `--fx-skeleton-amount`, `--fx-sound-amount` (skin × app × person, 0 where the person switched the group off):
 *
 *   transform: translateY(calc(var(--fx-motion-travel) * var(--fx-motion-amount)));
 *   box-shadow: var(--fx-depth-card-edge), var(--fx-depth-card-shadow);
 *
 * An edge light and a shadow share one `box-shadow` (the edge first). The times are used as they are.
 */
export {
  POLISH_FRAME, POLISH_GROUPS, POLISH_MAX_MS, POLISH_SOUND_SET, POLISH_LEVELS, POLISH_LEVEL_IDS, POLISH_MIDDLE, POLISH_TURNS, POLISH_TURN_IDS, POLISH_SWITCHES,
  POLISH_CHOICES, POLISH_TOKENS, POLISH_TOKEN_IDS, POLISH_LEVEL_VAR, POLISH_PERSON_VARS, POLISH_APP_VARS, POLISH_AMOUNT_VARS, POLISH_AMOUNTS, POLISH_VARS, POLISH_ATTRS, POLISH_TURN_ATTRS,
  POLISH_MANIFEST_KEY, POLISH_PIECE_NAME,
  levelAt, polishValueOk, polishCss, polishValues, polishVars, polishSkin, polishProblems,
  pieceGroup, manifestPolishProblems, manifestPolish, pieceTurn, polishScope, polishRoot, pieceAmount,
} from '../../core/engines/polish.mjs';
export type {
  PolishGroup, PolishLevel, PolishLevelId, PolishTurn, PolishScheme, PolishKind, PolishValue, PolishToken, PolishValues, PolishSkin, PolishTurns, PolishScope, PolishPerson, PolishRoot,
} from '../../core/engines/polish.mjs';

import { POLISH_TOKENS, type PolishGroup, type PolishToken } from '../../core/engines/polish.mjs';

/** The token of this name, or null: how a piece is held to the contract. */
export const polishToken = (id: string): PolishToken | null => POLISH_TOKENS.find((t) => t.id === id) ?? null;
/** The tokens of one group, in the contract's order. */
export const tokensOf = (group: PolishGroup): PolishToken[] => POLISH_TOKENS.filter((t) => t.group === group);
