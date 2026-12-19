/**
 * Configure voice cut: the dialog every setting of the voice clean-up and the cut lives in (dialog
 * `media-drop.voice-cut-settings`), opened by Configure voice cut… on the Tools tab, on the Voice Cut screen and on
 * every file's right-click (long-press) menu. Nothing of it sits on the Media Drop screen.
 *
 *   presets    load, save, rename, delete, make the default (PresetBar; the one preset store, voiceclean.ts)
 *   waveform   open from the start (the settings below it are the ones that start closed): the clip's loudness over time with the parts a run keeps: Find voice listens, every detection setting
 *              plans again at once, and each part is switched off with a tap or moved by dragging an edge; what shows
 *              is what the run keeps. 30 seconds of the result plays here before anything is saved
 *   sections   every setting the tool declares, in collapsible groups that start closed (voiceclean.ts SECTIONS);
 *              each is already at a default that works, so Run works at once
 *   foot       Reset to default, Run on this file, Save (the settings stay for the next run)
 *
 * The frame, the preset bar, the groups and the foot are shared with Configure captions (captionsDialog.tsx). Thin
 * views of the one tools store, like the Tools tab: every control is a console-control target under the page
 * (`view:media-drop/setting:mediadrop.tool-set-<key>`: state reads it, set changes it) while the dialog shows, whether
 * its group is open or not, and the actions of the same names (index.tsx) change the same values with the dialog
 * shut. Framework controls and tokens only.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Button, Chip, Container, ControlScope, Meter, Note, SelectField, SkinScope, Slider, Switch, TextField, useControlTargets, useRuntime } from '@console/axf/react';
import { listedFiles, tools, useTools, voiceClean } from './api';
import { FOLDER, ID, VIEW_ID, clampChoice, filePath, formatBytes, slug, splitPath } from './core';
import { field, fieldTarget, findParts, previewVoiceCut, runTool, togglePart, type FieldSpec } from './commands';
import { acceptsLabel, takes, toolBusy, type MediaTool, type ToolSetting, type ToolValue, type ToolsState } from './tools';
import { CUSTOM, DETECTION_KEYS, PRESET_KEY, SAVE_KEY, SECTIONS, SECTIONS_KEY, TOOL_ID, changed, clock, grouped, type SettingSection, type VoiceClean } from './voiceclean';
import { useVoiceCutSetup, voiceCut, voiceCutSetup } from './voicecut';

/** a number whose range is wider than this many steps is typed, not dragged */
const SLIDER_STEPS = 240;

/** A number that is typed: what is in the field is kept while it is not a number yet (a lone minus, "0."). */
function NumberField({ s, value, disabled }: { s: ToolSetting; value: number; disabled: boolean }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft((d) => (Number(d) === value && d.trim() !== '' ? d : String(value))); }, [value]);
  const range = s.min !== undefined && s.max !== undefined ? `${s.min} to ${s.max}${s.unit ?? ''}. ` : '';
  return <TextField label={s.label} type="number" value={draft} disabled={disabled} hint={`${range}${s.description ?? ''}`} onChange={(v) => { setDraft(v); if (v.trim() !== '') tools.set(s.key, v); }} />;
}

/** One declared setting, drawn from its kind. */
export function SettingControl({ s, value, disabled }: { s: ToolSetting; value: ToolValue; disabled: boolean }) {
  const set = (v: unknown) => { tools.set(s.key, v); };
  if (s.kind === 'toggle') return <Switch label={s.label} checked={value === true} onChange={set} disabled={disabled} hint={s.description} />;
  if (s.kind === 'choice') return <SelectField label={s.label} value={String(value)} options={s.options ?? []} onChange={set} disabled={disabled} hint={s.description} />;
  if (s.kind === 'number' && s.min !== undefined && s.max !== undefined && (s.max - s.min) / (s.step ?? 1) <= SLIDER_STEPS) {
    return (
      <div className="fx-stack fx-stack--sm">
        <Slider label={s.label} value={Number(value)} onChange={set} min={s.min} max={s.max} step={s.step ?? 1} unit={s.unit ?? ''} />
        {s.description && <p className="fx-small fx-muted axp-media-drop__tool-hint">{s.description}</p>}
      </div>
    );
  }
  if (s.kind === 'number') return <NumberField s={s} value={Number(value)} disabled={disabled} />;
  return <TextField label={s.label} value={String(value)} onChange={set} disabled={disabled} hint={s.description} />;
}

