/*
 * The Asset Designer shell: pick an asset type, give the asset an id and a label, Save or Cancel. The per-type editor
 * registered for the picked type (editors.ts) is drawn below the fields.
 *
 * The draft lives in settings, one key per field (designerModel.ts → DRAFT_KEYS), so it follows the UI-editor rule:
 * last save wins per key, and the shell reloads it whenever it opens or comes back into focus (`useEditorSync`).
 * Everything the shell offers is reachable without the UI: the page state of `view:asset-designer` carries the draft
 * and its errors, and the toolbar handlers below set each field, save and cancel.
 *
 * Saving is the host's: `onSave` receives the checked draft. Without one, Save checks the draft and stores nothing.
 */
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Container, Note, SelectField, TextField, useEditorSync, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import assetTypes from '@console/axf/schemas/asset-types.json';
import {
  DESIGNER_VIEW, DRAFT_KEYS, designerTypes, draftErrors, draftOk, emptyDraft, readDraft, sameDraft, withLabel,
  type DesignerDraft, type DesignerTypeSpec,
} from './designerModel';
import { designerEditorOf, designerEditorsRev, subscribeDesignerEditors } from './editors';

const TYPE_SPECS = assetTypes.types as unknown as Record<string, DesignerTypeSpec | undefined>;
const ID_PATTERN: string = assetTypes.envelope.idPattern;

/** What Save hands over: the envelope fields the shell owns plus the editor's data. */
export interface DesignedAsset { type: string; id: string; name: string; data: Record<string, unknown> }

export interface DesignerProps {
  /** Stores the asset. Throw (or reject) with the reason to keep the draft open. */
  onSave?: (asset: DesignedAsset) => void | Promise<void>;
  /** Called after Cancel cleared the draft. */
  onCancel?: () => void;
  /** The types offered, in order; default the designer's own list. */
  covered?: readonly string[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function Designer({ onSave, onCancel, covered }: DesignerProps) {
  const rt = useRuntime();
  const types = useMemo(() => designerTypes(TYPE_SPECS, covered), [covered]);
  const load = useCallback(() => readDraft((k) => rt.settings.get(k), types), [rt, types]);
  const [draft, setDraft] = useState<DesignerDraft>(load);
  const [data, setData] = useState<Record<string, unknown>>(() => designerEditorOf(draft.type)?.initial?.() ?? {});
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  useSyncExternalStore(subscribeDesignerEditors, designerEditorsRev, designerEditorsRev);

  // UI-editor rule: on open, on focus and when another tab saved, show what settings hold now (paused while saving).
  useEditorSync({ enabled: !saving, onRefresh: () => setDraft((d) => { const now = load(); return sameDraft(d, now) ? d : now; }) });

  const current = useRef(draft);
  current.current = draft;
  const apply = useCallback((next: DesignerDraft) => {
    const was = current.current;
    for (const k of Object.keys(DRAFT_KEYS) as (keyof DesignerDraft)[]) if (was[k] !== next[k]) rt.settings.set(DRAFT_KEYS[k], next[k]);
    if (was.type !== next.type) setData(designerEditorOf(next.type)?.initial?.() ?? {});
    current.current = next;
    setDraft(next);
    setFailure('');
  }, [rt]);

  const errors = draftErrors(draft, types, ID_PATTERN);
  const ok = draftOk(errors);
  const shown = touched ? errors : {};
  const editor = designerEditorOf(draft.type);
  const typeLabel = types.find((t) => t.id === draft.type)?.label ?? 'asset';

  const save = useCallback(async () => {
    const d = load(); // the freshest draft: a field set through the API a moment ago counts
    const errs = draftErrors(d, types, ID_PATTERN);
    setTouched(true);
    if (!draftOk(errs)) return { saved: false, errors: errs };
    if (!onSave) {
      rt.toast('The draft checks out. Nothing was stored.', 'info', 'Asset designer');
      return { saved: false, errors: {}, draft: d };
    }
    setSaving(true);
    try {
      await onSave({ type: d.type, id: d.id, name: d.label.trim(), data });
      setFailure('');
      return { saved: true, draft: d };
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      setFailure(why);
      return { saved: false, error: why };
    } finally {
      setSaving(false);
    }
  }, [data, load, onSave, rt, types]);

  const cancel = useCallback(() => {
    apply({ type: draft.type, id: '', label: '' });
    setData(designerEditorOf(draft.type)?.initial?.() ?? {});
    setTouched(false);
    onCancel?.();
    return { cancelled: true };
  }, [apply, draft.type, onCancel]);

  usePublishPageState(DESIGNER_VIEW, {
    draft: { ...draft }, errors: { ...errors }, valid: ok, empty: emptyDraft(draft), busy: saving,
    types: types.map((t) => t.id), editor: !!editor, stores: !!onSave,
  });
  useToolbarHandlers(DESIGNER_VIEW, {
    'asset-designer.set-type': (args) => {
      const type = str(args.type ?? args.value);
      if (!types.some((t) => t.id === type)) return { ok: false, error: `Not a type the designer covers: ${type || '(none)'}`, types: types.map((t) => t.id) };
      apply({ ...load(), type });
      return { ok: true, type };
    },
    'asset-designer.set-id': (args) => { const d = { ...load(), id: str(args.id ?? args.value) }; apply(d); return { ok: true, id: d.id }; },
    'asset-designer.set-label': (args) => { const d = withLabel(load(), str(args.label ?? args.value)); apply(d); return { ok: true, label: d.label, id: d.id }; },
    'asset-designer.save': () => save(),
    'asset-designer.cancel': () => cancel(),
  });

  if (!types.length) return <Note tone="warning">No asset type the designer covers is registered in this app.</Note>;

  return (
    <div className="axp-asset-designer fx-stack fx-stack--lg" data-axf-target={`view:${DESIGNER_VIEW}`}>
      <Container title={`New ${typeLabel.toLowerCase()}`} icon="edit">
        <form className="fx-stack" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <SelectField
            label="Asset type" required value={draft.type} error={shown.type} disabled={saving}
            options={types.map((t) => ({ value: t.id, label: t.label }))}
            onChange={(type) => apply({ ...draft, type })}
          />
          <TextField
            label="Label" required value={draft.label} error={shown.label} disabled={saving}
            hint="The name people see when they pick this asset."
            onChange={(label) => apply(withLabel(draft, label))}
          />
          <TextField
            label="Id" required mono value={draft.id} error={shown.id} disabled={saving}
            hint="Lower-case letters, digits and dashes. It follows the label until you change it."
            onChange={(id) => apply({ ...draft, id })}
          />
          {failure && <Note tone="danger">{failure}</Note>}
          <div className="fx-row fx-row--end">
            <Button type="button" icon="x" disabled={saving || emptyDraft(draft)} onClick={() => cancel()}>Cancel</Button>
            <Button type="submit" tone="primary" icon="check" busy={saving} disabled={touched && !ok}>Save</Button>
          </div>
        </form>
      </Container>
      {editor && (
        <Container title={`${typeLabel} editor`} icon={types.find((t) => t.id === draft.type)?.icon}>
          <editor.Editor type={draft.type} id={draft.id} label={draft.label} data={data} onChange={setData} />
        </Container>
      )}
    </div>
  );
}
