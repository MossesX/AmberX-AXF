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
export function styleSourceOf(style: string): { source: ControlStyleSource; target?: string } | null;
export function checkControlRegistry(input?: {
  exports?: string[]; cssClasses?: string[]; customizeTargets?: string[]; tokenFamilies?: string[]; kotlinControls?: string[];
}): string[];