/** The dialog's frame: the plugin's skin scope, and the page's address in front of every target inside. */
export function Frame({ children }: { children: ReactNode }) {
  return (
    <SkinScope kind="plugin" id={ID} className="axp-media-drop axp-media-drop__dialog">
      <ControlScope address={`view:${VIEW_ID}`}>
        <div className="fx-stack">{children}</div>
      </ControlScope>
    </SkinScope>
  );
}

/** Fields as targets, registered inside the frame (so they carry the page's address). */
export function Targets({ fields }: { fields: FieldSpec[] }) {
  useControlTargets(fields.map(fieldTarget), fields.map((f) => f.id).join('|'));
  return null;
}

export interface ToolDialogState { t: ToolsState; tool: MediaTool | null; mine: boolean; busy: boolean; file: { folder: string; name: string } | null; values: Record<string, ToolValue> }

/** The tool a dialog sets up: it is the picked one while the dialog shows, and its settings are the tools store's. */
export function useToolDialog(id: string): ToolDialogState {
  const t = useTools();
  useEffect(() => { if (t.loaded && t.tool !== id && t.tools.some((x) => x.id === id) && !toolBusy(t.job)) tools.pick(id); }, [id, t.loaded, t.tool, t.tools, t.job]);
  useEffect(() => { if (!tools.get().loaded) void tools.load(); }, []);
  const tool = t.tools.find((x) => x.id === id) ?? null;
  const mine = !!tool && t.tool === tool.id;
  return { t, tool, mine, busy: toolBusy(t.job), file: splitPath(t.file), values: mine ? t.values : {} };
}

/** Every setting of the tool as a target (`setting:mediadrop.tool-set-<key>`), whether its group is open or not. */
export function settingFields(d: ToolDialogState, words: string[]): FieldSpec[] {
  const { tool, mine, t, busy } = d;
  if (!tool || !mine) return [];
  return tool.settings.map((s) => field(`tool-set-${slug(s.key)}`, s.label, s.kind === 'toggle' ? 'toggle' : s.kind === 'choice' ? 'choice' : s.kind === 'number' ? 'number' : 'text', {
    get: () => t.values[s.key] ?? s.default, set: (v) => tools.set(s.key, v), disabled: () => busy, keywords: ['configure', tool.name, s.key, ...words],
    ...(s.kind === 'choice' ? { options: () => (s.options ?? []).map((o) => o.value) } : {}), ...(s.min !== undefined ? { min: s.min } : {}), ...(s.max !== undefined ? { max: s.max } : {}), ...(s.step !== undefined ? { step: s.step } : {}),
  }));
}

/** What the dialog is for and the file it runs on: any file of the page's list that the tool takes can be picked here. */
export function Head({ d, what }: { d: ToolDialogState; what: string }) {
  const { tool, t, busy } = d;
  const files = useMemo(() => (tool ? listedFiles().filter((f) => takes(tool, f)) : []), [tool, t.file]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!tool) return null;
  const paths = files.map((f) => filePath(f.folder, f.name));
  const options = [...(t.file && !paths.includes(t.file) ? [{ value: t.file, label: t.file }] : []), ...files.map((f) => ({ value: filePath(f.folder, f.name), label: `${f.name} · ${f.folder} · ${formatBytes(f.size)}` }))];
  return (
    <div className="fx-stack fx-stack--sm">
      <p className="fx-small fx-muted axp-media-drop__tool-hint">{what} Every setting already has a default that works: open a section only for what you want to change. The file itself is never changed.</p>
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Chip>Takes {acceptsLabel(tool)}</Chip>
        {tool.owner !== FOLDER && <Chip tone="accent">Added by {tool.owner}</Chip>}
      </div>
      {options.length > 0
        ? <SelectField label="File" value={t.file} empty="Pick a file" options={options} onChange={(path) => tools.setFile(path)} disabled={busy} />
        : <Note tone="info">No file in the list that {tool.name} takes ({acceptsLabel(tool)}). The settings can still be set up and saved.</Note>}
      {t.error && <Note tone="danger">{t.error}</Note>}
      {busy && <Note tone="info">{t.job?.toolName ?? 'A tool'} is running. Its settings can be changed again when it is done.</Note>}
    </div>
  );
}

