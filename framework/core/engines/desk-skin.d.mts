/** Types for desk-skin.mjs (desk-skin@1): the parts of the desktop a skin sets. */
export declare const DESK_SKIN_FRAME: 'desk-skin@1';
export declare const DESK_SKIN_FRAMEWORK: 'framework';
export declare const DESK_WALL_STYLES: readonly string[];
/** Every wallpaper on the list as a `background` value drawn from the look's tokens only. */
export declare const DESK_WALLS: Readonly<Record<string, string>>;
/** The wallpaper token of each side (`--fx-desk-wall`), naming that side's own wallpaper token. */
export declare const DESK_WALL_SIDE: Readonly<{ light: Readonly<Record<string, string>>; dark: Readonly<Record<string, string>> }>;
export interface DeskSkinPart { id: string; label: string; hint: string; fields: Record<string, readonly string[]> }
export declare const DESK_SKIN_PARTS: readonly DeskSkinPart[];
export declare const DESK_SKIN_PART_IDS: readonly string[];
export declare const DESK_SKIN_DEFAULTS: Readonly<Record<string, Readonly<Record<string, string>>>>;
type SkinLike = { id?: string; data?: Record<string, unknown> } | null | undefined;
export interface DeskSkinWorn { parts: Record<string, Record<string, string>>; from: Record<string, 'skin' | 'framework'> }
export declare function deskSkinParts(skin: SkinLike): DeskSkinWorn;
export interface DeskSkin extends DeskSkinWorn { $axf: 'desk-skin@1'; vars: Record<string, string>; attrs: Record<string, string> }
export declare function deskSkin(skin: SkinLike): DeskSkin;
export declare const DESK_SKIN_VARS: readonly string[];
export declare const DESK_SKIN_ATTRS: readonly string[];
export declare function parseColor(v: unknown): [number, number, number, number] | null;
export declare function contrast(fg: number[], bg: number[]): number;
export declare const DESK_SKIN_MIN: Readonly<{ text: number; control: number; tapPx: number }>;
export declare function deskSkinProblems(skin: SkinLike, ctx?: { themes?: { light?: { data?: { tokens?: Record<string, string> } } | null; dark?: { data?: { tokens?: Record<string, string> } } | null }; buttonHeightPx?: number; strict?: boolean }): string[];
export declare function deskSkinDistance(a: SkinLike, b: SkinLike): number;
