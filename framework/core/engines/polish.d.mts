/** Types for polish.mjs (polish@1): the token contract of the polish library and the framework's one keyframe set. */
export declare const POLISH_FRAME: 'polish@1';
export type PolishGroup = 'motion' | 'depth' | 'glow' | 'loading' | 'sound';
export declare const POLISH_GROUPS: readonly PolishGroup[];
export declare const POLISH_MAX_MS: number;
export declare const POLISH_SOUND_SET: 'middle';
export type PolishLevelId = 'calm' | 'soft' | 'middle' | 'lively' | 'loud';
export interface PolishLevel { id: PolishLevelId; label: string; k: number }
export declare const POLISH_LEVELS: readonly PolishLevel[];
export declare const POLISH_LEVEL_IDS: readonly PolishLevelId[];
export declare const POLISH_MIDDLE: 'middle';
export type PolishTurn = 'off' | 'down' | 'normal' | 'up';
export declare const POLISH_TURNS: Readonly<Record<PolishTurn, number>>;
export declare const POLISH_TURN_IDS: readonly PolishTurn[];
export declare const POLISH_SWITCHES: readonly ['motion', 'glow', 'sounds'];

export declare const POLISH_KEYFRAMES: Readonly<Record<string, string>>;
export declare const POLISH_KEYFRAME_NAMES: readonly string[];
export declare function keyframesCss(names?: readonly string[]): string;
export declare function keyframesOf(prefix: string): string[];

export type PolishScheme = 'light' | 'dark';
export type PolishKind = 'ms' | 'space' | 'number' | 'spring' | 'deg' | 'choice' | 'word';
export type PolishValue = number | string;
export interface PolishToken {
  /** the `--fx-*` variable */
  id: string;
  group: PolishGroup;
  /** the field of `data.polish.<group>` a skin sets it with */
  key: string;
  kind: PolishKind;
  /** the value of a skin that says nothing, for each side */
  middle: Readonly<Record<PolishScheme, PolishValue>>;
  label: string;
  min?: number;
  max?: number;
  /** the list in POLISH_CHOICES a `choice` picks from */
  choices?: string;
  /** a time that is not a one-off motion (a loop, a wait), so not held to POLISH_MAX_MS */
  loop?: boolean;
}
export declare const POLISH_CHOICES: Readonly<Record<string, Readonly<Record<string, string>>>>;
export declare const POLISH_TOKENS: readonly PolishToken[];
export declare const POLISH_TOKEN_IDS: readonly string[];
export declare const POLISH_LEVEL_VAR: '--fx-polish-level';
export declare const POLISH_PERSON_VARS: Readonly<{ level: string; motion: string; glow: string; sounds: string }>;
export declare const POLISH_APP_VARS: Readonly<Record<PolishGroup, string>>;
export declare const POLISH_AMOUNT_VARS: Readonly<Record<PolishGroup, string>>;
export declare const POLISH_AMOUNTS: Readonly<Record<string, string>>;
export declare const POLISH_VARS: readonly string[];
export declare const POLISH_ATTRS: Readonly<{ level: string; motion: string; glow: string; sounds: string }>;
export declare const POLISH_TURN_ATTRS: Readonly<{ off: string; down: string; up: string }>;

type SkinLike = { id?: string; data?: Record<string, unknown>; polish?: unknown } | null | undefined;
export declare function polishValueOk(tok: PolishToken, v: unknown): boolean;
export declare function polishCss(tok: PolishToken, v: PolishValue): string;
export declare function levelAt(n: number): PolishLevel;
export interface PolishValues { scheme: PolishScheme; level: PolishLevelId; k: number; values: Record<string, PolishValue>; from: Record<string, 'skin' | 'middle'> }
export declare function polishValues(skin?: SkinLike, scheme?: PolishScheme): PolishValues;
export declare function polishVars(skin?: SkinLike, scheme?: PolishScheme): Record<string, string>;
export interface PolishSkin { $axf: 'polish@1'; level: PolishLevelId; base: Record<string, string>; light: Record<string, string>; dark: Record<string, string> }
export declare function polishSkin(skin?: SkinLike): PolishSkin;
export declare function polishProblems(skin: SkinLike): string[];

export declare const POLISH_MANIFEST_KEY: 'polish';
export declare const POLISH_PIECE_NAME: RegExp;
export declare function pieceGroup(name: string): PolishGroup | null;
export declare function manifestPolishProblems(raw: unknown, pieces?: readonly string[] | null): string[];
export interface PolishTurns { groups: Record<PolishGroup, number>; pieces: Record<string, PolishTurn> }
export declare function manifestPolish(manifest: unknown, pieces?: readonly string[] | null): PolishTurns;
export declare function pieceTurn(turns: PolishTurns | null | undefined, name: string): number;
export interface PolishScope { turns: PolishTurns; vars: Record<string, string>; attrs: Record<string, string> }
export declare function polishScope(manifest: unknown, pieces?: readonly string[] | null): PolishScope;

export interface PolishPerson { level?: PolishLevelId | number; motion?: boolean | 'on' | 'off'; glow?: boolean | 'on' | 'off'; sounds?: boolean | 'on' | 'off' }
export interface PolishRoot { level: PolishLevelId; motion: boolean; glow: boolean; sounds: boolean; attrs: Record<string, string>; vars: Record<string, string> }
export declare function polishRoot(o?: PolishPerson): PolishRoot;
export declare function pieceAmount(name: string, o?: { skin?: SkinLike; manifest?: unknown; person?: PolishPerson; pieces?: readonly string[] | null }): number;