/** Presets: pick one to load it, keep the settings as they stand under a name, rename, delete, make one the default. */
export function PresetBar({ book, d, id }: { book: VoiceClean; d: ToolDialogState; id: string }) {
  const rt = useRuntime();
  const [naming, setNaming] = useState<'' | 'save' | 'rename'>('');
  const [name, setName] = useState('');
  const [working, setWorking] = useState(false);
  useEffect(() => { void book.refresh(); }, [book]);
  const { tool, busy, values } = d;
  const rows = book.presets();
  const picked = String(values[PRESET_KEY] ?? CUSTOM);
  const row = rows.find((p) => p.name === picked) ?? null;
  const first = rows.find((p) => p.default) ?? null;
  const act = (run: () => Promise<{ ok: boolean; message: string }>) => {
    setWorking(true);
    void run().then((said) => { rt.toast(said.message, said.ok ? 'success' : 'warning', tool?.name ?? 'Presets'); if (said.ok) { setNaming(''); setName(''); } }).finally(() => setWorking(false));
  };
  const off = busy || working;
  // the name field while it shows: `setting:mediadrop.<id>-preset-name`
  const label = naming === 'rename' ? `New name for ${picked}` : 'Preset name';
  return (
    <div className="fx-stack fx-stack--sm" data-axf-target={`panel:media-drop.${id}-presets`}>
      <Targets fields={naming ? [field(`${id}-preset-name`, label, 'text', { get: () => name, set: (v) => setName(v), disabled: () => off, keywords: ['preset', 'save', 'rename'] })] : []} />
      <SelectField label="Preset" value={picked} disabled={off} onChange={(v) => { tools.set(PRESET_KEY, v); }}
        options={[{ value: CUSTOM, label: 'Custom (the settings as they stand)' }, ...rows.map((p) => ({ value: p.name, label: p.default ? `${p.name} (default)` : p.name }))]}
        hint={first ? `Starts from ${first.name}. Picking a preset loads it; moving a setting afterwards makes it Custom.` : 'Picking a preset loads it; moving a setting afterwards makes it Custom.'} />
      {naming ? (
        <div className="fx-row fx-row--tight fx-row--wrap axp-media-drop__newfolder">
          <TextField label={label} value={name} onChange={setName} disabled={off} placeholder="Podcast" autoFocus />
          <Button size="sm" tone="primary" icon="check" id={`mediadrop-preset-keep-${id}`} busy={working} disabled={off || !name.trim()} onClick={() => act(() => (naming === 'rename' ? book.rename(picked, name) : book.save(name)))}>{naming === 'rename' ? 'Rename' : 'Save preset'}</Button>
          <Button size="sm" id={`mediadrop-preset-cancel-${id}`} disabled={working} onClick={() => { setNaming(''); setName(''); }}>Cancel</Button>
        </div>
      ) : (
        <div className="fx-row fx-row--tight fx-row--wrap">
          <Button size="sm" icon="plus" id={`mediadrop-preset-save-${id}`} disabled={off} onClick={() => { setName(row ? row.name : ''); setNaming('save'); }}>Save as preset…</Button>
          {row && <Button size="sm" icon="edit" id={`mediadrop-preset-rename-${id}`} disabled={off} onClick={() => { setName(row.name); setNaming('rename'); }}>Rename</Button>}
          {row && !row.default && <Button size="sm" icon="check" id={`mediadrop-preset-default-${id}`} disabled={off} onClick={() => act(() => book.setDefault(row.name))}>Set as default</Button>}
          {first && (!row || row.default) && <Button size="sm" icon="x" id={`mediadrop-preset-no-default-${id}`} disabled={off} onClick={() => act(() => book.setDefault(''))}>No default</Button>}
          {row && <Button size="sm" tone="danger" icon="trash" id={`mediadrop-preset-delete-${id}`} disabled={off} confirm={`Delete the preset ${row.name}? It can't be brought back.`} onClick={() => act(() => book.remove(row.name))}>Delete</Button>}
        </div>
      )}
    </div>
  );
}

