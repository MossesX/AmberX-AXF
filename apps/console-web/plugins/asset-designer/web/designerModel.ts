/*
 * The Asset Designer's shell model: which asset types it covers, the draft it edits (type, id, label) and the checks
 * on that draft. Pure functions over what the caller hands in (the type registry, a settings reader), so the same
 * rules run in the view, the toolbar handlers and the tests.
 */

/** The view id of the designer (console-control address `view:asset-designer`, page state, toolbar handlers). */
export const DESIGNER_VIEW = 'asset-designer';

/**
 * The asset types the designer covers, in picker order. A type is offered only while `asset-types.json` registers it
 * and it is not attachable, so a type that lands later (drawer) appears the moment the registry has it.
 */
export const DESIGNER_TYPES = ['nav-menu', 'drawer', 'app-menu', 'context-menu', 'toolbar', 'layout', 'style-theme', 'color-theme'] as const;

export interface DesignerTypeSpec { label: string; group?: string; icon?: string; attachable?: boolean }
export interface DesignerTypeOption { id: string; label: string; group: string; icon: string }

/** The covered types the registry knows, attachables left out. `covered` is open: an add-on may pass a longer list. */
export function designerTypes(specs: Record<string, DesignerTypeSpec | undefined>, covered: readonly string[] = DESIGNER_TYPES): DesignerTypeOption[] {
  const out: DesignerTypeOption[] = [];
  for (const id of covered) {
    const s = specs[id];
    if (!s || s.attachable === true || out.some((o) => o.id === id)) continue;
    out.push({ id, label: s.label, group: s.group ?? '', icon: s.icon ?? 'box' });
  }
  return out;
}

/** What the shell edits. The asset's `name` is the label; its `data` belongs to the per-type editor. */
export interface DesignerDraft { type: string; id: string; label: string }

/** Where the draft lives in settings (one key per field: last save wins per key, fresh on focus). */
export const DRAFT_KEYS: Record<keyof DesignerDraft, string> = {
  type: 'asset-designer.draft.type',
  id: 'asset-designer.draft.id',
  label: 'asset-designer.draft.label',
};

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The draft as settings hold it now; an unknown or uncovered type falls back to the first covered one. */
export function readDraft(get: (key: string) => unknown, types: readonly DesignerTypeOption[]): DesignerDraft {
  const type = text(get(DRAFT_KEYS.type));
  return {
    type: types.some((t) => t.id === type) ? type : types[0]?.id ?? '',
    id: text(get(DRAFT_KEYS.id)),
    label: text(get(DRAFT_KEYS.label)),
  };
}

export const sameDraft = (a: DesignerDraft, b: DesignerDraft): boolean => a.type === b.type && a.id === b.id && a.label === b.label;
export const emptyDraft = (d: DesignerDraft): boolean => !d.id && !d.label;

/** An asset id made from a label: lower case, dashes, at most 48 characters, never starting with a dash. */
export function slugId(label: string): string {
  return label.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 48).replace(/-+$/, '');
}

/** A new label; the id follows it while it is still empty or still the one made from the previous label. */
export function withLabel(d: DesignerDraft, label: string): DesignerDraft {
  const follows = !d.id || d.id === slugId(d.label);
  return { ...d, label, id: follows ? slugId(label) : d.id };
}

export type DraftErrors = Partial<Record<keyof DesignerDraft, string>>;

/** What stops this draft from being saved, per field. `idPattern` is the envelope's (`asset-types.json`). */
export function draftErrors(d: DesignerDraft, types: readonly DesignerTypeOption[], idPattern: string): DraftErrors {
  const errors: DraftErrors = {};
  if (!types.some((t) => t.id === d.type)) errors.type = 'Pick an asset type.';
  if (!d.id) errors.id = 'Give it an id.';
  else if (!new RegExp(idPattern).test(d.id)) errors.id = 'Use 2 to 48 lower-case letters, digits or dashes, starting with a letter or digit.';
  if (!d.label.trim()) errors.label = 'Give it a label.';
  return errors;
}

export const draftOk = (errors: DraftErrors): boolean => Object.keys(errors).length === 0;
