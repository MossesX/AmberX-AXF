/**
 * The Tools tab of the Media Drop page: every tool that works on an uploaded file, each with what it takes, its
 * settings and what it outputs. Pick a tool and a file, set it up, run it; what it makes lands next to the file.
 *
 * Nothing here knows a tool by name: the list comes from the server (server/tools.py), where Media Drop registers its
 * own first tool and any other plugin adds its own through the capability axf.media-tools@1. A tool is listed only
 * while the plugin that added it is installed and switched on, so uninstalling that plugin takes its tools out of this
 * tab and out of every file's Run tool menu. The settings form is drawn from what the tool declares (number, choice,
 * toggle, text). A thin view of the one tools store (api.ts `tools`): every button calls it, and so do the actions of
 * the same names (index.tsx), so a tap, a menu item, voice and a remote command do the same thing. Framework controls
 * and tokens only. The Tool and File selects and every setting are console-control targets (`setting:mediadrop.tool`,
 * `.tool-file`, `.tool-set-<key>`: state reads them, set changes them).
 */
import { useMemo } from 'react';
import { Button, Chip, Container, Meter, Note, SelectField, Slider, Switch, TextField, useControlTargets, useRuntime } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { page, tools, useTools } from './api';
import { FOLDER, canPreview, filePath, formatBytes, kindOf, slug, type FileRow } from './core';
import { copyPath, field, fieldTarget, runTool, type FieldSpec } from './commands';
import { acceptsLabel, jobSummary, outputLabel, toolBusy, toolsFor, type ToolSetting, type ToolValue } from './tools';

/** One setting of the picked tool, drawn from its kind. */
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

