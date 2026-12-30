/** Types for control-registry.mjs (control-registry@1). */

export const CONTROL_REGISTRY_CONTRACT: 'control-registry@1';
export type ControlStyleSource = 'customize' | 'tokens' | 'theme';
export type ControlGroup = 'text' | 'action' | 'input' | 'layout' | 'data' | 'chrome' | 'overlay' | 'feedback';
export const CONTROL_STYLE_SOURCES: readonly ControlStyleSource[];
export const CONTROL_GROUPS: readonly ControlGroup[];

export interface ControlElement {
  kind: string;
  group: ControlGroup;
  label: string;
  web: { component: string; className: string };
  /** Compose twin in axf-ui, or null while it is a deferred gap. */
  kotlin: string | null;
  /** `customize:<target>` | `tokens:<family>` | `theme`. */
  style: string;
  /** Raw tags / `role=<role>` the control replaces. */
  replaces: readonly string[];
}

export const CONTROL_ELEMENTS: readonly ControlElement[];
export const RAW_ELEMENT_CONTROLS: Readonly<Record<string, string>>;
export function controlElement(kind: string): ControlElement | null;
export function controlForRaw(tagOrRole: string, type?: string): ControlElement | null;
/** Control kinds whose every use is an asset of its own → the asset map (asset-map@1) it is registered in. */
export const CONTROL_ASSET_MAPS: Readonly<Record<string, string>>;
export const CONTROL_OWN_ASSETS: readonly string[];
export function controlAssetMap(kind: string): string | null;
export function isPartControl(kind: string): boolean;
export function styleSourceOf(style: string): { source: ControlStyleSource; target?: string } | null;
export function checkControlRegistry(input?: {
  exports?: string[]; cssClasses?: string[]; customizeTargets?: string[]; tokenFamilies?: string[]; kotlinControls?: string[]; mapTypes?: string[];
}): string[];