/** The tool's settings in their groups: each a collapsible container that starts closed and says how many of its settings were changed. */
export function Sections({ d, sections, id, skip = [] }: { d: ToolDialogState; sections: SettingSection[]; id: string; skip?: string[] }) {
  const { tool, mine, busy, values } = d;
  if (!tool || !mine) return null;
  return (
    <>
      {grouped(tool, sections).map((g) => {
        const shown = g.settings.filter((s) => !skip.includes(s.key));
        const n = changed(g.settings, values);
        return (
          <div key={g.id} data-axf-target={`panel:media-drop.${id}-${g.id}`}>
            <Container title={g.title} icon={g.icon} collapsible defaultOpen={false} actions={n ? <Chip tone="accent">{n} changed</Chip> : undefined}>
              <div className="axp-media-drop__vc-sliders">
                {shown.map((s) => <SettingControl key={s.key} s={s} value={values[s.key] ?? s.default} disabled={busy} />)}
              </div>
            </Container>
          </div>
        );
      })}
    </>
  );
}

/** Reset to default, Run on this file, Save. */
export function Foot({ d, id, close }: { d: ToolDialogState; id: string; close: () => void }) {
  const rt = useRuntime();
  const { tool, t, busy, file } = d;
  if (!tool) return null;
  return (
    <div className="fx-row fx-row--tight fx-row--wrap axp-media-drop__dialog-foot">
      <Button tone="quiet" icon="sliders" id={`mediadrop-dialog-defaults-${id}`} disabled={busy || !t.moved} onClick={() => tools.reset()}>Reset to default</Button>
      {tool.runs && <Button icon="play" id={`mediadrop-dialog-run-${id}`} aria-label={file ? `Run ${tool.name} on ${file.name}` : `Run ${tool.name}: pick a file first`} disabled={busy || !file} onClick={() => { close(); void runTool(rt); }}>{file ? `Run on ${file.name}` : 'Run on this file'}</Button>}
      <Button tone="primary" icon="check" id={`mediadrop-dialog-save-${id}`} onClick={close}>Save</Button>
    </div>
  );
}

/* ---------- the waveform: the parts a run keeps, and 30 seconds of the result ---------- */

