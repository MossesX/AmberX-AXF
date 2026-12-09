/** Types for id-rules.mjs (named-asset@1). */

export type AssetTier = 'element' | 'parent';
export interface IdRuleSpecLike { idRule?: unknown; envelope?: { idPattern?: string }; types?: Record<string, unknown> }

export const NAMED_ASSET_CONTRACT: 'named-asset@1';
export const ASSET_TIERS: AssetTier[];
export const ID_RULE_MAX: number;
export const DEFAULT_ID_RULE: string;
export const ID_RULE_EXAMPLE: string;
export const DEFAULT_TIERS: Record<string, AssetTier>;

export function idRuleOf(spec: IdRuleSpecLike): string;
export function isNamespacedId(spec: IdRuleSpecLike, id: unknown): boolean;
export function isBareId(spec: IdRuleSpecLike, id: unknown): boolean;
export function idErrors(spec: IdRuleSpecLike, id: unknown): string[];
export function idParts(spec: IdRuleSpecLike, id: unknown): { ns: string; type: string; name: string } | null;
export function idName(spec: IdRuleSpecLike, id: unknown): string;
export function idTypeErrors(spec: IdRuleSpecLike, type: unknown, id: unknown): string[];
export function idWarnings(spec: IdRuleSpecLike, id: unknown): string[];
export function tierOf(spec: IdRuleSpecLike, type: unknown): AssetTier | null;
