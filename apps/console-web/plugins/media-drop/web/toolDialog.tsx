/**
 * Where every Media Drop tool's settings live: a framework dialog, opened by the tool's Configure button or its
 * Configure item on a right-click (long-press) menu. No slider, switch or other settings control sits on the Media
 * Drop screen itself: the screen says in one line how a tool is set up, and this dialog changes it.
 *
 *   ToolSettingsDialog       any tool of the Tools tab (dialog `media-drop.tool-settings`, props { tool: its id }).
 *                            The form is drawn from the settings the tool declares (media-tool@1: number, choice,
 *                            toggle, text), so a tool another plugin added gets the same dialog with no code of its
 *                            own, and a tool has no other way to put a setting in front of the user here.
 *
 * Two tools have a dialog of their own instead, with presets and a preview (captions.ts OWN_DIALOGS): Voice Clean's is
 * Configure voice cut (voicecutDialog.tsx; the Voice Cut screen's Configure button opens it too) and Captions' is
 * Configure captions (captionsDialog.tsx).
 *
 * A thin view of the one tools store, like the panels: every control here is also a console-control target under the
 * page (`view:media-drop/setting:mediadrop.tool-set-<key>`: state reads it, set changes it) while the dialog shows,
 * and the actions of the same names (index.tsx) change the same values with the dialog shut. Framework controls and
 * tokens only.
 */
import { useEffect, type ReactNode } from 'react';
import { Button, Chip, ControlScope, Note, SelectField, SkinScope, Slider, Switch, TextField, useControlTargets, useRuntime } from '@console/axf/react';
import { tools, useTools } from './api';
import { FOLDER, ID, VIEW_ID, slug, splitPath } from './core';
import { field, fieldTarget, runTool, type FieldSpec } from './commands';
import { acceptsLabel, toolBusy, type ToolSetting, type ToolValue } from './tools';

/** One declared setting, drawn from its kind. */
function SettingControl({ s, value, disabled }: { s: ToolSetting; value: ToolValue; disabled: boolean }) {
  const set = (v: unknown) => { tools.set(s.key, v); };
  if (s.kind === 'toggle') return <Switch label={s.label} checked={value === true} onChange={set} disabled={disabled} hint={s.description} />;
  if (s.kind === 'choice') return <SelectField label={s.label} value={String(value)} options={s.options ?? []} onChange={set} disabled={disabled} hint={s.description} />;
  if (s.kind === 'number' && s.min !== undefined && s.max !== undefined) {
    return (
      <div className="fx-stack fx-stack--sm">
        <Slider label={s.label} value={Number(value)} onChange={set} min={s.min} max={s.max} step={s.step ?? 1} unit={s.unit ?? ''} />
        {s.description && <p className="fx-small fx-muted axp-media-drop__tool-hint">{s.description}</p>}
      </div>
    );
  }
  return <TextField label={s.label} value={String(value)} onChange={set} disabled={disabled} hint={s.description} type={s.kind === 'number' ? 'number' : 'text'} />;
}

/** The dialog's frame: the plugin's skin scope, and the page's address in front of every target inside. */
function Frame({ children }: { children: ReactNode }) {
  return (
    <SkinScope kind="plugin" id={ID} className="axp-media-drop axp-media-drop__dialog">
      <ControlScope address={`view:${VIEW_ID}`}>
        <div className="fx-stack">{children}</div>
      </ControlScope>
    </SkinScope>
  );
}

export function ToolSettingsDialog({ tool: id, close }: { tool: string; close: () => void }) {
  const rt = useRuntime();
  const t = useTools();
  // the dialog sets up the tool it was opened for: that tool is the picked one while it shows
  useEffect(() => { if (id && t.loaded && t.tool !== id) tools.pick(id); }, [id, t.loaded, t.tool]);
  useEffect(() => { if (!tools.get().loaded) void tools.load(); }, []);
  const tool = t.tools.find((x) => x.id === (id || t.tool)) ?? null;
  const mine = !!tool && t.tool === tool.id;
  const busy = toolBusy(t.job);
  const file = splitPath(t.file);

  const fields: FieldSpec[] = tool && mine ? tool.settings.map((s) => field(`tool-set-${slug(s.key)}`, s.label, s.kind === 'toggle' ? 'toggle' : s.kind === 'choice' ? 'choice' : s.kind === 'number' ? 'number' : 'text', {
    get: () => t.values[s.key] ?? s.default, set: (v) => tools.set(s.key, v), disabled: () => busy, keywords: ['tools', 'configure', tool.name, s.key],
    ...(s.kind === 'choice' ? { options: () => (s.options ?? []).map((o) => o.value) } : {}), ...(s.min !== undefined ? { min: s.min } : {}), ...(s.max !== undefined ? { max: s.max } : {}), ...(s.step !== undefined ? { step: s.step } : {}),
  })) : [];

  return (
    <Frame>
      <ToolFields fields={fields} />
      {!t.loaded && <p className="fx-muted" aria-busy="true">Reading the tools…</p>}
      {t.loaded && !tool && <Note tone="warning">That tool is not here any more. The plugin that added it was switched off or uninstalled.</Note>}
      {tool && (
        <>
          <div className="fx-stack fx-stack--sm">
            <div className="fx-row fx-row--tight fx-row--wrap">
              <strong>{tool.name}</strong>
              <Chip>Takes {acceptsLabel(tool)}</Chip>
              {tool.owner !== FOLDER && <Chip tone="accent">Added by {tool.owner}</Chip>}
            </div>
            <p className="fx-small fx-muted axp-media-drop__tool-hint">These settings are for the next run of {tool.name}{file ? ` on ${file.name}` : ''}. The file itself is never changed.</p>
          </div>
          {t.error && <Note tone="danger">{t.error}</Note>}
          {busy && <Note tone="info">{t.job?.toolName ?? 'A tool'} is running. Its settings can be changed again when it is done.</Note>}
          {tool.settings.length ? (
            <div className="axp-media-drop__vc-sliders" data-axf-target="panel:media-drop.tool-settings">
              {mine && tool.settings.map((s) => <SettingControl key={s.key} s={s} value={t.values[s.key] ?? s.default} disabled={busy} />)}
            </div>
          ) : (
            <p className="fx-muted">{tool.name} has no settings: it runs as it is.</p>
          )}
          <div className="fx-row fx-row--tight fx-row--wrap axp-media-drop__dialog-foot">
            {tool.settings.length > 0 && <Button tone="quiet" icon="sliders" id="mediadrop-tool-defaults" disabled={busy || !t.moved} onClick={() => tools.reset()}>Tool defaults</Button>}
            {tool.runs && file && <Button icon="play" id="mediadrop-tool-dialog-run" aria-label={`Run ${tool.name} on ${file.name}`} disabled={busy} onClick={() => { close(); void runTool(rt); }}>Run on {file.name}</Button>}
            <Button tone="primary" icon="check" id="mediadrop-tool-dialog-done" onClick={close}>Done</Button>
          </div>
        </>
      )}
    </Frame>
  );
}

/** The settings as targets, registered inside the frame (so they carry the page's address). */
function ToolFields({ fields }: { fields: FieldSpec[] }) {
  useControlTargets(fields.map(fieldTarget), fields.map((f) => f.id).join('|'));
  return null;
}