function Waveform({ d }: { d: ToolDialogState }) {
  const rt = useRuntime();
  const w = useVoiceCutSetup();
  const toggle = (n: number) => { togglePart(rt, n); };
  const { values, busy, file } = d;
  const bar = useRef<HTMLDivElement | null>(null);
  const settings = useMemo(() => Object.fromEntries(Object.entries(values).filter(([k]) => k !== PRESET_KEY && k !== SAVE_KEY)), [values]);

  // a detection setting moved: the parts are planned again (unless one was edited by hand)
  const detection = DETECTION_KEYS.map((k) => String(values[k])).join('|');
  useEffect(() => { if (d.mine && w.heard && !w.edited) void voiceCutSetup.replan(settings); }, [detection]); // eslint-disable-line react-hooks/exhaustive-deps

  const at = (e: PointerEvent): number => {
    const r = bar.current?.getBoundingClientRect();
    return r && r.width > 0 ? ((e.clientX - r.left) / r.width) * w.duration : 0;
  };
  const grip = (n: number, edge: 'start' | 'end') => ({
    onPointerDown: (e: PointerEvent<HTMLSpanElement>) => { e.stopPropagation(); e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); },
    onPointerMove: (e: PointerEvent<HTMLSpanElement>) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) voiceCutSetup.move(n, edge, at(e), false); },
    onPointerUp: (e: PointerEvent<HTMLSpanElement>) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) { e.currentTarget.releasePointerCapture(e.pointerId); voiceCutSetup.move(n, edge, at(e), true); } },
    onClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
  });

  const pct = (seconds: number) => (w.duration > 0 ? `${Math.min(100, Math.max(0, (seconds / w.duration) * 100))}%` : '0%');
  const kept = w.parts.filter((p) => p.on).reduce((sum, p) => sum + (p.end - p.start), 0);
  const job = w.preview;
  const previewing = !!job && (job.phase === 'queued' || job.phase === 'running');
  const cutting = values.cutGaps === true;
  // the wave as one shape: a column per stretch of the clip, as tall as it is loud
  const shape = useMemo(() => w.peaks.map((v, i) => `M${i} ${50 - v * 48}V${50 + v * 48}`).join(''), [w.peaks]);

  if (!file) return <p className="fx-muted">Pick a file to see its sound, the parts a run keeps and 30 seconds of the result.</p>;
  return (
    <div className="fx-stack fx-stack--sm">
      {w.error && <Note tone="danger">{w.error}</Note>}
      {/* a picture of the clip for a finger or a mouse (tap a part, drag an edge); the Part buttons under it do the same by name */}
      <div ref={bar} className="axp-media-drop__wave" role="img" aria-label={`The sound of ${file.name} with the parts a run keeps`}>
        {w.peaks.length > 0 && <svg className="axp-media-drop__wave-shape" viewBox={`0 0 ${w.peaks.length} 100`} preserveAspectRatio="none" aria-hidden="true"><path d={shape} /></svg>}
        {w.parts.map((p, i) => (
          <span key={i} className={`axp-media-drop__wave-part${p.on ? ' is-on' : ''}`} style={{ left: pct(p.start), width: pct(p.end - p.start) }} aria-hidden="true" onClick={() => !busy && toggle(i + 1)}>
            {p.on && !busy && <span className="axp-media-drop__wave-grip is-start" {...grip(i + 1, 'start')} />}
            {p.on && !busy && <span className="axp-media-drop__wave-grip is-end" {...grip(i + 1, 'end')} />}
          </span>
        ))}
      </div>
      <p className="fx-small fx-muted axp-media-drop__tool-hint" aria-live="polite">
        {w.finding ? `${w.message || 'Listening for voice'} · ${Math.round(w.progress * 100)}%`
          : w.parts.length ? `${w.parts.filter((p) => p.on).length} of ${w.parts.length} part${w.parts.length === 1 ? '' : 's'} kept: ${clock(kept)} of ${clock(w.duration)}.${w.edited ? ' Changed by hand: the detection settings no longer move them. Find voice starts over.' : ' Tap a part to leave it out, drag an edge to move it.'}`
            : w.message || `${clock(w.duration)} long. Find voice shows the parts where someone speaks.`}
      </p>
      {w.finding && <Meter value={Math.round(w.progress * 100)} active label={`Listening for voice: ${Math.round(w.progress * 100)}%`} small />}
      {w.parts.length > 0 && (
        <ol className="axp-media-drop__vc-sections" aria-label="The parts a run keeps">
          {w.parts.map((p, i) => (
            <li key={i}>
              <Button size="sm" tone={p.on ? 'primary' : 'neutral'} icon={p.on ? 'check' : 'x'} id={`mediadrop-voice-cut-part-${i + 1}`} aria-pressed={p.on} aria-label={`Part ${i + 1}, ${clock(p.start)} to ${clock(p.end)}: ${p.on ? 'kept, leave it out' : 'left out, keep it'}`} disabled={busy} onClick={() => toggle(i + 1)}>Part {i + 1}</Button>
              <span className="fx-small fx-muted">{clock(p.start)} to {clock(p.end)}</span>
            </li>
          ))}
        </ol>
      )}
      {w.parts.length > 0 && !cutting && (
        <Note tone="info">
          These parts are only cut out of the result while Remove the parts with no voice is on.{' '}
          <Button size="sm" icon="cut" id="mediadrop-voice-cut-cut-on" disabled={busy} onClick={() => { tools.set('cutGaps', true); }}>Switch it on</Button>
        </Note>
      )}
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Button icon="search" id="mediadrop-voice-cut-find-parts" busy={w.finding} disabled={busy || w.finding} onClick={() => void findParts(rt)}>Find voice</Button>
        <Button icon="play" id="mediadrop-voice-cut-preview" disabled={busy || previewing || w.finding} onClick={() => void previewVoiceCut(rt)}>Preview 30 seconds</Button>
        {previewing && <Button icon="x" id="mediadrop-voice-cut-preview-stop" onClick={() => void voiceCutSetup.stopPreview()}>Stop preview</Button>}
      </div>
      {job && previewing && (
        <div className="fx-stack fx-stack--sm" aria-live="polite">
          <span className="fx-small fx-muted">{job.message} · {Math.round(job.progress * 100)}%</span>
          <Meter value={Math.round(job.progress * 100)} active label={`Preview: ${job.message}, ${Math.round(job.progress * 100)}%`} small />
        </div>
      )}
      {job && job.phase === 'done' && w.sound && (
        <div className="fx-stack fx-stack--sm" data-axf-target="panel:media-drop.voice-cut-preview">
          <span className="fx-small fx-muted">{job.message}. Made with the settings as they were when Preview was pressed; a run with them sounds the same.</span>
          <div className="axp-media-drop__stage"><audio key={w.sound} src={w.sound} controls autoPlay preload="auto" aria-label="30 seconds of the result" /></div>
        </div>
      )}
    </div>
  );
}