export function ToolsPanel({ files }: { files: FileRow[] }) {
  const rt = useRuntime();
  const t = useTools();
  const tool = t.tools.find((x) => x.id === t.tool) ?? null;
  const takenBy = useMemo(() => (tool ? files.filter((f) => toolsFor([tool], f).length) : []), [tool, files]);
  const paths = takenBy.map((f) => filePath(f.folder, f.name));
  const file = takenBy.find((f) => filePath(f.folder, f.name) === t.file) ?? null;
  const busy = toolBusy(t.job);
  const job = t.job && tool && t.job.tool === tool.id ? t.job : null;
  const pct = job ? Math.round(job.progress * 100) : 0;

  // the selects and every setting by address, while they show
  const fields: FieldSpec[] = tool ? [
    field('tool', 'Tool', 'choice', { get: () => t.tool, options: () => t.tools.map((x) => x.id), disabled: () => busy, keywords: ['tools', 'run tool', ...t.tools.map((x) => x.name)],
      set: (v) => { const hit = t.tools.find((x) => x.id === v || x.name.toLowerCase() === v.toLowerCase()); if (!hit) return `There is no tool ${v}`; tools.pick(hit.id); } }),
    field('tool-file', 'File', 'choice', { get: () => (file ? t.file : ''), options: () => ['', ...paths], disabled: () => busy, keywords: ['tools', 'run tool', 'file'],
      set: (v) => { const hit = !v ? '' : paths.find((x) => x === v) ?? paths.find((x) => x.toLowerCase().endsWith(`/${v.toLowerCase()}`)); if (hit === undefined) return `${tool.name} takes no file ${v} in this list`; tools.setFile(hit); } }),
    ...tool.settings.map((s) => field(`tool-set-${slug(s.key)}`, s.label, s.kind === 'toggle' ? 'toggle' : s.kind === 'choice' ? 'choice' : s.kind === 'number' ? 'number' : 'text', {
      get: () => t.values[s.key] ?? s.default, set: (v) => tools.set(s.key, v), disabled: () => busy, keywords: ['tools', tool.name, s.key],
      ...(s.kind === 'choice' ? { options: () => (s.options ?? []).map((o) => o.value) } : {}), ...(s.min !== undefined ? { min: s.min } : {}), ...(s.max !== undefined ? { max: s.max } : {}), ...(s.step !== undefined ? { step: s.step } : {}),
    })),
  ] : [];
  useControlTargets(fields.map(fieldTarget), fields.map((f) => f.id).join('|'));

  return (
    <div data-axf-target="panel:media-drop.tools">
      <Container title="Tools" icon="sliders" className="axp-media-drop__tools">
        <div className="fx-stack">
          <p className="fx-muted axp-media-drop__vc-lead">Tools work on a file you uploaded. Pick a tool and a file, set it up and run it. What it makes lands next to the file, and the file itself is kept.</p>
          {t.error && <Note tone="danger">{t.error}</Note>}
          {!t.loaded && <LoadingSkeleton rows={3} label="Loading the tools" />}
          {t.loaded && !t.tools.length && !t.error && <EmptyState icon="sliders" compact>No tools here yet.</EmptyState>}

          {tool && (
            <>
              <SelectField label="Tool" value={t.tool} options={t.tools.map((x) => ({ value: x.id, label: x.name }))} onChange={(id) => tools.pick(id)} disabled={busy} />
              <div className="fx-stack fx-stack--sm" data-axf-target="panel:media-drop.tool-facts">
                <p className="axp-media-drop__tool-about">{tool.description}</p>
                <div className="fx-row fx-row--tight fx-row--wrap">
                  <Chip>Takes {acceptsLabel(tool)}</Chip>
                  {tool.owner !== FOLDER && <Chip tone="accent">Added by {tool.owner}</Chip>}
                </div>
                <p className="fx-small fx-muted axp-media-drop__tool-hint">Makes: {outputLabel(tool)}</p>
              </div>

              {takenBy.length ? (
                <SelectField label="File" value={file ? t.file : ''} empty="Pick a file" options={takenBy.map((f) => ({ value: filePath(f.folder, f.name), label: `${f.name} · ${f.folder} · ${formatBytes(f.size)}` }))} onChange={(path) => tools.setFile(path)} disabled={busy} />
              ) : (
                <Note tone="info">No file in this list that {tool.name} takes ({acceptsLabel(tool)}). Upload one, or show the folder it is in.</Note>
              )}

              {tool.settings.length > 0 && (
                <div className="axp-media-drop__vc-sliders" data-axf-target="panel:media-drop.tool-settings">
                  {tool.settings.map((s) => <SettingControl key={s.key} s={s} value={t.values[s.key] ?? s.default} disabled={busy} />)}
                </div>
              )}

              <div className="fx-row fx-row--tight fx-row--wrap">
                {tool.runs && <Button tone="primary" icon="play" id="mediadrop-tool-run" disabled={!file || busy} onClick={() => void runTool(rt)}>Run tool</Button>}
                {busy && <Button icon="x" id="mediadrop-tool-stop" onClick={() => void tools.stop()}>Stop tool</Button>}
                {tool.opens && <Button tone={tool.runs ? 'neutral' : 'primary'} icon="external" id="mediadrop-tool-open" disabled={busy} onClick={() => rt.dispatch(file ? `${tool.opens}:${t.file}` : tool.opens)}>Open its screen</Button>}
                {tool.settings.length > 0 && <Button tone="quiet" icon="sliders" id="mediadrop-tool-defaults" disabled={busy || !t.moved} onClick={() => tools.reset()}>Tool defaults</Button>}
              </div>

              {job && busy && (
                <div className="fx-stack fx-stack--sm" aria-live="polite">
                  <span className="fx-small fx-muted">{job.message} · {job.name} · {pct}%</span>
                  <Meter value={pct} active label={`${job.toolName}: ${job.message}, ${pct}%`} />
                </div>
              )}
              {job && job.phase === 'cancelled' && <Note tone="info">{jobSummary(job)}</Note>}
              {job && job.phase === 'done' && (
                <div data-axf-target="panel:media-drop.tool-result">
                  <Note tone="success">
                    <div className="fx-stack fx-stack--sm">
                      <span>{jobSummary(job)}</span>
                      {job.text && <code className="axp-media-drop__tool-text">{job.text}</code>}
                      {(job.files ?? []).map((f, i) => (
                        <div key={filePath(f.folder, f.name)} className="fx-row fx-row--tight fx-row--wrap">
                          <span className="axp-media-drop__name">{f.name}</span>
                          <span className="fx-small fx-muted">{formatBytes(f.size)}</span>
                          {canPreview(f.type, f.name) && <Button size="sm" icon="play" id={`mediadrop-tool-play-result-${i + 1}`} aria-label={`${kindOf(f.type, f.name) === 'image' ? 'Look at' : 'Play'} ${f.name}`} onClick={() => page.setPreview(filePath(f.folder, f.name))}>Open it</Button>}
                          <Button size="sm" icon="copy" id={`mediadrop-tool-path-result-${i + 1}`} aria-label={`Copy the path of ${f.name}`} onClick={() => copyPath(rt, f)}>Copy its path</Button>
                        </div>
                      ))}
                    </div>
                  </Note>
                </div>
              )}
            </>
          )}
        </div>
      </Container>
    </div>
  );
}
