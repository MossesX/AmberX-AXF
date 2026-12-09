/*
 * The designer's editor registry: one editor per asset type, added by whoever builds it (the menu, toolbar, layout
 * and theme editors of this plugin, or another plugin). The shell draws the editor registered for the picked type
 * below its own fields and hands it the draft's data; a type with no editor yet shows the shell alone.
 */
import type { ComponentType } from 'react';

export interface DesignerEditorProps {
  type: string;
  id: string;
  label: string;
  /** The asset's `data` being designed. Editors treat it as immutable and answer with a new object. */
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

export interface DesignerEditor {
  /** The asset type this editor designs. */
  type: string;
  Editor: ComponentType<DesignerEditorProps>;
  /** The data a new asset of this type starts from. */
  initial?: () => Record<string, unknown>;
}

const editors = new Map<string, DesignerEditor>();
const listeners = new Set<() => void>();
let rev = 0;

/** Register (or replace) the editor of a type; returns the call that takes it out again. */
export function registerDesignerEditor(editor: DesignerEditor): () => void {
  editors.set(editor.type, editor);
  rev++;
  for (const l of listeners) l();
  return () => {
    if (editors.get(editor.type) !== editor) return;
    editors.delete(editor.type);
    rev++;
    for (const l of listeners) l();
  };
}

export const designerEditorOf = (type: string): DesignerEditor | undefined => editors.get(type);
export const designerEditorTypes = (): string[] => [...editors.keys()];
export const designerEditorsRev = (): number => rev;
export function subscribeDesignerEditors(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