export function VoiceCutDialog({ close }: { close: () => void }) {
  const d = useToolDialog(TOOL_ID);
  const { t, tool, values } = d;
  // the dialog's file is the waveform's clip; another clip starts clean
  useEffect(() => { if (d.mine) void voiceCutSetup.open(t.file); }, [d.mine, t.file]);
  // the Voice Cut screen's three numbers follow the dialog's, so the screen and the dialog never say different things
  const buffer = values.buffer, mergeGap = values.mergeGap, threshold = values.threshold;
  useEffect(() => {
    if (!d.mine) return;
    if (typeof buffer === 'number') voiceCut.set('buffer', clampChoice('buffer', buffer, voiceCut.get().choices.buffer));
    if (typeof mergeGap === 'number') voiceCut.set('mergeGap', clampChoice('mergeGap', mergeGap, voiceCut.get().choices.mergeGap));
    if (typeof threshold === 'number') voiceCut.set('sensitivity', clampChoice('sensitivity', (1 - threshold) * 100, voiceCut.get().choices.sensitivity));
  }, [d.mine, buffer, mergeGap, threshold]);

  return (
    <Frame>
      <Targets fields={settingFields(d, ['voice cut', 'voice clean'])} />
      {!t.loaded && <p className="fx-muted" aria-busy="true">Reading the tools…</p>}
      {t.loaded && !tool && <Note tone="warning">Voice cut is not among the tools here any more.</Note>}
      {tool && (
        <>
          <Head d={d} what="Takes the voice out of the music and noise, cleans it, and can cut out the parts where nobody speaks." />
          <PresetBar book={voiceClean} d={d} id="voice-cut" />
          <div data-axf-target="panel:media-drop.voice-cut-waveform">
            <Container title="Waveform and preview" icon="eye" collapsible>
              <Waveform d={d} />
            </Container>
          </div>
          <Sections d={d} sections={SECTIONS} id="voice-cut" skip={[SECTIONS_KEY]} />
          <Foot d={d} id="voice-cut" close={close} />
        </>
      )}
    </Frame>
  );
}
